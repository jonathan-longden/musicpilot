# Posting videos (1.6.0)

- **AUTOPILOT > Ready to post > Approve & post now**: approve a song once and its videos go out straight away, not on the calendar. Nothing goes out without that approval (or the full release checks, for calendar posts).
- **TikTok**: clips arrive as drafts; you tap Post in the TikTok app.
- **YouTube**: uploads from a Google project that has not passed YouTube's API audit are locked private and can't be published afterwards. Without the audit MusicPilot hands you the file and text to upload on youtube.com. If the audit box is ticked but YouTube locks an upload, MusicPilot unticks it and stops after that one video.
- Expired logins and daily limits pause uploads with a plain message, and they resume by themselves.
- Uploads interrupted by closing the app are recovered; approving or skipping songs during an upload is no longer lost.

Tests: `test/posting.test.js` (pretend accounts; nothing real is contacted).
