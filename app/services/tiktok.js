// TikTok Content Posting API — official Login Kit for Desktop (PKCE, loopback) + Direct Post / Inbox upload.
const fs = require('fs');
const vault = require('./vault');
const { pkce, loopback, postForm } = require('./oauth');

const OPEN = 'https://open.tiktokapis.com';
// Inbox (draft) uploads only: these are the two scopes registered on the TikTok app.
const SCOPES = 'user.info.basic,video.upload';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cfg = () => vault.get('tiktok') || {};

async function connect(clientKey, clientSecret) {
  if (!clientKey || !clientSecret) throw new Error('Enter the client key and secret from your TikTok developer app first.');
  const { verifier, challenge } = pkce('hex');   // TikTok desktop: hex-encoded SHA256
  const { code, redirectUri } = await loopback({
    path: '/callback/',
    buildUrl: ({ redirectUri, state }) => 'https://www.tiktok.com/v2/auth/authorize/?' + new URLSearchParams({
      client_key: clientKey, response_type: 'code', scope: SCOPES, redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: 'S256',
    }),
  });
  const t = await postForm(`${OPEN}/v2/oauth/token/`, { client_key: clientKey, client_secret: clientSecret, code, grant_type: 'authorization_code', redirect_uri: redirectUri, code_verifier: verifier });
  vault.set('tiktok', { client_key: clientKey, client_secret: clientSecret, access_token: t.access_token, refresh_token: t.refresh_token, expiry: Date.now() + (t.expires_in - 60) * 1000, open_id: t.open_id, scope: t.scope });
  const info = await userInfo().catch(() => null);
  vault.set('tiktok', { ...cfg(), nickname: info?.display_name || '' });
  return { nickname: cfg().nickname, scope: t.scope };
}

// user.info.basic: who is connected (shown in the app so the artist can check the right account is linked)
async function userInfo() {
  const r = await fetch(OPEN + '/v2/user/info/?fields=open_id,display_name,avatar_url', { headers: { Authorization: 'Bearer ' + await token() } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j.error && j.error.code && j.error.code !== 'ok')) throw new Error(j.error?.message || 'HTTP ' + r.status);
  return j.data?.user || {};
}
const canDirectPost = () => String(cfg().scope || '').includes('video.publish');

async function token() {
  const c = cfg(); if (!c.refresh_token) throw new Error('TikTok is not connected.');
  if (Date.now() < c.expiry) return c.access_token;
  const t = await postForm(`${OPEN}/v2/oauth/token/`, { client_key: c.client_key, client_secret: c.client_secret, grant_type: 'refresh_token', refresh_token: c.refresh_token });
  vault.set('tiktok', { ...c, access_token: t.access_token, refresh_token: t.refresh_token || c.refresh_token, expiry: Date.now() + (t.expires_in - 60) * 1000 });
  return t.access_token;
}

async function call(path, body) {
  for (let a = 0; ; a++) {
    const r = await fetch(OPEN + path, { method: 'POST', headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if ((r.status === 429 || r.status >= 500) && a < 4) { await sleep(3000 * 2 ** a); continue; }
    if (!r.ok || (j.error && j.error.code && j.error.code !== 'ok')) { const e = new Error(j.error?.message || 'HTTP ' + r.status); e.reason = j.error?.code; throw e; }
    return j.data;
  }
}

const creatorInfo = () => call('/v2/post/publish/creator_info/query/');

function chunking(size) {
  const MIN = 5 * 1024 * 1024, CH = 10 * 1024 * 1024;
  if (size <= MIN) return { chunk_size: size, total_chunk_count: 1 };
  const count = Math.max(1, Math.floor(size / CH));
  return { chunk_size: CH, total_chunk_count: count };   // trailing bytes ride in the last chunk
}

async function sendFile(uploadUrl, file, { chunk_size, total_chunk_count }) {
  const size = fs.statSync(file).size; const fd = fs.openSync(file, 'r');
  try {
    for (let i = 0; i < total_chunk_count; i++) {
      const start = i * chunk_size, end = i === total_chunk_count - 1 ? size - 1 : start + chunk_size - 1;
      const buf = Buffer.alloc(end - start + 1); fs.readSync(fd, buf, 0, buf.length, start);
      for (let a = 0; ; a++) {
        const r = await fetch(uploadUrl, { method: 'PUT', body: buf, headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length), 'Content-Range': `bytes ${start}-${end}/${size}` } }).catch(() => null);
        if (r && (r.status === 201 || r.status === 206 || r.status === 200)) break;
        if (a >= 4) throw new Error('TikTok upload chunk failed' + (r ? ' (HTTP ' + r.status + ')' : ''));
        await sleep(3000 * 2 ** a);
      }
    }
  } finally { fs.closeSync(fd); }
}

// Direct Post. Until TikTok audits the developer app, privacy must be SELF_ONLY and the account private.
async function directPost(file, { caption, privacy = 'SELF_ONLY', aigc = true }) {
  const info = await creatorInfo();
  const options = info.privacy_level_options || [];
  const privacy_level = options.includes(privacy) ? privacy : (options.includes('SELF_ONLY') ? 'SELF_ONLY' : options[0]);
  const size = fs.statSync(file).size; const ch = chunking(size);
  const d = await call('/v2/post/publish/video/init/', {
    post_info: { title: caption.slice(0, 2200), privacy_level, disable_duet: false, disable_stitch: false, disable_comment: false, video_cover_timestamp_ms: 1000, brand_content_toggle: false, brand_organic_toggle: true, is_aigc: !!aigc },
    source_info: { source: 'FILE_UPLOAD', video_size: size, ...ch },
  });
  await sendFile(d.upload_url, file, ch);
  return { publish_id: d.publish_id, privacy_level };
}

// Inbox upload: the clip lands in the TikTok app as a draft notification; you finish and post it on your phone.
async function inboxUpload(file) {
  const size = fs.statSync(file).size; const ch = chunking(size);
  const d = await call('/v2/post/publish/inbox/video/init/', { source_info: { source: 'FILE_UPLOAD', video_size: size, ...ch } });
  await sendFile(d.upload_url, file, ch);
  return { publish_id: d.publish_id };
}

const status = (publish_id) => call('/v2/post/publish/status/fetch/', { publish_id });

module.exports = { userInfo, canDirectPost, connect, directPost, inboxUpload, status, creatorInfo, chunking, isConnected: () => !!cfg().refresh_token, info: () => ({ nickname: cfg().nickname || '', scope: cfg().scope || '' }), disconnect: () => vault.del('tiktok') };
