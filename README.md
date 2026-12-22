# IMDBrain

Windows desktop app for searching a self-hosted IMDb-linked catalog and ranking titles based on what you rate, watch, skip, and binge.

IMDBrain serves catalog search, title details, and current IMDb ratings through its local Express API. Import a licensed metadata bundle into the API’s SQLite database; the desktop app makes no TMDB requests.

The API refreshes **current IMDb ratings and vote counts** from IMDb’s official daily [non-commercial datasets](https://developer.imdb.com/non-commercial-datasets/). On first launch the catalog API builds movies, TV series, and mini-series (plus directors, top billed cast, genres, year, runtime, and ratings) into SQLite and reuses that catalog afterwards. A licensed metadata bundle can still overlay posters and synopses later.

## Features

- **Required Windows service** — the installer registers it without starting it; choosing the local catalogue in either installed or unpacked Rescore starts it, and later launches start it automatically. Browse during TMDb hydration with on-demand metadata. See [background service setup and recovery](docs/background-service.md).
- **Advanced search** — title or `tt` IMDb ID, genres, year window, rating and vote floors, runtime, hide watched/watchlist
- **Best match sort** — re-ranks search results against your taste model once you have rated enough titles; otherwise sorts by votes
- **Live IMDb ratings** — the catalog API merges the daily IMDb ratings dump before it returns a page
- **Ranked for you** — recommendations seeded from highly rated movies, then scored with genre affinity, directors, cast, era, runtime habits, and recent watch streaks
- **Watch patterns** — local library of watched / watchlist / skipped titles with ratings
- **IMDb import** — load IMDb’s ratings export to train the ranker immediately
- **Ranking modes** — balanced, more of the same, or surprise me

## Run on Windows

1. Install Node.js 20+.
2. From this folder:

```bash
npm install
npm run dev -w apps/desktop
```

That starts the Electron app. A new profile opens on **Catalogue configuration**: enter a remote catalogue API's address and password, or choose **Use local API catalogue server**, which starts the catalog API (`http://127.0.0.1:3847`) if it is not already running. The first local launch downloads IMDb ratings and title basics, then opens search as soon as titles are in SQLite (typically minutes). Credits (cast/directors) and TMDB poster URLs continue in the background. Later launches reuse the existing SQLite catalog. To rebuild later, use **Settings → Rebuild catalog**.

Optional licensed overlays are documented in [`apps/api/README.md`](apps/api/README.md).

3. In **Settings**, confirm the catalog API URL (default `http://127.0.0.1:3847`).
4. Rate a few movies you already know (or import `ratings.csv` from IMDb).
5. Open **Ranked for you**.

Individual processes:

```bash
npm run dev -w apps/api
npm run dev -w apps/desktop
```

### Repository layout

| Workspace          | Path            | What it is                                                  |
| ------------------ | --------------- | ----------------------------------------------------------- |
| `@rescore/core`    | `packages/core` | Wire schemas and the domain logic desktop and Android share |
| `@rescore/api`     | `apps/api`      | Catalogue API (Express, SQLite)                             |
| `rescore`          | `apps/desktop`  | Windows desktop app (Electron)                              |
| `@rescore/android` | `apps/android`  | Android app (Kotlin, Compose; Gradle behind npm scripts)    |

Root scripts check everything from one place, and build the Android app:

```bash
npm run lint                  # ESLint, zero warnings
npm run typecheck             # every workspace and scripts/
npm test                      # all tests (Android included)
npm run format                # Prettier over apps, packages and scripts
npm run android:release       # build and install Rescore on your phone
npm run android:debug         # build, install and launch Rescore Debug
```

Each workspace's own scripts run from the root with `-w` and its folder:

```bash
npm run dev -w apps/desktop                # desktop app with hot reload
npm run dev -w apps/api                    # catalogue API with tsx watch
npm run build:win -w apps/desktop          # desktop installer
npm test -w apps/android                   # Android unit tests only
npm run generate-kotlin -w packages/core   # Kotlin and test fixture from the shared core
```

The Android build needs Android Studio's JDK (or `JAVA_HOME`) and Android SDK Platform 37.1. See [`apps/android/README.md`](apps/android/README.md) for connecting a phone to the server.

### Windows installer

```bash
npm run build:win -w apps/desktop
```

Setup is a wizard: Welcome, Shortcuts, installation progress, and Finish. Rescore installs to `%ProgramFiles%\Rescore`, and the independent catalogue runtime installs to `%ProgramFiles%\Rescore Catalogue`. Finish includes **Launch Rescore**, unchecked. Setup registers the catalogue service and leaves it stopped. The Start Menu shortcut is always created; the Shortcuts page offers **Create a desktop shortcut for all users**, unchecked by default. Updates skip that page and leave an existing desktop shortcut, or its absence, as it was. Reinstallation reuses matching service code and catalogue data; default uninstall retains the shared catalogue in ProgramData for a later reinstall. See [Windows lifecycle](docs/windows-lifecycle.md).

The NSIS setup lands in `dist/`. Opening `IMDBrain.exe` starts a hidden catalog API (bundled Node 22, compiled `@imdbrain/api`) and stops it when the app quits. The first launch with an empty catalog builds titles from IMDb dumps, then hydrates credits and posters in the background. Later launches reuse `%APPDATA%/imdbrain/data/catalog.sqlite`.

## Ranking model

Each candidate title gets a 1–99 match score from:

| Signal           | What it uses                                                         |
| ---------------- | -------------------------------------------------------------------- |
| Genre taste      | Your ratings vs your personal average, confidence-weighted           |
| Directors / cast | People who show up in films you score highly                         |
| Era              | Decade affinity from watch history                                   |
| Quality          | Bayesian public rating (vote count matters; IMDb when the API is up) |
| Runtime          | How close the film is to the lengths you actually finish             |
| Watch pattern    | Recent genre streaks, plus skipped-genre penalties                   |

The ranker scores titles from the local catalog and explains why a title scored well.

## Data

Settings stay on this PC in Electron’s user data folder (`imdbrain.json`). Catalog metadata and library state live in the API SQLite database; the API keeps `title.ratings.tsv.gz` and `catalog.sqlite` under `apps/api/data/` by default (or Electron’s user data folder when the desktop app starts the API itself) and serves localhost clients only.
