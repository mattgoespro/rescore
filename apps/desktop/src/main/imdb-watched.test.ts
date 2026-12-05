import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHECKINS_URL,
  isSignedInUrl,
  scrapeWatchedList,
  uniqueTitleIds,
  type ImdbListPage,
  type ImdbPageDriver,
  type ImdbPageSnapshot,
} from "./imdb-watched";

// Where IMDb sends a signed-out visit to Your Check-ins (seen live, Nov 2026).
const SIGN_IN =
  "https://www.imdb.com/registration/signin/?u=%2Flist%2Fcheckins%2F";
const AMAZON = "https://www.amazon.com/ap/signin?openid.return_to=imdb";

test("title ids keep title links only, lowercased and deduped", () => {
  assert.deepEqual(
    uniqueTitleIds([
      "/title/tt0133093/?ref_=ls_i_1",
      "/title/TT0133093/?ref_=ls_t_1",
      "/name/nm0000206/",
      "https://www.imdb.com/title/tt0234215",
    ]),
    ["tt0133093", "tt0234215"],
  );
});

test("sign-in and Amazon pages are signed out; other IMDb pages are signed in", () => {
  assert.equal(isSignedInUrl(SIGN_IN), false);
  assert.equal(isSignedInUrl("https://www.imdb.com/ap/signin?x=1"), false);
  assert.equal(isSignedInUrl(AMAZON), false);
  assert.equal(isSignedInUrl("about:blank"), false);
  assert.equal(isSignedInUrl(`${CHECKINS_URL}/`), true);
  assert.equal(isSignedInUrl("https://m.imdb.com/user/ur1/checkins"), true);
});

function list(range: string, ids: string[], hasNext: boolean): ImdbListPage {
  return {
    range,
    hasNext,
    hrefs: ids.flatMap((id) => [`/title/${id}/?ref_=ls_i`, `/title/${id}/`]),
  };
}

/** A fake window that walks through `pages`; each read repeats the current one. */
function fakeDriver(steps: ImdbPageSnapshot[]) {
  const calls: string[] = [];
  let index = 0;
  let closed = false;
  const driver: ImdbPageDriver = {
    load: async (url) => {
      calls.push(`load ${url}`);
    },
    read: async () => steps[Math.min(index++, steps.length - 1)]!,
    nextPage: async () => {
      calls.push("next");
    },
    show: () => calls.push("show"),
    hide: () => calls.push("hide"),
    closed: () => closed,
    wait: async () => {},
  };
  return {
    driver,
    calls,
    close: () => {
      closed = true;
    },
  };
}

const checkins = (page: ImdbListPage | null): ImdbPageSnapshot => ({
  url: `${CHECKINS_URL}/`,
  ready: true,
  list: page,
});

test("a kept sign-in reads every page without showing the window", async () => {
  const first = list("1-250 of 3", ["tt1", "tt2"], true);
  const second = list("251-252 of 3", ["tt2", "tt3"], false);
  const { driver, calls } = fakeDriver([
    checkins(first),
    checkins(first),
    checkins(first),
    checkins(second),
    checkins(second),
  ]);
  assert.deepEqual(await scrapeWatchedList(driver), ["tt1", "tt2", "tt3"]);
  assert.deepEqual(calls, [`load ${CHECKINS_URL}`, "next"]);
});

test("the bot check stays hidden until IMDb's real page renders", async () => {
  const page = list("1-1 of 1", ["tt1"], false);
  const { driver, calls } = fakeDriver([
    { url: CHECKINS_URL, ready: false, list: null },
    { url: CHECKINS_URL, ready: false, list: null },
    checkins(page),
    checkins(page),
    checkins(page),
  ]);
  assert.deepEqual(await scrapeWatchedList(driver), ["tt1"]);
  assert.ok(!calls.includes("show"));
});

test("signed out, the window shows for sign-in, then hides and reloads the list", async () => {
  const page = list("1-1 of 1", ["tt9"], false);
  const { driver, calls } = fakeDriver([
    // IMDb's sign-in page embeds "Your Check-ins" text; only the URL counts.
    { url: SIGN_IN, ready: true, list: null },
    { url: AMAZON, ready: false, list: null },
    checkins(page),
    checkins(page),
    checkins(page),
    checkins(page),
  ]);
  assert.deepEqual(await scrapeWatchedList(driver), ["tt9"]);
  assert.deepEqual(calls, [
    `load ${CHECKINS_URL}`,
    "show",
    "hide",
    `load ${CHECKINS_URL}`,
  ]);
});

test("closing the sign-in window cancels the import", async () => {
  const fake = fakeDriver([{ url: SIGN_IN, ready: true, list: null }]);
  const read = fake.driver.read;
  let reads = 0;
  fake.driver.read = async () => {
    if (++reads === 3) fake.close();
    return read();
  };
  await assert.rejects(scrapeWatchedList(fake.driver), /closed/);
});

test("a signed-in page without the list reads as empty", async () => {
  const { driver } = fakeDriver([checkins(null)]);
  assert.deepEqual(await scrapeWatchedList(driver), []);
});
