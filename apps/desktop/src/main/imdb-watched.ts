export const CHECKINS_URL = "https://www.imdb.com/list/checkins";
export const TITLE_ID_CAP = 12_000;
/** How long a hidden load may stay unready (IMDb's bot check) before the window shows. */
const HIDDEN_WAIT_MS = 15_000;
const PAGE_TURN_MS = 15_000;
const POLL_MS = 500;

/**
 * What the IMDb window shows right now. `ready` means an IMDb page with its
 * site header has rendered, which rules out the bot-check page that IMDb
 * serves at the requested URL before redirecting to the real one.
 */
export interface ImdbPageSnapshot {
  url: string;
  ready: boolean;
  list: ImdbListPage | null;
}

/** One page of an IMDb list (250 titles); IMDb pages lists rather than appending. */
export interface ImdbListPage {
  hrefs: string[];
  /** IMDb's "1-250 of 1000" caption, which changes when the page turns. */
  range: string;
  hasNext: boolean;
}

export interface ImdbPageDriver {
  load(url: string): Promise<void>;
  read(): Promise<ImdbPageSnapshot>;
  nextPage(): Promise<void>;
  show(): void;
  hide(): void;
  closed(): boolean;
  wait(ms: number): Promise<void>;
}

export function uniqueTitleIds(hrefs: string[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const href of hrefs) {
    const match = /\/title\/(tt\d+)/i.exec(href);
    if (!match) continue;
    const id = match[1].toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= TITLE_ID_CAP) break;
  }
  return ids;
}

/**
 * Signed out, IMDb redirects member pages to /registration/signin, and the
 * Amazon sign-in runs on /ap/ paths or on amazon.com. Any other IMDb page
 * means the session cookie is good.
 */
export function isSignedInUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/(^|\.)imdb\.com$/i.test(parsed.hostname)) return false;
  return !/^\/(registration|ap)(\/|$)/i.test(parsed.pathname);
}

/**
 * Reads the title ids on Your Check-ins. The window stays hidden while the
 * kept session cookie works; otherwise it shows so the user signs in once
 * (Amazon, 2FA, captcha), and closing it cancels the import.
 */
export async function scrapeWatchedList(
  driver: ImdbPageDriver,
): Promise<string[]> {
  await driver.load(CHECKINS_URL);
  if (await waitUntilSignedIn(driver)) {
    // Sign-in returns through IMDb's handler; start the list from page one.
    await driver.load(CHECKINS_URL);
    await waitUntilSignedIn(driver);
  }
  return collectIds(driver);
}

/** Resolves once a signed-in IMDb page is up; true when the user had to sign in. */
async function waitUntilSignedIn(driver: ImdbPageDriver): Promise<boolean> {
  let shown = false;
  let waited = 0;
  for (;;) {
    if (driver.closed())
      throw new Error("IMDb window closed before sign-in finished.");
    const page = await driver.read();
    if (page.ready && isSignedInUrl(page.url)) {
      if (shown) driver.hide();
      return shown;
    }
    if (!shown && (page.ready || waited >= HIDDEN_WAIT_MS)) {
      driver.show();
      shown = true;
    }
    await driver.wait(POLL_MS);
    waited += POLL_MS;
  }
}

async function collectIds(driver: ImdbPageDriver): Promise<string[]> {
  const ids = new Set<string>();
  let page = await settledList(driver, null);
  while (page) {
    const before = ids.size;
    for (const id of uniqueTitleIds(page.hrefs)) {
      ids.add(id);
      if (ids.size >= TITLE_ID_CAP) return [...ids];
    }
    if (!page.hasNext || ids.size === before) break;
    await driver.nextPage();
    page = await settledList(driver, page.range);
  }
  return [...ids];
}

/**
 * Waits for the list to show a page other than `previousRange` and for its
 * rows to stop rendering. Null when no list appears in time.
 */
async function settledList(
  driver: ImdbPageDriver,
  previousRange: string | null,
): Promise<ImdbListPage | null> {
  let last: ImdbListPage | null = null;
  for (let waited = 0; waited <= PAGE_TURN_MS; waited += POLL_MS) {
    if (driver.closed()) throw new Error("IMDb window closed.");
    const { list } = await driver.read();
    const turned = list && list.range !== previousRange;
    if (turned && last && last.range === list.range) {
      if (list.hrefs.length === last.hrefs.length && list.hrefs.length)
        return list;
    }
    last = turned ? list : null;
    await driver.wait(POLL_MS);
  }
  return last;
}
