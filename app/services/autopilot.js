// AUTOPILOT — turns finished songs into a schedule and carries it out, with retries and a full history.
// Runs in the main process, so it keeps working while MusicPilot sits in the system tray.
const fs = require('fs');
const path = require('path');
const youtube = require('./youtube');
const tiktok = require('./tiktok');
const media = require('./media');

let ROOT = null, notify = () => { }, onChange = () => { }, onNewSongs = () => { }, timer = null, busy = false, skipFile = () => false;
const DAY = 86400000;
const AUDIO = ['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.aif'];

const p = (...a) => path.join(ROOT, 'data', 'autopilot', ...a);
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJSON = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(o, null, 1)); fs.renameSync(f + '.tmp', f); };

const DEFAULTS = {
  enabled: false,
  channels: { ytFull: true, ytShorts: true, tiktok: true, routenote: true },
  tiktokMode: 'inbox',          // 'inbox' = drafts to your TikTok app (works before audit); 'direct' = posts itself
  ytAudited: false,             // until Google audits your API project, YouTube forces API uploads to private
  minScore: 75, requireTier: true, requireLyricsChecked: true,
  proStart: '',                 // date your Suno Pro subscription began
  cadenceWeeks: 3, leadDays: 28, releaseWeekday: 5, postHour: 18,
  watchFolders: [], startWithWindows: true,
  postAsap: true,               // approved songs upload straight away; the calendar is then only for Spotify release dates
  autoVideos: true,             // make videos + release pack for each new song as soon as it is found (nothing is posted)
  autoLyrics: true,             // time lyrics with the free on-device speech model (downloaded once, ~250 MB)
  autoFix: true,                // run the one-click song fix on each new song (fixed WAV + MP3 copies; the original is never changed)
};
const settings = () => ({ ...DEFAULTS, ...readJSON(p('settings.json'), {}), channels: { ...DEFAULTS.channels, ...(readJSON(p('settings.json'), {}).channels || {}) } });
const plan = () => readJSON(p('plan.json'), []);
const savePlan = (pl) => { writeJSON(p('plan.json'), pl); onChange(); };
// Save one item into the plan as it is on disk now. Uploads take minutes, and you may approve or skip other songs meanwhile.
function saveItem(it) {
  const pl = plan(); const i = pl.findIndex((x) => x.id === it.id);
  if (i >= 0) pl[i] = it; else if (it.result) pl.push(it);   // removed from the plan mid-upload: keep the record of what went up
  savePlan(pl);
}

