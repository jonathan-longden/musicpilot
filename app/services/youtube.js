// YouTube Data API v3 — official OAuth (installed-app flow) and resumable uploads.
const fs = require('fs');
const vault = require('./vault');
const { pkce, loopback, postForm } = require('./oauth');

const SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.force-ssl'];
const API = 'https://www.googleapis.com/youtube/v3';
const UP = 'https://www.googleapis.com/upload/youtube/v3';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cfg() { return vault.get('youtube') || {}; }

async function connect(clientId, clientSecret) {
  if (!clientId || !clientSecret) throw new Error('Enter the OAuth client ID and secret from your Google Cloud project first.');
  const { verifier, challenge } = pkce();
  const { code, redirectUri } = await loopback({
    path: '/',
    buildUrl: ({ redirectUri, state }) => 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '), state,
      code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent',
    }),
  });
  const t = await postForm('https://oauth2.googleapis.com/token', { client_id: clientId, client_secret: clientSecret, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri });
  const c = { ...cfg(), client_id: clientId, client_secret: clientSecret, refresh_token: t.refresh_token, access_token: t.access_token, expiry: Date.now() + (t.expires_in - 60) * 1000 };
  vault.set('youtube', c);
  const ch = await api('GET', `${API}/channels?part=snippet,status&mine=true`);
  const it = (ch.items || [])[0];
  vault.set('youtube', { ...cfg(), channel_id: it?.id || '', channel_title: it?.snippet?.title || '(no channel on this account)' });
  return { channel: it?.snippet?.title };
}

async function token() {
  const c = cfg();
  if (!c.refresh_token) throw new Error('YouTube is not connected.');
  if (c.access_token && Date.now() < c.expiry) return c.access_token;
  const t = await postForm('https://oauth2.googleapis.com/token', { client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token, grant_type: 'refresh_token' });
  vault.set('youtube', { ...c, access_token: t.access_token, expiry: Date.now() + (t.expires_in - 60) * 1000 });
  return t.access_token;
}

async function api(method, url, body, headers = {}, raw = false) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + await token(), ...(body && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? (raw ? body : JSON.stringify(body)) : undefined });
    if ((r.status >= 500 || r.status === 429) && attempt < 4) { await sleep(2000 * 2 ** attempt); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error?.message || 'HTTP ' + r.status); e.status = r.status; e.reason = j.error?.errors?.[0]?.reason; throw e; }
    return j;
  }
}

// Resumable upload, 8 MB chunks, resumes after network errors.
async function upload({ file, title, description, tags = [], privacy = 'private', publishAt = null, madeForKids = false }, onProgress = () => { }) {
  const size = fs.statSync(file).size;
  const meta = {
    snippet: { title: title.slice(0, 100), description: description.slice(0, 5000), tags: tags.slice(0, 30), categoryId: '10', defaultLanguage: 'en' },
    status: { privacyStatus: publishAt ? 'private' : privacy, ...(publishAt ? { publishAt } : {}), selfDeclaredMadeForKids: !!madeForKids, containsSyntheticMedia: true },
  };
  const init = await fetch(`${UP}/videos?uploadType=resumable&part=snippet,status`, {
    method: 'POST', body: JSON.stringify(meta),
    headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': String(size), 'X-Upload-Content-Type': 'video/mp4' },
  });
  if (!init.ok) { const j = await init.json().catch(() => ({})); const e = new Error(j.error?.message || 'Upload could not start (HTTP ' + init.status + ')'); e.reason = j.error?.errors?.[0]?.reason; throw e; }
  const loc = init.headers.get('location');
  const fd = fs.openSync(file, 'r'); const CH = 8 * 1024 * 1024; let off = 0, fails = 0;
  try {
    while (true) {
      const n = Math.min(CH, size - off); const buf = Buffer.alloc(n); fs.readSync(fd, buf, 0, n, off);
      let r;
      try {
        r = await fetch(loc, { method: 'PUT', body: buf, headers: { Authorization: 'Bearer ' + await token(), 'Content-Length': String(n), 'Content-Range': `bytes ${off}-${off + n - 1}/${size}` } });
      } catch (e) { r = null; }
      if (r && (r.status === 200 || r.status === 201)) { onProgress(1); return await r.json(); }
      if (r && r.status === 308) { const rg = r.headers.get('range'); off = rg ? +rg.split('-')[1] + 1 : 0; fails = 0; onProgress(off / size); continue; }
      if (++fails > 6) throw new Error('Upload kept failing' + (r ? ' (HTTP ' + r.status + ')' : ' (network)'));
      await sleep(3000 * 2 ** fails);
      // ask the server how much it has before resuming
      const q = await fetch(loc, { method: 'PUT', headers: { Authorization: 'Bearer ' + await token(), 'Content-Range': `bytes */${size}` } }).catch(() => null);
      if (q && q.status === 308) { const rg = q.headers.get('range'); off = rg ? +rg.split('-')[1] + 1 : 0; }
      else if (q && (q.status === 200 || q.status === 201)) return await q.json();
    }
  } finally { fs.closeSync(fd); }
}

async function setThumbnail(videoId, jpg) {
  return api('POST', `${UP}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, fs.readFileSync(jpg), { 'Content-Type': 'image/jpeg' }, true);
}

async function uploadCaptions(videoId, srtPath, language = 'en', name = 'Lyrics') {
  const boundary = 'mp' + Date.now();
  const meta = JSON.stringify({ snippet: { videoId, language, name, isDraft: false } });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
    fs.readFileSync(srtPath), Buffer.from(`\r\n--${boundary}--`)]);
  return api('POST', `${UP}/captions?part=snippet&uploadType=multipart`, body, { 'Content-Type': `multipart/related; boundary=${boundary}` }, true);
}

async function status(videoId) {
  const j = await api('GET', `${API}/videos?part=status,processingDetails&id=${encodeURIComponent(videoId)}`);
  const v = (j.items || [])[0]; if (!v) return { exists: false };
  return { exists: true, privacy: v.status.privacyStatus, upload: v.status.uploadStatus, publishAt: v.status.publishAt, rejection: v.status.rejectionReason, failure: v.status.failureReason, processing: v.processingDetails?.processingStatus };
}

module.exports = { connect, upload, setThumbnail, uploadCaptions, status, isConnected: () => !!cfg().refresh_token, info: () => ({ channel: cfg().channel_title || '', channelId: cfg().channel_id || '' }), disconnect: () => vault.del('youtube') };
