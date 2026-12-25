# Rescore for Android

A Kotlin and Jetpack Compose client of the Rescore catalogue API. It has the
desktop's Discover filters, Ranked for you, the library (watched, watchlist,
not for me, with 1 to 10 scores), title details with match reasons, IMDb
ratings.csv import, library JSON export, saved searches, ranking mode and
theme. The library lives in the
catalogue, so the phone and the desktop share one library when they use the
same catalogue.

Phones get a bottom bar and open titles full screen; landscape, tablets and
foldables get a side rail and show the open title beside its list. Its three
icons are Discover, For you and Library, with no text beside them; screen
readers still hear the names. Tapping the current one again closes the open
title, then scrolls the list to the top. Settings opens from the gear on each
of the three, and Your taste from For you.

When a Discover search has no match inside the filters, it searches every title
and says which filters hide each one. Swipe a Library row left, or hold it, to
remove the title; Undo puts it back.

Not ported: IMDb Check-ins import (it signs in to IMDb in a browser window),
and catalogue rebuild and service controls, which stay on the PC that hosts the catalogue.

## Connect to a server

The app opens on **Catalogue configuration** and shows nothing else until it is
connected. Enter the server's address and its password (set with
the `rescore-server` skill; see
[`docs/server-deployment.md`](../../docs/server-deployment.md)). The phone
trades the password for a key of its own and keeps only the key. Typing a
device key by hand is not supported. Change the server later in **Settings →
Connection**.

New connections need HTTPS. Connecting to a catalogue on a PC is deprecated:
the pairing scan is gone, and a phone connected to a PC earlier keeps working
but says so in Settings. Debug builds also accept an `http://` address, for an
API in development.

## Offline library and sync

The phone keeps its own copy of your library and a queue of edits, in one file
(`files/library-sync.json`, code in `sync/`). Ratings, status changes and removals save on the
phone at once and show in Library and on the title page, online or not. They
reach the catalogue on the next sync:

- when you make them, and whenever the app opens or another device changes
  something while the app is on screen (it follows `GET /v1/sync/events`);
- in the background once a network is available (WorkManager), even with the
  app closed.

Edits go oldest first, then the phone reads what changed. The newest edit of a
title wins, whichever device made it: an older one gets 409 and the phone shows
the newer state. Edit times follow the catalogue's clock (from each response's
`Date` header). Connecting to a different catalogue starts the copy over and
drops edits queued for the old one; Settings says how many. The ranking mode travels the same way (a
`rankingMode` preference): choose it on either app and the other follows; the
newer choice wins. Theme and filters stay on each device. Discover and the
ratings.csv import still need the catalogue.

## Loading

Titles never wait long for taste. Discover and title pages show at once and
their matches follow if learning takes more than a moment; a page ordered by
match then takes its order, unless you have started scrolling. For You opens
from the title pool stored on the phone, then asks the catalogue for a newer
one and ranks again if there is one. Only a phone without a stored pool waits
for it.

**Settings → Export request log** saves what each request took as the phone saw
it: connection, first answer, total, size, network and any failure, plus the
time spent reading the pool and learning taste. Posters are logged only when
slow or failed. Paths are logged without their queries. The log lives in
`files/requests.log` and keeps about 512 KB.

## Build and install

Needs Android Studio's JDK (or `JAVA_HOME`) and Android SDK Platform 37.1. From the
repository root:

```powershell
npm run android:release
npm run android:debug
```

`android:release` builds and installs **Rescore** (`app.rescore`), the app for
everyday use. `android:debug` builds, installs and launches **Rescore Debug**
(`app.rescore.debug`), a separate app with its own data and connection, so
testing never replaces the release app. Both install on the connected phone,
or on a running emulator when no phone is connected; set `ANDROID_SERIAL` to
choose another device.

### Release key

Android updates an installed app only with a build signed by the same key, and
uninstalling to get past that loses the app's connection. So the release build has
its own key, `%USERPROFILE%\.android\rescore-release.keystore` (or the path in
`RESCORE_RELEASE_KEYSTORE`), kept apart from `debug.keystore`, which Android
tooling may recreate. Its alias and passwords are the debug key's
(`androiddebugkey`, `android`); `build.gradle.kts` and
`scripts/android-signing.ts` both name them.

**Back the keystore up.** If it is lost, the next release install needs an
uninstall and a new sign-in. Before Gradle runs, `android:release` checks the
key that signed the Rescore on the device and stops if it is not the release
key. It never uninstalls the app.

`npm test -w apps/android` runs the unit tests. The scripts run Gradle through
`scripts/android.ts`; Gradle directly (`.\gradlew.bat :app:assembleDebug` in
this folder) works too.

An emulator reaches the PC's loopback at `10.0.2.2`, so
`http://10.0.2.2:3848` with its password works in a debug build without opening
the firewall.

## Shared with desktop

Nothing here is a hand copy of the shared core (`packages/core`).
`npm run generate-kotlin -w packages/core` writes:

- `generated/Wire.kt`: the API's JSON as kotlinx.serialization classes, from
  `packages/core/src/wire.ts`.
- `generated/SharedTables.kt`: languages, language aliases, age ratings, sort
  options and default filters.
- `generated/RankingConstants.kt`: the ranker's settings.
- `src/test/resources/ranking-parity.json`: the TypeScript ranker's answers
  for a fixed library.

The core's `android.test.ts` fails when these fall behind, and
`RankingParityTest` checks that the Kotlin ranker (`domain/Ranking.kt`, with
its models in `domain/TasteModel.kt`) gives the TypeScript ranker's matches,
predictions, reasons and profile in every ranking mode.
