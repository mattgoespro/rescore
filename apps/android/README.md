# Rescore for Android

A Kotlin and Jetpack Compose client of the Rescore catalogue API. It has the
desktop's Discover filters, Ranked for you, the library (watched, watchlist,
not for me, with 1 to 10 scores), title details with match reasons, IMDb
ratings.csv import, ranking mode and theme. The library lives in the
catalogue, so the phone and the desktop share one library when they use the
same catalogue.

Not ported: IMDb Check-ins import (it signs in to IMDb in a browser window),
library JSON export, saved search history, and catalogue rebuild and service
controls, which stay on the PC that hosts the catalogue.

## Connect to your PC

1. On the PC, in Rescore **Settings → Paired devices**, name the phone and
   choose **Pair device**. The catalogue opens its network port (3848) once a
   device is paired.
2. Allow that port through Windows Firewall once (elevated PowerShell):
   `New-NetFirewallRule -DisplayName "Rescore paired devices" -Direction Inbound -Protocol TCP -LocalPort 3848 -Action Allow -Profile Private`
3. In the app, **Settings → Scan pairing code**, or type the address and key.

A catalogue on a web server works the same way: its address (use `https://`)
and a key from `npm run clients --workspace=@rescore/api -- add <name>` on that
server. Settings warns when a plain-HTTP address leaves the local network.
Revoking a device in desktop Settings locks it out at once.

## Build

Needs Android Studio's JDK (or `JAVA_HOME`) and Android SDK Platform 37.1. From the
repository root:

```powershell
npm run build:android
npm run install:android
npm run test:android
```

The npm scripts run the Gradle wrapper through `scripts/gradle.mjs`; Gradle
directly (`.\gradlew.bat :app:assembleDebug` in this folder) works too.

An emulator reaches the PC's loopback at `10.0.2.2`, so
`http://10.0.2.2:3848` with a paired key works without opening the firewall.

## Shared with desktop

Nothing here is a hand copy of the shared core (`packages/core`).
`npm run generate:android` writes:

- `generated/Wire.kt`: the API's JSON as kotlinx.serialization classes, from
  `packages/core/src/wire.ts`.
- `generated/SharedTables.kt`: languages, language aliases, age ratings, sort
  options and default filters.
- `generated/RankingConstants.kt`: the ranker's weights and thresholds.
- `src/test/resources/ranking-parity.json`: the TypeScript ranker's answers
  for a fixed library.

The core's `android.test.ts` fails when these fall behind, and
`RankingParityTest` checks that the Kotlin ranker (`domain/Ranking.kt`) gives
the TypeScript ranker's matches, reasons and profile in every ranking mode.