function log(songId, kind, event, detail = '') {
  fs.mkdirSync(p(), { recursive: true });
  fs.appendFileSync(p('history.jsonl'), JSON.stringify({ at: new Date().toISOString(), songId, kind, event, detail: String(detail).slice(0, 400) }) + '\n');
}
function history(limit = 300) {
  try { return fs.readFileSync(p('history.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).slice(-limit).reverse(); } catch { return []; }
}

// ---------- library helpers ----------
function library() {
  const rep = readJSON(path.join(ROOT, 'data', 'report.json'), []);
  const songsDir = path.join(ROOT, 'Songs');
  for (const r of rep) {
    r.meta = readJSON(path.join(ROOT, 'data', 'meta', r.id + '.json'), {});
    r.user = readJSON(path.join(ROOT, 'data', 'user', r.id + '.json'), {});
    r.dir = r.folder_name ? path.join(songsDir, r.folder_name) : (fs.existsSync(path.join(songsDir, r.title)) ? path.join(songsDir, r.title) : null);
  }
  return rep;
}
const has = (f) => f && fs.existsSync(f);
function files(r) {
  const d = r.dir; if (!d) return {};
  const rel = path.join(d, 'release'); const ls = fs.existsSync(rel) ? fs.readdirSync(rel) : [];
  return {
    full: path.join(d, 'full_youtube_16x9.mp4'), v30: path.join(d, 'vertical_30s_tiktok_shorts.mp4'), v15: path.join(d, 'vertical_15s_tiktok_shorts.mp4'),
    thumb: path.join(d, 'artwork', 'youtube_thumbnail_1280x720.jpg'), cover: path.join(d, 'artwork', 'cover_3000x3000.jpg'),
    srt: path.join(d, 'social', 'captions_youtube.srt'), yt: path.join(d, 'social', 'youtube.txt'), s30: path.join(d, 'social', 'shorts_tiktok_30s.txt'), s15: path.join(d, 'social', 'shorts_tiktok_15s.txt'),
    master: ls.find((f) => /release master\.flac$/i.test(f)) ? path.join(rel, ls.find((f) => /release master\.flac$/i.test(f))) : null,
  };
}
function section(txt, name) { const m = (txt || '').match(new RegExp(name + ':\\n([\\s\\S]*?)(\\n\\n[A-Z][A-Z /+]+:|$)')); return m ? m[1].trim() : ''; }
function copyFor(r, kind) {
  const f = files(r); const read = (x) => has(x) ? fs.readFileSync(x, 'utf8') : '';
  const yt = read(f.yt), s = read(kind.endsWith('15') ? f.s15 : f.s30);
  const tags = [section(s, 'HASHTAGS'), ...(r.user?.extraTags || [])].filter(Boolean).join(' ');
  const caption = (section(s, 'CAPTION OPTIONS').split('\n')[kind.endsWith('15') ? 1 : 0] || '').replace(/^\s*\d+\.\s*/, '').trim();
  return {
    title: kind === 'yt_full' ? (section(yt, 'TITLE') || `${r.meta?.artist || 'wilbous'} – ${r.title} (Official Lyric Video)`) : `${r.title} 🎵 ${caption.split(/[.!?]/)[0].slice(0, 60)} #Shorts`.slice(0, 100),
    description: kind === 'yt_full' ? section(yt, 'DESCRIPTION').replace(/\n*\(Lyrics transcribed automatically:[^)]*\)/g, '').trim() : `${caption}\n\nFull lyric video on the channel.\n${tags} #Shorts`,
    tags: section(yt, 'TAGS').split(',').map((x) => x.trim()).filter(Boolean),
    caption: `${caption} ${tags}`.trim(),
  };
}

// ---------- rights & eligibility ----------
function rights(r, s) {
  if (r.user.rightsConfirmed) return { ok: true, why: 'You confirmed the rights for this song' };
  if (r.meta.generated) return { ok: false, why: 'Made on your PC by MusicPilot (ACE-Step, MIT licence, commercial use allowed by the model card). Tick "I confirm I hold commercial rights" once you are happy to release it.' };
  const created = r.meta.suno_created;
  if (!created) return { ok: false, why: 'No Suno creation date in the file: confirm the rights yourself' };
  if (!s.proStart) return { ok: false, why: 'Set the date your Suno Pro plan started (AUTOPILOT settings)' };
  return new Date(created) >= new Date(s.proStart)
    ? { ok: true, why: `Made ${created.slice(0, 10)}, while on Suno Pro` }
    : { ok: false, why: `Made ${created.slice(0, 10)}, before your Pro plan began: not eligible for commercial release` };
}
function eligibility(r, s = settings()) {
  const why = [], f = files(r);
  if (s.requireTier && r.tier !== 'Release-ready' && !r.user.approvedForRelease) why.push(`Verdict is "${r.tier}"`);
  if (r.score != null && r.score < s.minScore) why.push(`Score ${r.score} is below your minimum of ${s.minScore}`);
  const rt = rights(r, s); if (!rt.ok) why.push(rt.why);
  if (!r.user.fields?.songwriters) why.push('Songwriter name not entered (Spotify Release page)');
  if (s.requireLyricsChecked && r.lyrics_source !== 'artist' && !r.user.lyricsChecked) why.push('Transcribed lyrics not yet checked in the Lyric Editor');
  if (!has(f.full) || !has(f.v30) || !has(f.v15)) why.push('Videos missing');
  if (!f.master) why.push('Release master missing');
  return { ok: why.length === 0, why, rights: rt };
}

// ---------- planning ----------
function nextSlot(after, weekday) { const d = new Date(after); d.setHours(0, 0, 0, 0); while (d.getDay() !== weekday) d.setDate(d.getDate() + 1); return d; }
function at(d, hour, offsetDays = 0) { const x = new Date(d); x.setDate(x.getDate() + offsetDays); x.setHours(hour, 0, 0, 0); return x.toISOString(); }

const NOT_A_SINGLE = ['shelved', 'b-side', 'album', 'demo', 'keepsake', 'side-project'];
// first release-weekday on/after `earliest` that falls in the song's chosen month (and by `beforeDay`, if set)
function monthSlot(earliest, month, beforeDay, weekday) {
  for (let y = new Date(earliest).getFullYear(); y < new Date(earliest).getFullYear() + 3; y++) {
    const D = nextSlot(Math.max(earliest, new Date(y, month - 1, 1).getTime()), weekday);
    if (D.getMonth() === month - 1 && (!beforeDay || D.getDate() <= beforeDay)) return D;
  }
  return nextSlot(earliest, weekday);
}

function buildPlan() {
  const s = settings(); const lib = library(); let pl = plan();
  const planned = new Set(pl.filter((i) => i.kind === 'release_day').map((i) => i.songId));   // a song already posted straight away can still get a Spotify release date
  const releases = pl.filter((i) => i.kind === 'release_day' && !(lib.find((r) => r.id === i.songId)?.user?.releaseMonth)).map((i) => new Date(i.due).getTime());
  let last = releases.length ? Math.max(...releases) : 0;
  const added = [];
  const schedule = (r, D) => {
    const mk = (kind, due, extra = {}) => ({ id: `${r.id}:${kind}`, songId: r.id, title: r.title, kind, due, status: 'scheduled', attempts: 0, ...extra });
    const items = [mk('release_day', at(D, 0))];
    if (s.channels.routenote) items.push(mk('routenote', new Date().toISOString(), { status: 'needs_you', note: `Submit to RouteNote by ${at(D, 0, -21).slice(0, 10)} (3 weeks before release)` }));
    if (!s.postAsap && s.channels.ytShorts) { items.push(mk('yt_short_15', at(D, s.postHour, -14))); items.push(mk('yt_short_30', at(D, s.postHour, -7))); }
    if (!s.postAsap && s.channels.tiktok) { items.push(mk('tiktok_15', at(D, s.postHour, -14))); items.push(mk('tiktok_30', at(D, s.postHour, -7))); items.push(mk('tiktok_30b', at(D, s.postHour, 0))); }
    if (!s.postAsap && s.channels.ytFull) items.push(mk('yt_full', at(D, 9)));
    const have = new Set(pl.map((i) => i.id)); pl.push(...items.filter((i) => !have.has(i.id))); added.push(r.title); planned.add(r.id); log(r.id, 'plan', 'scheduled', `Release ${D.toDateString()}`);
  };
  for (const r of lib.sort((a, b) => a.rank - b.rank)) {
    if (planned.has(r.id)) continue;
    if (NOT_A_SINGLE.includes(r.user.releaseRole)) continue;
    const e = eligibility(r, s); if (!e.ok) continue;
    let earliest = Date.now() + s.leadDays * DAY;
    let D;
    if (r.user.releaseMonth) D = monthSlot(earliest, r.user.releaseMonth, r.user.releaseBeforeDay, s.releaseWeekday);   // seasonal: doesn't hold up the others
    else { if (last) earliest = Math.max(earliest, last + s.cadenceWeeks * 7 * DAY); D = nextSlot(earliest, s.releaseWeekday); last = D.getTime(); }
    schedule(r, D);
    // double release: the partner follows a week later, once it passes its own checks
    const partner = r.user.pairWith && lib.find((x) => x.id === r.user.pairWith);
    if (partner && !planned.has(partner.id) && eligibility(partner, s).ok) schedule(partner, new Date(D.getTime() + 7 * DAY));
  }
  pl.sort((a, b) => a.due.localeCompare(b.due)); savePlan(pl);
  return added;
}

// ---------- approve once, post straight away ----------
const POST_KINDS = { yt_full: ['ytFull', 'full'], yt_short_15: ['ytShorts', 'v15'], yt_short_30: ['ytShorts', 'v30'], tiktok_15: ['tiktok', 'v15'], tiktok_30: ['tiktok', 'v30'] };
// What can still be posted for a song: never anything that has already gone up or is already on its way.
function postable(r, s = settings(), pl = plan()) {
  const f = files(r);
  if (!has(f.full) || !has(f.v30) || !has(f.v15)) return null;
  const todo = Object.keys(POST_KINDS).filter((k) => {
    if (!s.channels[POST_KINDS[k][0]] || !(k.startsWith('yt_') ? youtube.isConnected() : tiktok.isConnected())) return false;
    const i = pl.find((x) => x.id === `${r.id}:${k}`);
    if (!i) return true;
    if (i.result) return false;
    return ['failed', 'skipped'].includes(i.status) || (!i.asap && ['scheduled', 'retry', 'waiting'].includes(i.status));
  });
  return todo.length ? todo : null;
}
function postNow(songId) {
  const s = settings(); if (!s.enabled) throw new Error('Switch AUTOPILOT on first');
  const r = library().find((x) => x.id === songId); if (!r) throw new Error('Song not found');
  const pl = plan(); const kinds = postable(r, s, pl);
  if (!kinds) throw new Error('Nothing left to post for this song. Check its videos are made and your accounts are connected.');
  const now = new Date().toISOString();
  const uf = path.join(ROOT, 'data', 'user', songId + '.json'); writeJSON(uf, { ...readJSON(uf, {}), postApproved: now });
  for (const kind of kinds) {
    const item = { id: `${songId}:${kind}`, songId, title: r.title, kind, due: now, status: 'scheduled', attempts: 0, asap: true };
    const i = pl.findIndex((x) => x.id === item.id); if (i >= 0) pl[i] = item; else pl.push(item);
  }
  pl.sort((a, b) => a.due.localeCompare(b.due)); savePlan(pl);
  log(songId, 'post', 'approved by you', `Posting now: ${kinds.join(', ')}`);
  tick().catch(() => { });   // if an upload is already running, this song is picked up straight after it
  return { queued: kinds };
}

// ---------- execution ----------
// YouTube locks API uploads from unaudited Google projects as private for good: Publish does not free them, they must be
// uploaded again on youtube.com. So without the audit MusicPilot hands over the file and text instead of making dead copies.
const MISSING = 'Video file missing: use "Re-make videos" in Video Studio';
let CHECK_MS = 20000;
function byHand(it, file, c, why) { it.status = 'needs_you'; it.manual = { file, title: c.title, description: c.description }; it.note = why; }
function locked(it, r) {
  const f = files(r);
  module.exports.saveSettings({ ytAudited: false });
  byHand(it, it.kind === 'yt_full' ? f.full : it.kind === 'yt_short_15' ? f.v15 : f.v30, copyFor(r, it.kind), 'YouTube locked this upload as private because your Google project has not passed its audit. Automatic YouTube uploads are now paused. Delete the locked copy in Studio and upload this one on youtube.com.');
  notify(`${it.title}: YouTube locked the video`, 'Your Google project needs its audit first. Open AUTOPILOT to see what to do.');
  log(r.id, it.kind, 'locked by YouTube', 'Google project not audited: automatic YouTube uploads paused');
}
const BACKOFF = [5, 30, 120, 360, 720];   // minutes
async function runItem(it, s) {
  const r = library().find((x) => x.id === it.songId); if (!r) throw new Error('Song no longer in library');
  if (it.asap) {   // you approved this one yourself, so only that approval is checked
    if (!r.user.postApproved) { it.status = 'waiting'; it.error = 'Not approved yet'; return; }
  } else { const e = eligibility(r, s); if (!e.ok) { it.status = 'waiting'; it.error = e.why.join('; '); return; } }
  const f = files(r), c = copyFor(r, it.kind);
  if (it.kind.startsWith('yt_')) {
    const file = it.kind === 'yt_full' ? f.full : it.kind === 'yt_short_15' ? f.v15 : f.v30;
    if (!has(file)) { it.status = 'waiting'; it.error = MISSING; return; }
    if (!s.ytAudited) return byHand(it, file, c, 'Ready to upload on youtube.com. MusicPilot can do this part itself once Google has audited your project.');
    if (!youtube.isConnected()) { it.status = 'waiting'; it.error = 'Connect YouTube in Accounts'; return; }
    const publishAt = new Date(it.due).getTime() > Date.now() + 10 * 60000 ? it.due : null;   // only a future time can be scheduled
    const v = await youtube.upload({ file, title: c.title, description: c.description, tags: c.tags, privacy: 'public', publishAt, madeForKids: r.id === 'wiggle' && r.user.madeForKids }, (x) => { it.progress = x; if (Date.now() - (it.shown || 0) > 5000) { it.shown = Date.now(); saveItem(it); } });
    it.result = { videoId: v.id, url: `https://youtu.be/${v.id}`, studio: `https://studio.youtube.com/video/${v.id}/edit` }; it.publishAt = publishAt;
    saveItem(it);   // remember it is up before anything else, so it can never be uploaded twice
    if (it.kind === 'yt_full') {
      if (has(f.thumb)) await youtube.setThumbnail(v.id, f.thumb).catch((er) => log(r.id, it.kind, 'thumbnail skipped', er.message));
      if (has(f.srt)) await youtube.uploadCaptions(v.id, f.srt).catch((er) => log(r.id, it.kind, 'captions skipped', er.message));
    }
    it.status = 'checking'; it.lastPoll = Date.now();   // stays 'checking' until YouTube itself says the video is public
    it.note = publishAt ? `Scheduled on YouTube for ${new Date(publishAt).toLocaleString('en-GB')}` : 'Uploaded to YouTube: checking it is public';
    if (!publishAt) {   // look now, before the next video goes up
      await new Promise((ok) => setTimeout(ok, CHECK_MS));
      const st = await youtube.status(v.id).catch(() => null);
      if (st && st.exists && st.privacy === 'private') locked(it, r);
      else if (st && st.privacy === 'public') it.note = 'Live on YouTube';
    }
  } else if (it.kind.startsWith('tiktok_')) {
    if (!tiktok.isConnected()) { it.status = 'waiting'; it.error = 'Connect TikTok in Accounts'; return; }
    const file = it.kind === 'tiktok_15' ? f.v15 : f.v30;
    if (!has(file)) { it.status = 'waiting'; it.error = MISSING; return; }
    const direct = s.tiktokMode === 'direct' && tiktok.canDirectPost();
    const res = direct ? await tiktok.directPost(file, { caption: c.caption, privacy: 'PUBLIC_TO_EVERYONE', aigc: true }) : await tiktok.inboxUpload(file);
    it.result = res; it.status = 'checking';
    it.note = direct ? (res.privacy_level === 'SELF_ONLY' ? 'Posted as private (TikTok limits unaudited apps)' : 'Posted') : 'Sent to your TikTok inbox: open TikTok to finish and post it';
  }
}

async function pollStatus(it) {
  try {
    if (it.kind.startsWith('tiktok_') && it.result?.publish_id) {
      const st = await tiktok.status(it.result.publish_id);
      it.remote = st.status;
      if (st.status === 'PUBLISH_COMPLETE') it.status = 'done';
      else if (st.status === 'SEND_TO_USER_INBOX') { it.status = 'needs_you'; it.note = 'In your TikTok inbox: open TikTok to post it'; }
      else if (st.status === 'FAILED') { it.status = 'failed'; it.error = st.fail_reason || 'TikTok reported a failure'; }
    }
    if (it.kind.startsWith('yt_') && it.result?.videoId) {
      const st = await youtube.status(it.result.videoId); it.remote = st;
      if (st.upload === 'rejected' || st.upload === 'failed') { it.status = 'failed'; it.error = st.rejection || st.failure; }
      else if (st.privacy === 'public') { it.status = 'done'; it.note = 'Live on YouTube'; delete it.manual; }
      else if (it.status === 'checking' && st.exists && st.privacy === 'private' && !(it.publishAt && new Date(it.publishAt).getTime() + 15 * 60000 > Date.now())) {
        const r = library().find((x) => x.id === it.songId); if (r) locked(it, r);
      }
    }
  } catch (e) { /* status checks retry on the next cycle */ }
}

// Errors where trying again in five minutes is pointless. These don't use up the retries.
function holdFor(e) {
  const t = `${e.reason || ''} ${e.message || ''}`;
  if (/invalid_grant|expired or revoked|refresh.?token.*(invalid|expired)/i.test(t)) return { mins: 15, msg: 'The login has expired: open Accounts and press Reconnect. It then carries on by itself.' };
  if (/quotaExceeded|exceeded your.*quota|uploadLimitExceeded|exceeded the number of videos/i.test(t)) return { mins: 360, msg: "YouTube's daily upload limit is reached. It carries on by itself when the limit resets." };
  if (/spam_risk_too_many/i.test(t)) return { mins: 360, msg: 'TikTok says too many clips are waiting. Post or delete some drafts in the TikTok app; it then carries on by itself.' };
  return null;
}
async function tick() {
  if (busy || !ROOT) return; busy = true;
  try {
    const tried = new Set();
    while (true) {   // the plan is re-read each time, so songs approved or skipped during an upload are respected
      const s = settings(); if (!s.enabled) return;
      const it = plan().find((x) => !tried.has(x.id)); if (!it) break;
      tried.add(it.id); const now = Date.now();
      if (['checking', 'needs_you'].includes(it.status) && it.result) {
        if (it.lastPoll && now - it.lastPoll <= 30 * 60000) continue;
        it.lastPoll = now; await pollStatus(it);
        const cur = plan().find((x) => x.id === it.id); if (cur && ['checking', 'needs_you'].includes(cur.status)) saveItem(it);   // not if you marked it done meanwhile
        continue;
      }
      if (!['scheduled', 'retry', 'waiting'].includes(it.status)) continue;
      // with audited YouTube we upload a day ahead and let YouTube publish on time, even if this PC is off
      const lead = it.kind.startsWith('yt_') && s.ytAudited ? DAY : 0;
      if (new Date(it.due).getTime() - lead > now) continue;
      if (it.nextTry && it.nextTry > now) continue;
      if (it.kind === 'release_day') { it.status = 'done'; log(it.songId, it.kind, 'release day'); saveItem(it); continue; }
      const before = it.error; delete it.error; it.status = 'running'; it.attempts++; saveItem(it);
      try {
        await runItem(it, s);
        if (it.status !== 'waiting' || it.error !== before) log(it.songId, it.kind, it.status === 'waiting' ? 'waiting' : 'completed', it.note || it.error || '');
        if (it.status === 'needs_you' && !it.result) notify(`${it.title}: action needed`, it.note);
        else if (!['waiting', 'needs_you'].includes(it.status)) notify(`${it.title}`, it.note || 'Done');
      } catch (e) {
        const hold = holdFor(e); it.error = hold ? hold.msg : e.message;
        if (hold) {
          it.status = 'waiting'; it.attempts--; it.nextTry = now + hold.mins * 60000;
          if (before !== hold.msg) { notify(`${it.title}: upload paused`, hold.msg); log(it.songId, it.kind, 'paused', hold.msg); }
        } else if (it.attempts >= BACKOFF.length) { it.status = 'failed'; notify(`${it.title}: upload failed`, e.message); log(it.songId, it.kind, 'failed', e.message); }
        else { it.status = 'retry'; it.nextTry = now + BACKOFF[it.attempts - 1] * 60000; log(it.songId, it.kind, 'retry scheduled', e.message); }
      }
      saveItem(it);
    }
  } finally { busy = false; }
}
// MusicPilot was closed in the middle of an upload: check on it if it got there, otherwise send it again.
function recoverInterrupted() {
  const pl = plan(); let n = 0;
  for (const it of pl) if (it.status === 'running') { it.status = it.result ? 'checking' : 'retry'; it.nextTry = 0; it.lastPoll = 0; n++; }
  if (n) savePlan(pl);
}

// ---------- watcher for new songs ----------
async function scanNew(defaultRoots) {
  const s = settings(); const roots = [...new Set([...(defaultRoots || []), ...s.watchFolders])];
  const lib = library(); const known = new Set(lib.map((r) => (r.device_path || '').toLowerCase()));
  const inbox = readJSON(p('new-songs.json'), []); const seen = new Set(inbox.map((x) => x.path.toLowerCase()));
  const found = [];
  const walk = (d, depth) => {
    if (depth > 5) return; let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === 'MusicPilot' || e.name === 'MusicPilot fixed') continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f, depth + 1);
      else if (AUDIO.includes(path.extname(e.name).toLowerCase()) && !known.has(f.toLowerCase()) && !seen.has(f.toLowerCase()) && !skipFile(f)) { try { if (fs.statSync(f).size > 500 * 1024) found.push(f); } catch { } }
    }
  };
  roots.forEach((r) => walk(r, 0));
  for (const f of found.slice(0, 25)) {
    const entry = { path: f, found: new Date().toISOString(), status: 'checking' };
    try {
      const t = await media.tags(f); const su = media.suno(t); const L = await media.loudness(f);
      entry.title = t.title || path.basename(f, path.extname(f)); entry.artistTag = t.artist || '';
      entry.lyrics = t['lyrics-eng'] || t.lyrics || t['unsyncedlyrics'] || ''; entry.suno = su;
      entry.loudness = { lufs: +L.input_i, tp: +L.input_tp, lra: +L.input_lra }; entry.duration = L.duration;
      entry.format = path.extname(f).slice(1).toUpperCase();
      const r = rights({ user: {}, meta: { suno_created: su.created } }, s); entry.rights = r;
      entry.issues = [];
      if (+L.input_tp > -0.1) entry.issues.push('Peaks hit 0 dBTP: will distort after streaming encoding');
      if (+L.input_i < -18) entry.issues.push('Very quiet master');
      if (!entry.lyrics) entry.issues.push('No lyrics embedded in the file');
      entry.status = 'needs_review';
      entry.next = s.autoVideos !== false ? 'MusicPilot is making its lyric video, Shorts, artwork and release pack.' : 'Tap "Make videos" on the AUTOPILOT page.';
      log(entry.title, 'watcher', 'new song found', f);
      if (s.autoVideos === false) notify('New song found', `${entry.title} (${entry.format}) was added to MusicPilot's inbox`);
    } catch (e) { entry.status = 'error'; entry.error = e.message; }
    inbox.push(entry);
  }
  // prefer WAV: if a library song has a WAV twin (same title) anywhere watched, note it for re-mastering
  writeJSON(p('new-songs.json'), inbox); if (found.length) onChange();
  if (s.autoVideos !== false) onNewSongs();
  return inbox;
}

