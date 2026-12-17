# Where this code came from

Recovered on 17 Dec 2026 from the installed release `musicpilot-ai-setup-1.2.0.exe`
(the app's `resources/app.asar`), because the original project folder was never put on GitHub.

What is here: everything inside the packaged app (main process, services, UI, vendor files) — readable, not minified, except the third-party `ui/vendor` files.

What is NOT here (was not inside the package):
- `ffmpeg.exe` — the installer shipped it next to app.asar as `resources/ffmpeg.exe` (a standard FFmpeg Windows build). It needs re-adding at build time (download in the build script/CI), not committed (64 MB).
- The original build setup (electron / electron-builder dev dependencies, build config, lock file). `package.json` here is the trimmed runtime one; a build config has to be recreated to make a new installer.
