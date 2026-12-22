# Code conventions

Six review passes over `main` kept finding the same kinds of defect. This page lists each kind, with the rule and the existing helper or pattern to reuse. Lint, typecheck and the tests enforce what a tool can catch. The rest is for whoever writes or reviews a change.

## Enforced by lint, typecheck and tests

`npm run lint` allows zero warnings; `npm run typecheck` and `npm test` cover every workspace.

| Guard                                             | Where                                        | Stops                                                                 |
| ------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------- |
| No `setInterval` in the renderer                  | `eslint.config.mjs`                          | Polling while the window is hidden                                    |
| `<button>` needs `type`; no headings in buttons   | `eslint.config.mjs`                          | Accidental submits, a broken heading outline                          |
| No hex, `rgb()`, `hsl()` or `oklch()` in renderer | `eslint.config.mjs`                          | Colours that ignore the light and dark themes                         |
| "catalogue" in prose, no U+FFFD                   | `eslint.config.mjs`                          | Spelling drift and broken characters in text people read              |
| React hook rules and effect dependencies          | `eslint-plugin-react-hooks`                  | Stale closures, effects that run too often or not at all              |
| No ref reads or writes during render              | `react-hooks/refs`                           | Values a discarded render already changed; use `useEffectEvent`       |
| Hot query plans                                   | `apps/api/src/catalog/query-plans.test.ts`   | Full table reads and sort-everything plans on the titles table        |
| Every `var(--…)` the renderer reads is defined    | `styles/css-variables.test.ts`               | Shadows and backgrounds that silently drop (`--color-*`)              |
| Arbitrary values that match a theme token         | `tailwindcss/no-unnecessary-arbitrary-value` | `text-[13px]` beside `text-ui`, `rounded-[3px]` beside `rounded-item` |

Do not silence a guard. If one is wrong for a case, narrow the rule in `eslint.config.mjs` with a comment saying why.

## Memory

Anything that outlives one request or render has a cap and evicts its oldest entries. Use a `Map` with delete-then-set for recency. Examples are `CountCache` (API, 500 totals), `DETAILS_CACHE_LIMIT` (60), `MEDIA_CACHE_LIMIT` (800), `PRIORITY_LIMIT` (2,000) and the 1 GB poster cache.

Bookkeeping about cached entries shrinks with the cache. When `mergeMediaRows` drops a row, its `resolved` id goes too. Delete expired backoffs when you read them.

## Async ordering

A result can arrive after its inputs changed. In effects, set a `current` or `cancelled` flag in cleanup and check it before `setState`, as `suggest-field` does. For repeated requests, keep a generation counter so only the newest lands, as `refreshProfile` and the results stores do.

Long operations are single-flight. A second call joins the running one (`importing ??=` in `ipc.ts`, `inflight` in `ensure-catalog.ts`). Never start a duplicate.

Follow-up work, such as reloading the taste profile, must not hold a busy state that blocks the user's next action.

State derived from other state has one setter that updates both. `changeLibrary` in `App.tsx` is the only way to replace the library, and it reloads the taste profile; a second, plain setter is how the profile went stale after every rating.

## Redundant work and redraws

A `setState` that changes nothing keeps the same value, so React skips the render. Use `keepMenuPosition`, `sameCatalogView`, `mergeMediaRows` and the status snapshot as models.

- Measure the DOM at most once a frame (`requestAnimationFrame`), as `overlay-scroll` and `use-visible-media` do.
- Throttle anything that fires per item across IPC. Import progress goes out at most every 100 ms, and the last update always goes out.
- Compute a value once per path and pass it on. Don't query it again: `HydrationStats` goes from the enrichment loop to the publisher.
- Cache stable reads until what they read changes: facets until titles are inserted or deleted, taste inputs until the next library write. A count that background work reads again and again is kept current by the writes instead, as TMDb coverage is by `updatePosterUrls`: a scan of every title blocks the service's only thread, so recounting it on a timer stalls every request.
- Renderer polling uses `pollWhileVisible`. Starting a process (PowerShell) costs about 300 ms, so poll it only while the view that shows it is visible.

## SQL on the titles table

The catalogue has about half a million titles, so a full table read or sorting every match costs tens to hundreds of milliseconds.

- Walk an index in result order and stop at `LIMIT`. Name the index (`INDEXED BY`) where the planner lacks statistics, and name each `kind` so every kind is one range.
- Name a partial index too. `ANALYZE` runs after a build, when every title is still pending, so its statistics record the hydration indexes as the whole table; once few titles were pending the planner scanned every title instead (seconds per call on the service). `query-plans.test.ts` loads such statistics to check the plans.
- When a filter matches thousands of rows, pick ids from a covering index first, then read only those rows.
- Write count predicates to match a partial index exactly (`TMDB_HYDRATION_PENDING_SQL`).
- Use `CROSS JOIN` to keep a small table (the library, full-text hits) as the outer loop.
- Measure on a real catalogue before and after. Open `apps/api/data/catalog.sqlite` read-only and check `EXPLAIN QUERY PLAN` and timings, warm and cold. Add any new hot query to `query-plans.test.ts`.

## React

- Memoise derived lists that feed virtual lists or heavy children.
- For "when X happens, read the latest Y", use `useEffectEvent`, not a dependency list with things missing.
- A view clears only the error it raised itself (the `reportedError` ref).
- Controls that keep focus during a save use `aria-disabled` and ignore input; `disabled` drops keyboard focus.

## UI and copy

- Reuse the primitives in `lib/ui.ts` (`btn`, `iconBtn`, `segmentedCell`, `rankedRow`, `pageTitleClass`), along with `Popover` and `Select`. Section labels use `kicker`. Don't add one-off sizes, tracking or radii next to an existing style.
- Sizes and radii come from `tailwind.config.mts`: `text-ui` (13px controls and lists), `text-display` (28px titles and headline figures), `rounded-app`, `rounded-control`, `rounded-item` (3px, inside a control) and `rounded-pip` (2px marks). Pixel spacing uses the scale (`p-0.75`, `pb-4.5`).
- Colours in CSS and arbitrary values read `--imd-*` tokens. Tailwind does not emit `--color-*` variables for the palette in the config.
- Check both themes. A new token in `styles/theme.css` gets a light value unless it reads the same on both.
- Anything that looks interactive does something.
- Text says what the code does. When behaviour changes, change the sentence that describes it in the same commit.
- Empty states fit their context, and counts handle one ("1 rating").
- Each event is announced once. The notification region is already live, so don't repeat its message in the `sr-only` status.

## Dead code and docs

- Removing the last caller removes the method, route, index or test that existed only for it.
- When a route, flow or limit changes, update `docs/cataloguing.md` in the same commit.