function start(root, opts) {
  ROOT = root; notify = opts.notify || notify; onChange = opts.onChange || onChange; onNewSongs = opts.onNewSongs || onNewSongs; skipFile = opts.skipFile || skipFile;
  recoverInterrupted();
  const watching = () => settings().enabled || settings().autoVideos !== false;
  setTimeout(() => { if (watching()) scanNew(opts.defaultRoots).catch(() => { }); }, 20000);
  clearInterval(timer); timer = setInterval(() => tick().catch(() => { }), 60000); setTimeout(() => tick().catch(() => { }), 5000);
  setInterval(() => { if (watching()) scanNew(opts.defaultRoots).catch(() => { }); }, 5 * 60000);   // look for new songs every 5 minutes
}

// One-off test: send the best song's 15 s clip to TikTok drafts, or upload it to YouTube as a private Short.
async function testUpload(which) {
  const r = library().filter((x) => has(files(x).v15)).sort((a, b) => b.score - a.score)[0];
  if (!r) throw new Error('No 15 s vertical clip found in your library');
  const f = files(r), c = copyFor(r, which === 'youtube' ? 'yt_short_15' : 'tiktok_15');
  if (which === 'tiktok') {
    if (!tiktok.isConnected()) throw new Error('Connect TikTok first');
    const res = await tiktok.inboxUpload(f.v15);
    let st = {};
    for (let i = 0; i < 12; i++) { await new Promise((ok) => setTimeout(ok, 5000)); st = await tiktok.status(res.publish_id).catch(() => st); if (st.status && st.status !== 'PROCESSING_UPLOAD' && st.status !== 'PROCESSING_DOWNLOAD') break; }
    log(r.id, 'test_tiktok', 'test clip sent to TikTok inbox', st.status || '');
    return { song: r.title, status: st.status || 'sent', fail: st.fail_reason || '' };
  }
  if (!youtube.isConnected()) throw new Error('Connect YouTube first');
  const v = await youtube.upload({ file: f.v15, title: '[TEST] ' + c.title, description: c.description, tags: c.tags, privacy: 'private' });
  log(r.id, 'test_youtube', 'private test Short uploaded', v.id);
  return { song: r.title, status: 'private', studio: `https://studio.youtube.com/video/${v.id}/edit` };
}

