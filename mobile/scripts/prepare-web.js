// Copies the shared Song Doctor core and the ffmpeg.wasm files into www/ (run before building the Android app).
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const www = path.join(root, 'www');
const nm = (...p) => path.join(root, 'node_modules', ...p);
const copyDir = (from, to, filter = () => true) => {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) if (filter(f)) fs.copyFileSync(path.join(from, f), path.join(to, f));
};
fs.copyFileSync(path.join(root, '..', 'app', 'services', 'doctor-core.js'), path.join(www, 'doctor-core.js'));
copyDir(nm('@ffmpeg', 'ffmpeg', 'dist', 'esm'), path.join(www, 'vendor', 'ffmpeg'), (f) => f.endsWith('.js'));
copyDir(nm('@ffmpeg', 'core', 'dist', 'esm'), path.join(www, 'vendor', 'core'));
fs.copyFileSync(nm('@capacitor', 'core', 'dist', 'capacitor.js'), path.join(www, 'vendor', 'capacitor.js'));
fs.copyFileSync(nm('fflate', 'umd', 'index.js'), path.join(www, 'vendor', 'fflate.js'));
copyDir(path.join(root, '..', 'app', 'ui', 'fonts'), path.join(www, 'fonts'), (f) => f.startsWith('inter-'));
console.log('www/ ready');
