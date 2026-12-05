# SDD ledger — plan: C:/Users/Matt/.cursor/plans/imdb_watched_scrape_2a743b98.plan.md

No reachable spec; the attached plan is the authority.

Pre-flight: credentials store produces `{ email, password }` that scrape consumes; scrape produces `tt` ids that importWatched consumes; IPC `imdb:*` is what Settings consumes.

Ruling: work in the current workspace, not a new worktree — the user asked to implement here and finish the existing todos. Cost if wrong: changes land on the current branch.

Ruling: no commits — the plan has no commit steps and the user did not ask to commit.

Task 1–4: complete. Tests: `npm run check` → pass (183 desktop tests).

Final: fixed title-link signed-in false positive and sidebar href scrape — loginStep / titleIdsFromCheckinsHtml / stuck-password RED→GREEN, suite 183/183.
Final: Ruling: keep shared `importing ??=` for CSV and watched — the plan required that single-flight. Cost if wrong: clicking the other import during a run joins the first job's progress.
Final: Ruling: keep plaintext password fallback when `safeStorage` is unavailable — the plan said encrypt when available, otherwise store in the auth file. Cost if wrong: password sits in `imdb-auth.json` on machines without encryption.
Final: minor (deferred): Settings overwrites a typed email if auth-status returns late.
Final: minor (deferred): Save credentials toasts success even when no password is stored.