// ---------- "Fix now": carries out the suggested improvements the app can really do ----------
const fixesFile = () => path.join(ROOT, 'data', 'fixes.json');
const userFile = (id) => path.join(ROOT, 'data', 'user', id + '.json');
function fixesFor(id) {
  const all = readJSON(fixesFile(), { songs: {} }).songs[id] || [];
  const u = readJSON(userFile(id), {}); const applied = u.fixesApplied || {};
  return all.map((f, i) => ({ ...f, index: i, applied: !!applied[i] }));
}
async function applyFixes(id) {
  const lib = library(); const r = lib.find((x) => x.id === id); if (!r) throw new Error('Song not found');
  const list = fixesFor(id); const out = [];
  const setUser = (sid, patch) => { const u = readJSON(userFile(sid), {}); writeJSON(userFile(sid), { ...u, ...patch }); };
  for (const f of list) {
    if (f.kind !== 'auto' || f.applied) { out.push({ index: f.index, kind: f.kind, ok: true, skipped: true }); continue; }
    try {
      const P = f.params || {};
      if (f.action === 'pair') setUser(id, { pairWith: P.partner });
      else if (f.action === 'release_month') setUser(id, { releaseMonth: P.month, releaseBeforeDay: P.beforeDay || null });
      else if (f.action === 'tags') setUser(id, { extraTags: P.tags });
      else if (f.action === 'tags_month') setUser(id, { extraTags: P.tags, releaseMonth: P.month, releaseBeforeDay: P.beforeDay || null });
      else if (f.action === 'role') setUser(id, { releaseRole: P.role });
      else if (f.action === 'role_others') for (const o of P.ids) setUser(o, { releaseRole: P.role });
      else if (f.action === 'master') {
        if (!r.device_path || !fs.existsSync(r.device_path)) throw new Error('Original audio file not found');
        const dir = path.join(r.dir || path.join(ROOT, 'Songs', r.title), 'release');
        const outF = path.join(dir, `${r.title} - release master.flac`);
        if (fs.existsSync(outF)) fs.renameSync(outF, outF.replace(/\.flac$/, ' (previous).flac'));   // never overwrite: keep the old one
        const pre = [P.pre, P.trimEnd ? `atrim=end=${(r.duration - P.trimEnd).toFixed(2)},afade=t=out:st=${(r.duration - P.trimEnd - 0.4).toFixed(2)}:d=0.4` : ''].filter(Boolean).join(',');
        const rep = await media.master(r.device_path, outF, pre);
        fs.writeFileSync(path.join(dir, 'master_report.json'), JSON.stringify({ ...rep, processing: f.how }, null, 1));
        f.result = `${rep.after.lufs.toFixed(1)} LUFS, ${rep.after.tp.toFixed(1)} dBTP`;
      } else throw new Error('Unknown fix ' + f.action);
      const u = readJSON(userFile(id), {}); writeJSON(userFile(id), { ...u, fixesApplied: { ...(u.fixesApplied || {}), [f.index]: new Date().toISOString() } });
      log(id, 'fix', f.action, f.how);
      out.push({ index: f.index, kind: 'auto', ok: true, result: f.result || '' });
    } catch (e) { out.push({ index: f.index, kind: 'auto', ok: false, error: e.message }); log(id, 'fix', 'failed: ' + f.action, e.message); }
  }
  onChange();
  return { results: out, fixes: fixesFor(id) };
}

