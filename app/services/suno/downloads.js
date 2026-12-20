// "Use Suno in my browser": Google won't let anyone sign in inside an app's built-in browser, so Jonathan can use Suno in
// his normal web browser instead. While that is switched on, songs that land in his Downloads folder from then on are
// COPIED into the Suno inbox (with a .txt/.json lyrics file, cover or video of the same name), and imported from there.
// The files in Downloads are never changed, moved or deleted, and nothing that was already in Downloads is touched.
const fs = require('fs');
const path = require('path');
const { createInboxWatcher } = require('./inbox');
const { cleanFileName, uniquePath } = require('./catcher');

function createDownloadsCatcher({ downloadsDir, inboxDir, statePath, since, onCopied = () => { }, log = () => { }, ...timing }) {
  const sinceMs = (Date.parse(since) || Date.now()) - 2000;
  const isNew = (st) => Math.max(st.mtimeMs, st.birthtimeMs || 0) >= sinceMs;
  const copy = (src, name) => { const dest = uniquePath(inboxDir, name); fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL); return dest; };
  const w = createInboxWatcher({
    dir: downloadsDir, statePath, log, ...timing, accept: (_f, st) => isNew(st),
    onSong: (info) => {
      fs.mkdirSync(inboxDir, { recursive: true });
      const dest = copy(info.file, cleanFileName(path.basename(info.file)));
      const stem = path.basename(dest, path.extname(dest));
      for (const extra of [...(info.sidecars || []), info.cover, info.video].filter(Boolean)) {
        try { const to = path.join(inboxDir, stem + path.extname(extra).toLowerCase().replace('.jpeg', '.jpg')); if (!fs.existsSync(to)) fs.copyFileSync(extra, to, fs.constants.COPYFILE_EXCL); } catch (e) { log('suno', 'extra file not copied', e.message); }
      }
      log('suno', 'copied from Downloads', `${info.file} -> ${dest}`);
      try { onCopied({ file: dest, from: info.file, title: stem, kind: 'audio', name: path.basename(dest) }); } catch { }
      return { copied: dest };
    },
  });
  return {
    start() { w.start(); return this; }, stop: () => w.stop(), scan: () => w.scan(), kick: () => w.kick(),
    // AUTOPILOT's own Downloads scan leaves these alone, so a song isn't imported twice
    claims(f) { try { return path.dirname(path.resolve(f)).toLowerCase() === path.resolve(downloadsDir).toLowerCase() && isNew(fs.statSync(f)); } catch { return false; } },
  };
}

module.exports = { createDownloadsCatcher };
