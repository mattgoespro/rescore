import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { CatalogDatabase } from "./catalog-db.js";
import { trackWork } from "./runtime-lifecycle.js";

/**
 * The pool is read again after this long. Ratings move a little once a day and
 * nothing in the pool depends on the library, so it need not follow each write.
 */
export const POOL_FRESH_MS = 6 * 60 * 60_000;
/** How often the service looks whether the pool is due. */
export const POOL_CHECK_MS = 60_000;

interface PackedPool {
  readonly body: Buffer;
  readonly etag: string;
  readonly builtAt: number;
  readonly creditsReady: boolean;
  readonly titlesReady: boolean;
}

/**
 * Every title For You may recommend, for clients to score. It is megabytes of
 * JSON that take seconds to read, so one compressed copy serves every listener
 * and is replaced behind the requests rather than by one of them.
 */
export class PackedTitlePool {
  private packed: PackedPool | null = null;
  private packing: Promise<PackedPool> | null = null;

  constructor(
    private readonly db: CatalogDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  /** The pool as last built. Waits only when there is none a client can use. */
  async current(): Promise<PackedPool> {
    // Directors and cast arrive after the titles, and the models read both.
    if (this.packed && this.packed.creditsReady === this.db.creditsReady())
      return this.packed;
    return this.pack();
  }

  /** Builds the pool when it is missing, old or from before the credits. */
  async refresh(): Promise<void> {
    if (!this.db.titlesReady()) return;
    if (
      this.packed &&
      this.now() - this.packed.builtAt < POOL_FRESH_MS &&
      this.packed.creditsReady === this.db.creditsReady()
    )
      return;
    await this.pack();
  }

  private pack(): Promise<PackedPool> {
    this.packing ??= trackWork(this.build())
      .then((next) => {
        // One read while the first titles were loading is short of most.
        if (next.titlesReady) this.packed = next;
        return next;
      })
      .finally(() => {
        this.packing = null;
      });
    return this.packing;
  }

  private async build(): Promise<PackedPool> {
    const { titlesReady, creditsReady } = this.db.readiness();
    const json = JSON.stringify(await this.db.titlePool());
    const body = await promisify(gzip)(json);
    return {
      body,
      etag: `"${createHash("sha1").update(body).digest("base64url")}"`,
      builtAt: this.now(),
      creditsReady,
      titlesReady,
    };
  }
}
