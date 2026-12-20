// Suno download catcher: when Jonathan downloads a song (MP3/WAV), its cover or its video on the Suno page inside
// MusicPilot, the file is saved straight into the "Suno inbox" folder with a clean name (never overwriting anything).
// The inbox watcher then imports the song. This only handles files he chose to download himself: nothing is clicked or
// fetched for him, and his Suno cookies/tokens are never read or stored.
const fs = require('fs');
const path = require('path');

const AUDIO_EXT = ['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.aif'];
const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp'];
const VIDEO_EXT = ['.mp4', '.mov', '.webm', '.m4v'];
const MIME_EXT = {
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav', 'audio/vnd.wave': '.wav',
  'audio/flac': '.flac', 'audio/x-flac': '.flac', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac', 'audio/ogg': '.ogg', 'audio/opus': '.opus',
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov',
};

function kindOf(name, mime = '') {
  const ext = path.extname(String(name || '')).toLowerCase();
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  if (AUDIO_EXT.includes(ext) || m.startsWith('audio/')) return 'audio';
  if (IMAGE_EXT.includes(ext) || m.startsWith('image/')) return 'image';
  if (VIDEO_EXT.includes(ext) || m.startsWith('video/')) return 'video';
  return 'other';
}

// "Neon Rain_ 3f2a…-uuid.WAV" -> "Neon Rain.wav". Windows-safe, no trailing dots/spaces, never empty.
function cleanFileName(name, mime = '') {
  let base = path.basename(String(name || '').replace(/\\/g, '/'));
  let ext = path.extname(base);
  if (!/^\.[a-z0-9]{1,5}$/i.test(ext)) ext = '';
  let stem = ext ? base.slice(0, -ext.length) : base;
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  const known = [...AUDIO_EXT, ...IMAGE_EXT, ...VIDEO_EXT, '.txt', '.json', '.zip', '.pdf'];
  if (ext && !known.includes(ext.toLowerCase()) && MIME_EXT[m]) { stem += ext; ext = ''; }   // "Song v1.2" + audio/wav
  if (!ext && MIME_EXT[m]) ext = MIME_EXT[m];
  ext = ext.toLowerCase(); if (ext === '.jpeg') ext = '.jpg';
  stem = stem.replace(/_+/g, ' ')
    .replace(/[\s_-]*\(?\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b\)?/gi, '')   // Suno clip ids
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/_+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '').replace(/^[.\s]+/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) stem += ' song';
  if (!stem) stem = 'Suno song';
  return stem.slice(0, 120) + ext;
}

// a path in dir that does not exist yet: "Name.wav", "Name (2).wav", ...
function uniquePath(dir, fileName, taken = new Set()) {
  const ext = path.extname(fileName), stem = fileName.slice(0, fileName.length - ext.length);
  for (let k = 1; ; k++) {
    const p = path.join(dir, k === 1 ? fileName : `${stem} (${k})${ext}`);
    if (!fs.existsSync(p) && !taken.has(p.toLowerCase())) return p;
  }
}

const titleOf = (file) => path.basename(file, path.extname(file)).replace(/\s\(\d+\)$/, '');

// item: an Electron DownloadItem (or anything with the same methods, for tests)
function createCatcher({ inboxDir, onSaved = () => { }, onStarted = () => { }, onFailed = () => { }, log = () => { } }) {
  const pending = new Set();   // lower-case paths still being written
  function handle(item) {
    const name = item.getFilename(); const mime = (item.getMimeType && item.getMimeType()) || '';
    const kind = kindOf(name, mime);
    fs.mkdirSync(inboxDir, { recursive: true });
    const dest = uniquePath(inboxDir, cleanFileName(name, mime), pending);
    item.setSavePath(dest);   // saves without asking
    pending.add(dest.toLowerCase());
    const info = { file: dest, name: path.basename(dest), title: titleOf(dest), kind, from: name };
    log('suno', 'download started', `${name} -> ${dest}`);
    try { onStarted(info); } catch { }
    item.once('done', (_e, state) => {
      pending.delete(dest.toLowerCase());
      if (state === 'completed') { log('suno', 'download saved', dest); try { onSaved(info); } catch { } }
      else { log('suno', 'download ' + state, name); try { onFailed({ ...info, state }); } catch { } }
    });
    return dest;
  }
  return {
    handle,
    attach(ses) { ses.on('will-download', (_e, item) => handle(item)); },
    isPending: (p) => pending.has(String(p).toLowerCase()),
    pendingCount: () => pending.size,
  };
}

// ---------- where links may go ----------
// suno: stays in the Suno page. auth: Suno's normal sign-in providers (pop-up windows in the same Suno session).
// external: anything else opens in his normal web browser.
const AUTH_HOSTS = [
  'accounts.google.com', 'accounts.youtube.com', 'myaccount.google.com', 'oauth2.googleapis.com', 'www.google.com',
  'appleid.apple.com', 'idmsa.apple.com', 'gsa.apple.com',
  'discord.com', 'www.discord.com', 'canary.discord.com', 'ptb.discord.com',
  'login.microsoftonline.com', 'login.live.com', 'account.live.com',
  'www.facebook.com', 'facebook.com', 'm.facebook.com', 'web.facebook.com',
  'twitter.com', 'x.com', 'api.twitter.com', 'api.x.com',
  'challenges.cloudflare.com', 'hcaptcha.com', 'newassets.hcaptcha.com', 'www.recaptcha.net',
];
function hostOf(u) { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.hostname.toLowerCase() : null; } catch { return null; } }
function classifyUrl(u) {
  const h = hostOf(u); if (!h) return String(u || '').startsWith('about:blank') ? 'blank' : 'blocked';
  if (/^https:/i.test(u) && /(^|\.)suno\.(com|ai)$/.test(h)) return 'suno';
  if (/^https:/i.test(u) && (AUTH_HOSTS.includes(h) || /(^|\.)clerk\.(accounts\.dev|com)$/.test(h) || /\.clerk\.suno\.com$/.test(h))) return 'auth';
  return 'external';
}
// Google refuses sign-in from browsers that announce themselves as Electron apps; show the plain Chrome name instead.
function plainUserAgent(ua) { return String(ua || '').replace(/\s(Electron|musicpilot-ai|MusicPilot AI|MusicPilotAI)\/[^\s]+/gi, '').replace(/\s+/g, ' ').trim(); }

module.exports = { createCatcher, cleanFileName, uniquePath, kindOf, classifyUrl, hostOf, plainUserAgent, titleOf, AUDIO_EXT, IMAGE_EXT, VIDEO_EXT };
