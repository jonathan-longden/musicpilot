# Building MusicPilot AI

The easy way (no command line): GitHub builds it for free.
1. Go to the repository's **Actions** tab, then **Build Windows app**.
2. Open the latest green run and download **MusicPilot-AI-installer** under *Artifacts* (a .zip with the setup .exe inside).
   Runs from the `overnight-one-click-fix` branch also put the .exe on a **draft** release (Releases page; only the owner can see drafts).

What the build does: downloads a standard FFmpeg Windows build (GPL, from BtbN/FFmpeg-Builds) into `vendor/ffmpeg.exe`,
runs the tests with it, and packages it next to `app.asar` as `resources/ffmpeg.exe` (where `services/media.js` looks for it).
`ffmpeg.exe` is never committed.

By hand on Windows (developers only): put `ffmpeg.exe` in `app/vendor/`, then in `app/` run `npm ci`, `npm test` and `npm run dist`.
The installer appears in `app/dist/`.

Tests: `npm test` makes broken test songs with ffmpeg (too loud, clipped, too quiet, long silence, DC offset, mono, 22 kHz,
lopsided, out of phase, stops dead, small cover) and checks the measured numbers after "Fix it".
Set `MP_FFMPEG` to use a particular ffmpeg, and `MP_TEST_SUMMARY=folder` to keep a before/after summary.

Make a song (1.4.0): the song engine is NOT in the installer. The app downloads it on first use, from the pinned list in
`engine/manifest-win.json`. To refresh that list (e.g. a newer ACE-Step commit), run the **Song engine** workflow with
`job = manifest` (it commits the new manifests). The `song-test-windows` job then checks a real first-use set-up and a take.
Model weights and large binaries are never committed.
