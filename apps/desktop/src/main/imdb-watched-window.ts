import { app, BrowserWindow, session } from "electron";
import { writeFile } from "fs/promises";
import { join } from "path";
import { scrapeWatchedList, type ImdbPageDriver } from "./imdb-watched";

/** Keeps the IMDb sign-in cookies between imports. */
const PARTITION = "persist:imdb-watched";
const LIST_SELECTOR = '[data-testid="list-page-mc-list-content"]';

const READ_PAGE = `(() => {
  const root = document.querySelector(${JSON.stringify(LIST_SELECTOR)});
  const next = document.querySelector('[data-testid="index-pagination-nxt"]');
  return {
    url: location.href,
    ready: document.readyState !== "loading" && !!document.querySelector("#imdbHeader"),
    list: root
      ? {
          hrefs: [...root.querySelectorAll('a[href*="/title/tt"]')]
            .filter((a) => !a.closest('[data-testid="title-list-item-description"]'))
            .map((a) => a.getAttribute("href") || ""),
          range:
            document.querySelector('[data-testid="list-page-mc-total-items"]')?.textContent?.trim() || "",
          hasNext:
            next instanceof HTMLButtonElement &&
            !next.disabled &&
            next.getAttribute("aria-disabled") !== "true",
        }
      : null,
  };
})()`;

const NEXT_PAGE = `(() => {
  document.querySelector('[data-testid="index-pagination-nxt"]')?.click();
})()`;

export async function scrapeImdbCheckins(
  parent: BrowserWindow | null,
): Promise<string[]> {
  const window = new BrowserWindow({
    width: 980,
    height: 760,
    show: false,
    parent: parent ?? undefined,
    title: "Sign in to IMDb",
    autoHideMenuBar: true,
    webPreferences: {
      session: session.fromPartition(PARTITION),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const run = (script: string): Promise<unknown> =>
    window.webContents.executeJavaScript(script, true);
  const driver: ImdbPageDriver = {
    // Redirects (sign-in, bot check) abort the first navigation; the reads
    // that follow see wherever the window landed.
    load: (url) => window.loadURL(url).catch(() => undefined),
    read: async () => {
      try {
        return (await run(READ_PAGE)) as Awaited<
          ReturnType<ImdbPageDriver["read"]>
        >;
      } catch {
        // Mid-navigation the page cannot run scripts; read it as not ready.
        return { url: window.webContents.getURL(), ready: false, list: null };
      }
    },
    nextPage: async () => {
      await run(NEXT_PAGE);
    },
    show: () => window.show(),
    hide: () => window.hide(),
    closed: () => window.isDestroyed(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
  try {
    const ids = await scrapeWatchedList(driver);
    if (ids.length) return ids;
    throw new Error(
      `Found no titles in Your Check-ins on IMDb. The page was saved to ${await savePage(window)}.`,
    );
  } finally {
    if (!window.isDestroyed()) window.close();
  }
}

/** Keeps the page that read as empty, so the list selectors can be checked against it. */
async function savePage(window: BrowserWindow): Promise<string> {
  const path = join(app.getPath("userData"), "imdb-checkins-page.html");
  const html = await window.webContents.executeJavaScript(
    "document.documentElement.outerHTML",
    true,
  );
  await writeFile(path, `<!-- ${window.webContents.getURL()} -->\n${html}`);
  return path;
}
