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

Needs Android Studio's JDK and Android SDK Platform 37.1.

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
cd apps\android
.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug
adb install -r app\build\outputs\apk\debug\app-debug.apk
```

An emulator reaches the PC's loopback at `10.0.2.2`, so
`http://10.0.2.2:3848` with a paired key works without opening the firewall.

## Shared with desktop

`app/src/main/assets/rescore-shared.json` (languages, age ratings, sort options,
default filters) and `app/src/test/resources/ranking-parity.json` are written
by `npm run export:android --workspace=rescore` from the desktop sources. The
desktop's `android-export.test.ts` fails when they are stale, and
`RankingParityTest` checks the Kotlin ranker (`domain/Ranking.kt`) gives the
desktop ranker's matches, reasons and profile in every ranking mode.
