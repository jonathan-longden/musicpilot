# Suno inside MusicPilot (branch `suno-page`, version 1.5.0)

The local ACE-Step song maker didn't sound good enough on a GTX 1660 Ti, so 1.5.0 puts **Suno's own website** inside
MusicPilot and catches what you download from it.

## Why not a Suno API
Suno has no public API. The unofficial "Suno API" wrappers work by reusing your browser session cookies or automating
Suno's site, which breaks Suno's terms. MusicPilot does none of that:
- it shows `https://suno.com/create` in its own saved browser session (`persist:suno`), so you sign in **once** on Suno's
  real sign-in page and stay signed in;
- it never injects scripts into Suno's pages, never reads or stores your Suno cookies or tokens, and never clicks,
  types or generates anything for you;
- Suno's normal sign-in pop-ups (Google, Apple, Discord, Microsoft, Facebook, X) open as proper windows in that same
  session; every other link opens in your normal web browser;
- the only thing it changes is the browser name it shows to websites (the plain Chrome name, without "Electron"),
  because Google refuses sign-ins from browsers that call themselves Electron apps.

## The Suno page
Menu → **Suno**. Back, forward, reload/stop, ⌂ Create (home), an address bar that says **"You are on suno.com"**
(or "Signing in on accounts.google.com" during a sign-in), and a **📂 Suno inbox** button. A small note says songs made on
Suno's free plan can't be released or monetised (Pro or Premier needed). The page keeps running when you switch to
another MusicPilot page, so downloads carry on.

## Downloads → Suno inbox → library
1. Download a song on the Suno page (MP3 or WAV; the cover and video too if you like). MusicPilot saves it **without
   asking** into `Music\MusicPilot\Suno inbox` (created if missing) with a clean name (`Neon Rain.wav`; Suno ids and odd
   characters removed; a second copy becomes `Neon Rain (2).wav`, nothing is ever overwritten) and shows
   **"Got Neon Rain from Suno"** (a Windows notification too if MusicPilot isn't in front).
2. The **inbox watcher** (`services/suno/inbox.js`) watches that folder. Any audio file that lands there, from the Suno
   page or from anything else (e.g. Claude saving a song made through Suno's official connector), is imported **once**,
   after its size has stayed the same for 4 s. Half-downloaded files (`.crdownload`, `.part`, …) and non-audio files are
   ignored. What was imported is remembered in `data\autopilot\suno-inbox.json`, so a restart doesn't import it again.
3. If the same song arrives as WAV and MP3 together, the **WAV** is imported and the MP3 is noted as the other format.
4. **Sidecars**: a `.txt` or `.json` with the same name next to the song gives its lyrics, title and style.
   - `.txt`: either just the lyrics, or `Title: …`, `Style: …`, then `Lyrics:` followed by the lyrics.
   - `.json`: `title`, `lyrics`, `style` (or `tags`), `created`, `id`, `instrumental`. A `prompt`/`description` is kept as a
     description and **never** used as lyrics.
   - With no sidecar, lyrics come from the file's own lyrics tag; otherwise the normal lyric timing transcribes the
     vocals and the song is flagged "check the transcribed lyrics". Lyrics are never made up.
   - A `.jpg/.png` or `.mp4` with the same name (Suno's cover/video) is copied into the song folder as
     `artwork\suno cover.jpg` / `suno video.mp4`.
5. The song then goes through the normal import (`pipeline.importSuno`): measuring/scoring, lyric timing, release
   master, artwork, **Song Doctor one-click Fix** (fixed WAV + MP3 copies in `MusicPilot fixed`), and the lyric video +
   Shorts **if AUTOPILOT's automatic videos are on** (if they're off, everything except the videos is made). Artist is
   your AUTOPILOT artist name, **wilbous** by default. Nothing is posted.
6. The files in the Suno inbox are only read: never changed, moved, renamed or deleted.

Suno songs count as Suno songs for AUTOPILOT's rights check: released only if Suno's creation date (from the file's tags
or the sidecar) is after your Pro start date, otherwise "confirm the rights yourself". Suno WAVs usually carry no
creation date, so they wait for you to tick the box. Nothing is guessed.

## Google sign-in → "Use Suno in my browser" (1.5.0, second build)
Jonathan's first try showed Google's "Couldn't sign you in – this browser or app may not be secure". Google blocks sign-in
inside any app's built-in browser on purpose, and MusicPilot does not try to trick it (no fake browser names, no
borrowed cookies). So there are two honest routes:
- on the Suno page, choose phone number, Apple, Microsoft or Discord (only if his Suno account already uses one);
- **🌐 Use Suno in my browser**: opens suno.com/create in his normal browser (where Google works) and switches on a
  Downloads watcher (`services/suno/downloads.js`). Songs that arrive in his Downloads folder **after** he switched it on
  are copied (with a same-named .txt/.json, cover or video) into the Suno inbox and imported from there as
  "downloaded from Suno in your browser". Nothing already in Downloads is touched; nothing in Downloads is moved or
  changed; AUTOPILOT's own Downloads scan leaves those songs alone so they aren't imported twice. "Turn off" stops it.
  While it is on, any new audio file in Downloads counts as a Suno song, so it's best switched off when not using Suno.

## Make a song (ACE-Step) is hidden, not deleted
Accounts & Settings → App → **Show local song maker (experimental)** brings the "Make a song" page back. All of its code,
the engine download and the CI test are unchanged.

## Tested
- `npm test` → `test/suno.test.js`: file names; which links stay inside / open as sign-in pop-ups / go to the browser;
  the catcher with simulated `will-download` items (saved without asking, clean name, no overwrite, cancelled downloads,
  cover/video); sidecar parsing; the watcher (file grows then settles, picked up once, again not after a restart,
  `.crdownload`/`.part`/PDF/PNG ignored, WAV preferred over MP3, waits while a download is still running, retried later
  if there's no library yet); and an end-to-end run: a test WAV written into the inbox in pieces with a lyrics `.txt`
  is measured, fixed by the Song Doctor (−14 LUFS copies, artist wilbous), lyrics exactly from the `.txt`, original unchanged.
- GitHub Actions `Build Windows app` → `suno-test-windows`: the packaged Windows app does a real download in the Suno
  page's own session (from a local test server) and gets a song copied into the inbox; both go through the whole import
  including lyric timing and videos, once each, inbox files unchanged.

## Not tested (needs Jonathan)
Signing in with phone/Apple/Microsoft/Discord inside the app, and the real browser-download route on his PC.

The Suno page with the real suno.com, signing in (Google/Apple/Discord pop-ups) and downloading from Suno itself: CI
can't sign in to Suno. If Google says the browser isn't secure, sign in with email or another option on Suno's page.
