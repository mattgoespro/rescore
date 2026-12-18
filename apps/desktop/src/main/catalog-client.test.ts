import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CatalogClient,
  CatalogError,
  retryWhileUnreachable,
} from "./catalog-client";
import { noteSystemResume } from "./catalog-connection";
import { movieFromTitle } from "@rescore/core/movie";

test("watched writes omit absent scores and pass imported dates through to the API", async () => {
  const fetch = globalThis.fetch;
  const sent: unknown[] = [];
  const edits: string[] = [];
  globalThis.fetch = async (_input, init) => {
    // Every write names when the user made it; the rest is checked exactly.
    const { editedAt, ...body } = JSON.parse(String(init?.body)) as {
      editedAt: string;
    };
    edits.push(editedAt);
    sent.push(body);
    return new Response("{}", { status: 200 });
  };
  try {
    const movie = movieFromTitle({
      id: "tt100",
      title: "Fixture",
      originalTitle: null,
      kind: "movie",
      year: 2000,
      runtimeMinutes: 100,
      synopsis: null,
      posterUrl: null,
      certification: null,
      imdbRating: 8,
      imdbVotes: 1000,
      genres: [],
      directors: [],
      cast: [],
    });
    const client = new CatalogClient("http://127.0.0.1:3847");
    await client.saveLibrary(movie, "watched", "2026-12-12T10:00:00.000Z");
    await client.saveLibrary(
      movie,
      "watched",
      "2026-12-12T10:00:01.000Z",
      8,
      "2012-04-05T00:00:00.000Z",
    );
    assert.deepEqual(sent, [
      { status: "watched" },
      {
        status: "watched",
        personalRating: 8,
        ratedAt: "2012-04-05T00:00:00.000Z",
      },
    ]);
    for (const editedAt of edits)
      assert.ok(Number.isFinite(Date.parse(editedAt)), editedAt);
  } finally {
    globalThis.fetch = fetch;
  }
});

test("library writes send again after a dropped connection, and a repeated delete is not an error", async () => {
  const fetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    calls.push(`${init?.method} ${new URL(String(input)).pathname}`);
    if (calls.length === 1) throw new TypeError("fetch failed");
    if (init?.method === "DELETE")
      return new Response('{"error":"Not found"}', { status: 404 });
    return new Response("{}", { status: 200 });
  };
  try {
    const client = new CatalogClient("http://127.0.0.1:3847");
    await client.saveLibrary(
      movieFromTitle({
        id: "tt100",
        title: "Fixture",
        originalTitle: null,
        kind: "movie",
        year: 2000,
        runtimeMinutes: 100,
        synopsis: null,
        posterUrl: null,
        certification: null,
        imdbRating: 8,
        imdbVotes: 1000,
        genres: [],
        directors: [],
        cast: [],
      }),
      "skipped",
      "2026-12-12T10:00:00.000Z",
    );
    await client.removeLibrary("tt100", "2026-12-12T10:00:01.000Z");
    assert.deepEqual(calls, [
      "PUT /v1/library/tt100",
      "PUT /v1/library/tt100",
      "DELETE /v1/library/tt100",
    ]);
  } finally {
    globalThis.fetch = fetch;
  }
});

test("a call that hits the deadlock guard fails once, naming the request, and is not sent again", async () => {
  const fetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new DOMException("The operation timed out.", "TimeoutError");
  };
  try {
    const client = new CatalogClient("http://127.0.0.1:3847");
    await assert.rejects(
      client.listLibrary(),
      /did not answer \/v1\/library within 30 seconds/,
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = fetch;
  }
});

test("a call whose timeout fired across a sleep of the computer is sent again", async () => {
  const fetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      noteSystemResume();
      throw new DOMException("The operation timed out.", "TimeoutError");
    }
    return new Response('{"data":[]}', { status: 200 });
  };
  try {
    const client = new CatalogClient("http://127.0.0.1:3847");
    assert.deepEqual(await client.listLibrary(), []);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = fetch;
  }
});

test("a delete answered with 204 and no body succeeds", async () => {
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 204 });
  try {
    const client = new CatalogClient("http://127.0.0.1:3847");
    await client.removeLibrary("tt100", "2026-12-12T10:00:00.000Z");
    await client.revokeDevice("4c1e7f1a-0000-4000-8000-000000000000");
  } finally {
    globalThis.fetch = fetch;
  }
});

test("a library write is sent again while the catalogue is unreachable, and not after a refusal or a switch", async () => {
  const waits: number[] = [];
  const wait = async (ms: number) => {
    waits.push(ms);
  };
  const failures = [
    new CatalogError("Cannot reach the catalogue API.", 0),
    new CatalogError("Catalogue request failed (502)", 502),
  ];
  let sent = 0;
  const result = await retryWhileUnreachable(async () => {
    sent++;
    const failure = failures.shift();
    if (failure) throw failure;
    return "saved";
  }, wait);
  assert.equal(result, "saved");
  assert.equal(sent, 3);
  assert.deepEqual(waits, [3000, 3000]);

  sent = 0;
  await assert.rejects(
    retryWhileUnreachable(async () => {
      sent++;
      throw new CatalogError("Bad request", 400);
    }, wait),
    /Bad request/,
  );
  assert.equal(sent, 1);

  // However long the outage, until the caller's own check ends it.
  sent = 0;
  await assert.rejects(
    retryWhileUnreachable(async () => {
      if (++sent > 400) throw new Error("Catalogue changed");
      throw new CatalogError("Cannot reach the catalogue API.", 0);
    }, wait),
    /Catalogue changed/,
  );
  assert.equal(sent, 401, "20 minutes of retries, then the switch ends it");
});
