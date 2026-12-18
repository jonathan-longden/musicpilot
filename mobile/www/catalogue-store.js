// Keeps your catalogue inside the app on this phone (app-private storage; never uploaded anywhere).
// A catalogue file (.mpcat) is a zip with data.json and a media/ folder (covers, song previews, Shorts clips).
const Cap = window.Capacitor;
const native = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const FS = native ? Cap.registerPlugin('Filesystem') : null;
const DIR = 'DATA', ROOT = 'catalogue';
let memory = null;   // browser preview: files kept in memory for this session

function b64(bytes) {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}
async function writeBig(path, bytes) {
  const CH = 3 * 1024 * 1024;
  for (let i = 0; i < bytes.length || i === 0; i += CH) {
    const o = { path, data: b64(bytes.subarray(i, i + CH)), directory: DIR };
    if (i === 0) await FS.writeFile({ ...o, recursive: true }); else await FS.appendFile(o);
    if (!bytes.length) break;
  }
}

export async function load() {
  if (!native) return memory ? memory.data : null;
  try { const r = await FS.readFile({ path: `${ROOT}/data.json`, directory: DIR, encoding: 'utf8' }); return JSON.parse(r.data); } catch { return null; }
}

export async function mediaResolver() {
  if (!native) { const urls = memory ? memory.urls : {}; return (n) => urls[n] || ''; }
  const { uri } = await FS.getUri({ path: `${ROOT}/media`, directory: DIR });
  return (n) => Cap.convertFileSrc(`${uri}/${n}`);
}

export async function importFile(file, step = () => { }) {
  step(0.02, 'Opening the catalogue file…');
  const zip = new Uint8Array(await file.arrayBuffer());
  let files;
  try { files = window.fflate.unzipSync(zip); } catch { throw new Error('that file isn\'t a MusicPilot catalogue (.mpcat)'); }
  if (!files['data.json']) throw new Error('that file isn\'t a MusicPilot catalogue (no data.json inside)');
  const data = JSON.parse(new TextDecoder().decode(files['data.json']));
  if (!Array.isArray(data.songs) || !data.songs.length) throw new Error('the catalogue has no songs in it');
  const media = Object.keys(files).filter((k) => /^media\/[^/]+$/.test(k) && files[k].length);
  if (!native) {
    const type = (n) => n.endsWith('.jpg') ? 'image/jpeg' : n.endsWith('.mp3') ? 'audio/mpeg' : n.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream';
    const urls = {}; for (const k of media) urls[k.slice(6)] = URL.createObjectURL(new Blob([files[k]], { type: type(k) }));
    memory = { data, urls }; step(1, 'Done'); return data;
  }
  // replace whatever was there before
  try { await FS.rmdir({ path: ROOT, directory: DIR, recursive: true }); } catch { }
  const total = media.reduce((a, k) => a + files[k].length, 0) || 1; let done = 0;
  for (const k of media) {
    step(0.05 + 0.9 * done / total, `Copying ${k.slice(6)}…`);
    await writeBig(`${ROOT}/${k}`, files[k]); done += files[k].length;
  }
  await FS.writeFile({ path: `${ROOT}/data.json`, directory: DIR, data: JSON.stringify(data), encoding: 'utf8', recursive: true });
  step(1, 'Done');
  return data;
}