module.exports = {
  log, settings,
  fixesFor, applyFixes,
  testUpload,
  start, tick, buildPlan, postNow, scanNew, history, eligibility: (id) => { const r = library().find((x) => x.id === id); return r ? eligibility(r) : null; },
  overview() {
    const s = settings(); const lib = library(); const pl = plan();
    return { settings: s, plan: pl, history: history(), newSongs: readJSON(p('new-songs.json'), []), songs: lib.map((r) => ({ id: r.id, title: r.title, rank: r.rank, score: r.score, tier: r.tier, suno_created: r.meta.suno_created || null, eligibility: eligibility(r, s), toPost: postable(r, s, pl) })) };
  },
  saveSettings(patch) { const s = { ...settings(), ...patch }; writeJSON(p('settings.json'), s); log('-', 'settings', 'changed', Object.keys(patch).join(', ')); return s; },
  updateItem(id, patch) { const pl = plan(); const it = pl.find((x) => x.id === id); if (!it) return; Object.assign(it, patch); log(it.songId, it.kind, 'updated', JSON.stringify(patch)); savePlan(pl); },
  removeSong(songId) { savePlan(plan().filter((x) => x.songId !== songId || ['done'].includes(x.status))); log(songId, 'plan', 'removed'); },
  _test: { copyFor, rights, eligibility, files, library, nextSlot, recoverInterrupted, plan, checkDelay: (ms) => { CHECK_MS = ms; }, settings, setRoot: (r) => ROOT = r },
};
