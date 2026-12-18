# MusicPilot for Android

The one-click song fixer on the phone itself. It runs the same Song Doctor as the Windows app
(`app/services/doctor-core.js`), on ffmpeg.wasm inside a Capacitor 7 app.

- Three tabs: **Songs** (your ranked catalogue: song pages, scores, A&R notes, player with live lyrics, clips, new lyrics for Suno re-takes, release checklist), **Fix** and **To do**.
- The catalogue comes from a private **.mpcat** file (a zip of `data.json` + `media/`) loaded once in the app and kept in app-private storage. It is never in this public repo or built into the APK.
- Fix tab: pick songs, then **Fix it** or **Fix all**. Fixed WAV + MP3 + cover + report are saved to **Documents › MusicPilot fixed**. Originals are only read.
- Install: download `MusicPilot-1.3.0.apk` from the draft release (or the *MusicPilot-Android* artifact of the "Build Android app" workflow), open it, and allow "Install unknown apps" for your browser/Files app when Android asks. A Play Store listing would cost a one-off $25, so this sideloads instead (£0).
- Tests: `npm test` loads a made-up catalogue and fixes test songs in a phone-sized Chromium.
- Build: GitHub Actions (`.github/workflows/build-android.yml`) runs `npm ci`, tests the engine in a phone-sized Chromium (`npm test`), `npx cap sync android` and `./gradlew assembleDebug`.
- Icons/splash come from `app/icon.png` via `scripts/make-icons.py`.

Differences from the PC app: loudness is read with ebur128 (ffmpeg.wasm never prints loudnorm's summary), there's no soxr resampler, and lyric videos/AUTOPILOT stay on the PC.
Not yet tried on a real phone.
