// OAuth 2.0 for installed apps: system browser + loopback redirect + PKCE.
// The user signs in on the provider's own page; MusicPilot never sees the password.
const http = require('http');
const crypto = require('crypto');
const { shell } = require('electron');

const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function pkce(encoding = 'base64url') {
  const verifier = b64url(crypto.randomBytes(48));
  const hash = crypto.createHash('sha256').update(verifier).digest();
  return { verifier, challenge: encoding === 'hex' ? hash.toString('hex') : b64url(hash) };
}

// Starts a one-shot server on 127.0.0.1, opens the consent page, resolves with the ?code=...
function loopback({ buildUrl, path = '/callback/', timeoutMs = 5 * 60 * 1000 }) {
  return new Promise((resolve, reject) => {
    const state = b64url(crypto.randomBytes(16));
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (!u.pathname.startsWith(path.replace(/\/$/, ''))) { res.writeHead(404); return res.end(); }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<html><body style="font:18px system-ui;background:#0b0d12;color:#e9ecf3;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${ok ? 'Connected to MusicPilot ✓' : 'Sign-in was not completed'}</h2><p>You can close this tab and return to MusicPilot.</p></div></body></html>`);
      clearTimeout(timer); srv.close();
      if (ok) resolve({ code: u.searchParams.get('code'), redirectUri });
      else reject(new Error(u.searchParams.get('error_description') || u.searchParams.get('error') || 'Authorisation cancelled or state mismatch'));
    });
    let redirectUri;
    const timer = setTimeout(() => { srv.close(); reject(new Error('Sign-in timed out after 5 minutes')); }, timeoutMs);
    srv.listen(0, '127.0.0.1', () => {
      redirectUri = `http://127.0.0.1:${srv.address().port}${path}`;
      const url = buildUrl({ redirectUri, state });
      // developer self-test only: record the consent URL instead of opening a browser
      if (process.env.MP_OAUTH_LOG) require('fs').appendFileSync(process.env.MP_OAUTH_LOG, url + '\n');
      else shell.openExternal(url);
    });
  });
}

async function postForm(url, params) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`${j.error_description || j.error || ('HTTP ' + r.status)}`);
  return j;
}

module.exports = { pkce, loopback, postForm };
