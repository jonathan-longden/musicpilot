// Encrypted storage for OAuth tokens and client secrets.
// Uses Electron safeStorage (Windows DPAPI: only this Windows user on this PC can decrypt).
// Nothing is ever written in plain text; if encryption is unavailable, saving is refused.
const { safeStorage, app } = require('electron');
const fs = require('fs');
const path = require('path');

const file = () => path.join(app.getPath('userData'), 'vault.bin');
let cache = null;

function load() {
  if (cache) return cache;
  try {
    const buf = fs.readFileSync(file());
    cache = JSON.parse(safeStorage.decryptString(buf));
  } catch { cache = {}; }
  return cache;
}
function save() {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is unavailable, so MusicPilot will not store account tokens.');
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), safeStorage.encryptString(JSON.stringify(cache)));
}
module.exports = {
  get: (k) => load()[k],
  set: (k, v) => { load()[k] = v; save(); },
  del: (k) => { delete load()[k]; save(); },
  // what the UI may see: never secrets or tokens, only whether they exist
  summary: () => {
    const v = load(); const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = val && typeof val === 'object'
      ? Object.fromEntries(Object.entries(val).map(([a, b]) => [a, /secret|token/i.test(a) ? (b ? 'set' : '') : b]))
      : (val ? 'set' : '');
    return out;
  },
};
