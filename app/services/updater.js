// Free update checker: looks at the latest GitHub Release of the MusicPilot repository.
const { app, shell } = require('electron');
const cmp = (a, b) => { const x = a.replace(/^v/, '').split('.').map(Number), y = b.replace(/^v/, '').split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; };

async function check(repo) {
  const current = app.getVersion();
  if (!repo) return { current, state: 'off', message: 'No update channel set.' };
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MusicPilot-AI' } });
    if (r.status === 404) return { current, state: 'none', message: `No releases published on github.com/${repo} yet.` };
    if (!r.ok) return { current, state: 'error', message: 'GitHub answered HTTP ' + r.status };
    const j = await r.json(); const latest = j.tag_name || j.name || '0.0.0';
    const asset = (j.assets || []).find((a) => /setup.*\.exe$/i.test(a.name));
    return cmp(latest, current) > 0
      ? { current, latest, state: 'available', url: asset?.browser_download_url || j.html_url, notes: (j.body || '').slice(0, 800) }
      : { current, latest, state: 'current', message: 'You have the latest version.' };
  } catch (e) { return { current, state: 'error', message: 'Could not reach GitHub: ' + e.message }; }
}
module.exports = { check, open: (u) => /^https:\/\/(github\.com|objects\.githubusercontent\.com)\//.test(u) && shell.openExternal(u), cmp };
