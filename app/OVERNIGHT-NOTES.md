# Overnight work: one-click "Fix it" (branch `overnight-one-click-fix`)

Version bumped to **1.3.0**. Nothing was merged into `main` or `app-source`.

## What the app already detected before tonight
- Quality Reports showed measured "technical" scores (loudness, true peak, clipping, dynamics, crest factor) from `services/analyse.js`, plus on-device checks in `ui/loudness.js` (stereo correlation, abrupt ending).
- The new-song watcher flagged peaks above −0.1 dBTP, very quiet masters (< −18 LUFS) and missing embedded lyrics.
- The existing "⚡ Fix now" button applied *release-planning* suggestions from `data/fixes.json` (pairing, release month, tags) and could make a FLAC release master. It did not fix audio problems in general.

## What "🩺 Fix it" now does (`services/doctor.js`)
Checks (all measured, never a judgement of the music):
loudness vs −14 LUFS, true peak vs −1 dBTP, clipped spots / samples at full scale, silence or faint noise (< −50 dBFS) at the start (> 0.75 s) or end (> 2 s), abrupt start, song that stops dead, DC offset, mono / more than 2 channels, out-of-phase channels, left/right imbalance (> 3 dB), sample rate / bit depth / format, title / artist / year tags, cover art presence and size.

Fixes, in one ffmpeg run per stage:
1. Clean-up pass into a 32-bit float temp file: channels → stereo, resample to 44.1 kHz (soxr when the ffmpeg build has it), trim silence (keeps 0.1 s before the music and 0.5 s after), exact DC removal, polarity flip for out-of-phase channels, channel balance, and repair of flat-topped clipping (`adeclip`, only for lossless sources that are not wrecked).
2. Measure that temp file, then set the level: plain gain to −14 LUFS; if that would push peaks over −1 dBTP, a 4×-oversampled limiter does the rest. Limits: never more than 5 dB of peak limiting and never more than 18 dB of boost (the report says when it "stopped short of −14").
3. 20 ms fade-in where the start was abrupt or trimmed; 2 s fade-out when the song stopped dead; 0.5 s fade on trimmed tails.
4. Triangular high-pass dither to **WAV 44.1 kHz 16-bit**, then **MP3 320 kbps** (ID3v2.3, cover embedded, lyrics tag kept). If the MP3's true peak creeps over −1 dBTP it is re-encoded slightly quieter.
5. Cover: library `cover_3000x3000.jpg` if there is one, else the embedded picture, square-cropped/enlarged to 3000×3000 (the report says when it was enlarged).
6. Re-check the new WAV and compare. If loudness, peaks, clipping, silence, DC, balance or length got worse, the new files are deleted and the report says so.

Where files go: a **`MusicPilot fixed`** folder inside the song's library folder (library songs) or inside the chosen folder. Never next to it with the same name; a second run makes "(fixed) 2". The watcher and scanner skip `MusicPilot fixed` folders, so fixed copies are not picked up as "new songs".
Each fix writes `… - fix report.txt` (plain English) and `.json`.

## Where it is in the app
- **Fix Songs** page (new, second in the menu): "My library" or "Choose a folder…", **Check all**, **⚡ Fix all**, per-song **🩺 Fix it** and **Details** (before/after, what still needs you, Show files / Open report / Play fixed version).
- **Quality Reports**: new "🩺 Song health" card above the waveform with the same button.
- **Music Library**: "🩺 Fix all songs" button.
- **AUTOPILOT**: new tick-box "Fix each new song automatically" (on by default). New songs get their fixed copies as part of the automatic video/release-pack run.
- The welcome screen (no library found) now also offers "🩺 Fix songs in a folder".

## Decisions made without asking (nobody was awake)
- Output is WAV 44.1/16 + MP3 320k as asked. The existing FLAC release master is left exactly as it was (the old code noted RouteNote takes FLAC).
- Artist tag "wilbous" (editable on the Fix Songs page) is only written into files that look like his: made with Suno, untagged, or already tagged with his name. Anyone else's artist tag is left alone (no invented credits).
- Year comes only from an existing tag or the Suno creation date. If neither exists it is listed under "still needs you", never guessed.
- No cover is generated for songs that have none outside the library (the video pipeline already makes one for library songs). Listed under "still needs you".
- "Sounds mono" (identical left/right) is reported but not changed: widening is a creative choice.
- MP3 sources: clipped spots are not "repaired" (MP3 decoding blurs them; it would be slow guesswork). Peaks are lowered instead and the report says the baked-in damage can't be fully undone.
- The old "⚡ Fix now" button (release-planning suggestions) is renamed "⚡ Apply suggestions" so there aren't two different buttons both called "fix".

## Other polish
- Update checker pointed at `jonathan-longden/musicpilot-ai`, which isn't his repo. Now `jonathan-longden/musicpilot`.
- The app now remembers where it found the library, and also looks in Documents/Desktop/home `MusicPilot`, so a new version installed somewhere else still finds it.
- Lyric editor, Video Studio, Social, Spotify Release and Quality Reports no longer crash on an empty library. They show a friendly message instead.
- `media.js` no longer needs Electron to load (so it can be tested), and `MP_FFMPEG` can point the app at a specific ffmpeg.

## Build
See `BUILDING.md`. GitHub Actions (`.github/workflows/build-windows.yml`) builds the installer on `windows-latest`, downloads ffmpeg there (never committed), runs the tests with that exact `ffmpeg.exe`, opens the packaged app once to screenshot every page, and uploads the installer as an artifact and to a **draft** release.

## Not tested
- The real Windows app on his PC, with his real library and real Suno files. The app was run on Linux (Electron + Xvfb) with a test library, and the CI opens the packaged Windows app automatically, but nobody has clicked through it on Windows.
- Upgrading over his installed 1.2.0 (installer settings were recreated; the original build config was lost).
