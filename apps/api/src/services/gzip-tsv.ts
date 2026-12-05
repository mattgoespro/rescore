import { shutdownSignal } from "./runtime-lifecycle.js";
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { SYNC_INTERVAL_MS } from "../config.js";
import { emit } from "../log/write.js";

const PROGRESS_INTERVAL_MS = 200;
const MIN_GZIP_BYTES = 64;

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number | null;
}

export interface RemoteProbe {
  etag: string | null;
  lastModified: string | null;
  contentLength: number | null;
}

interface FileMeta extends RemoteProbe {
  size: number;
}

export function isStale(file: string, maxAgeMs = SYNC_INTERVAL_MS): boolean {
  return Date.now() - statSync(file).mtimeMs >= maxAgeMs;
}

export function cleanupIncompleteDownloads(dir: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".tmp")) continue;
    try {
      unlinkSync(join(dir, name));
    } catch {
      /* ignore leftover temp files */
    }
  }
}

export async function ensureGzipFile(
  url: string,
  file: string,
  force = false,
  onProgress?: (progress: DownloadProgress) => void,
  probeOverride?: RemoteProbe,
): Promise<string> {
  mkdirSync(dirname(file), { recursive: true });
  const probe = probeOverride ?? (await probeRemote(url));
  if (!force && canReuseLocalFile(file, probe)) {
    if (
      !readMeta(file) &&
      (probe.etag || probe.lastModified || probe.contentLength)
    ) {
      writeMeta(file, {
        etag: probe.etag,
        lastModified: probe.lastModified,
        contentLength: probe.contentLength ?? statSync(file).size,
        size: statSync(file).size,
      });
    }
    emit({
      channel: "catalog",
      phase: "download",
      level: "info",
      message: `Reusing ${file}`,
    });
    return file;
  }
  emit({
    channel: "catalog",
    phase: "download",
    level: "info",
    message: `Downloading ${url}`,
  });
  await downloadGzip(url, file, onProgress, probe);
  if (!isValidGzipFile(file)) {
    await unlink(file).catch(() => undefined);
    throw new Error(`Downloaded file failed validation: ${file}`);
  }
  writeMeta(file, {
    etag: probe.etag,
    lastModified: probe.lastModified,
    contentLength: probe.contentLength ?? statSync(file).size,
    size: statSync(file).size,
  });
  return file;
}

export async function downloadGzip(
  url: string,
  file: string,
  onProgress?: (progress: DownloadProgress) => void,
  probe?: RemoteProbe,
): Promise<void> {
  const headers: Record<string, string> = { Accept: "application/gzip" };
  const response = await fetch(url, { headers, signal: shutdownSignal });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download ${url} (${response.status})`);
  }

  const tmp = `${file}.${process.pid}.tmp`;
  const length = Number(response.headers.get("content-length"));
  const totalBytes =
    Number.isFinite(length) && length > 0
      ? length
      : probe?.contentLength && probe.contentLength > 0
        ? probe.contentLength
        : null;
  let receivedBytes = 0;
  let lastEmit = 0;
  const emit = (forceEmit = false): void => {
    const now = Date.now();
    if (!forceEmit && now - lastEmit < PROGRESS_INTERVAL_MS) return;
    lastEmit = now;
    onProgress?.({ receivedBytes, totalBytes });
  };
  emit(true);

  try {
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        receivedBytes += chunk.length;
        emit();
        callback(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(
        response.body as import("node:stream/web").ReadableStream,
      ),
      counter,
      createWriteStream(tmp),
      { signal: shutdownSignal },
    );
    emit(true);
    if (totalBytes != null && receivedBytes !== totalBytes) {
      throw new Error(
        `Incomplete download of ${file} (${receivedBytes} of ${totalBytes} bytes)`,
      );
    }
    await rename(tmp, file);
  } catch (error) {
    if (existsSync(tmp)) await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

const READ_REPORT_ROWS = 4096;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

function decodeLine(bytes: Buffer, start: number, end: number): string {
  if (end > start && bytes[end - 1] === CARRIAGE_RETURN) end -= 1;
  return bytes.toString("utf8", start, end);
}

/**
 * Lines of a byte stream, pulled one chunk at a time so the stream's
 * backpressure holds. Each line is decoded on its own: strings sliced from a
 * large decoded chunk would keep the whole chunk alive, which ran a 2 GB
 * server out of memory in the credits import.
 */
export async function* readLines(
  chunks: AsyncIterable<Buffer>,
): AsyncGenerator<string> {
  let rest: Buffer | null = null;
  for await (const chunk of chunks) {
    const bytes: Buffer = rest ? Buffer.concat([rest, chunk]) : chunk;
    let start = 0;
    let end: number;
    while ((end = bytes.indexOf(NEWLINE, start)) >= 0) {
      yield decodeLine(bytes, start, end);
      start = end + 1;
    }
    rest = start < bytes.length ? Buffer.from(bytes.subarray(start)) : null;
  }
  if (rest) yield decodeLine(rest, 0, rest.length);
}

/**
 * Rows of a gzipped TSV after its header. `onRead` hears how many compressed
 * bytes of the file have been read, every few thousand rows and at the end.
 */
export async function* readTsvRows(
  file: string,
  onRead?: (readBytes: number, totalBytes: number) => void,
): AsyncGenerator<string[]> {
  const totalBytes = onRead ? statSync(file).size : 0;
  let rows = 0;
  const source = createReadStream(file, { highWaterMark: 256 * 1024 });
  const decoded = createGunzip({ chunkSize: 256 * 1024 });
  const complete = pipeline(source, decoded, { signal: shutdownSignal });
  void complete.catch(() => undefined);
  try {
    let header = true;
    for await (const line of readLines(decoded)) {
      shutdownSignal.throwIfAborted();
      if (header) {
        header = false;
        continue;
      }
      if (onRead && ++rows % READ_REPORT_ROWS === 0)
        onRead(Math.min(source.bytesRead, totalBytes), totalBytes);
      if (line) yield line.split("\t");
    }
    await complete;
    onRead?.(totalBytes, totalBytes);
  } finally {
    source.destroy();
    decoded.destroy();
    await complete.catch(() => undefined);
  }
}

export function imdbValue(value: string | undefined): string | null {
  if (value == null || value === "" || value === "\\N") return null;
  return value;
}

function canReuseLocalFile(file: string, probe: RemoteProbe): boolean {
  if (!existsSync(file) || !isValidGzipFile(file)) return false;
  const size = statSync(file).size;
  const meta = readMeta(file);
  if (probe.etag && meta?.etag) return probe.etag === meta.etag;
  if (probe.lastModified && meta?.lastModified) {
    return probe.lastModified === meta.lastModified;
  }
  if (probe.contentLength) return size === probe.contentLength;
  return true;
}

function isValidGzipFile(file: string): boolean {
  let fd: number | undefined;
  try {
    const size = statSync(file).size;
    if (size < MIN_GZIP_BYTES) return false;
    fd = openSync(file, "r");
    const bytes = Buffer.alloc(2);
    if (readSync(fd, bytes, 0, 2, 0) < 2) return false;
    return bytes[0] === 0x1f && bytes[1] === 0x8b;
  } catch {
    return false;
  } finally {
    if (fd != null) closeSync(fd);
  }
}

export function dumpFingerprint(file: string): string | null {
  const meta = readMeta(file);
  if (!meta) return null;
  return (
    meta.etag ?? meta.lastModified ?? (meta.size > 0 ? String(meta.size) : null)
  );
}

function metaPath(file: string): string {
  return `${file}.meta.json`;
}

function readMeta(file: string): FileMeta | null {
  try {
    const raw = JSON.parse(
      readFileSync(metaPath(file), "utf8"),
    ) as Partial<FileMeta>;
    return {
      etag: typeof raw.etag === "string" ? raw.etag : null,
      lastModified:
        typeof raw.lastModified === "string" ? raw.lastModified : null,
      contentLength:
        typeof raw.contentLength === "number" && raw.contentLength > 0
          ? raw.contentLength
          : null,
      size: typeof raw.size === "number" && raw.size > 0 ? raw.size : 0,
    };
  } catch {
    return null;
  }
}

function writeMeta(file: string, meta: FileMeta): void {
  writeFileSync(metaPath(file), JSON.stringify(meta), "utf8");
}

export async function probeRemote(url: string): Promise<RemoteProbe> {
  const empty: RemoteProbe = {
    etag: null,
    lastModified: null,
    contentLength: null,
  };
  try {
    const response = await fetch(url, {
      method: "HEAD",
      headers: { Accept: "application/gzip" },
      signal: AbortSignal.any([shutdownSignal, AbortSignal.timeout(8000)]),
    });
    if (!response.ok) return empty;
    return headersToProbe(response);
  } catch {
    return empty;
  }
}

function headersToProbe(response: Response): RemoteProbe {
  const length = Number(response.headers.get("content-length"));
  return {
    etag: response.headers.get("etag"),
    lastModified: response.headers.get("last-modified"),
    contentLength: Number.isFinite(length) && length > 0 ? length : null,
  };
}
