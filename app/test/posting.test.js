// "Approve & post now" tests, with pretend YouTube and TikTok accounts: nothing real is ever contacted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const sent = []; let hooks = {}; let yt = {}, tt = {};
const fakeYT = {
  isConnected: () => yt.connected !== false,
  upload: async (o) => { if (hooks.upload) await hooks.upload(o); if (yt.fail) throw yt.fail; sent.push({ to: 'yt', ...o }); return { id: 'vid' + sent.length }; },
  setThumbnail: async () => { }, uploadCaptions: async () => { },
  status: async () => ({ exists: true, privacy: yt.privacy || 'public', upload: 'processed' }),
};
const fakeTT = {
  isConnected: () => tt.connected !== false, canDirectPost: () => false,
  inboxUpload: async (file) => { if (tt.fail) throw tt.fail; sent.push({ to: 'tt', file }); return { publish_id: 'p' + sent.length }; },
  status: async () => ({ status: 'SEND_TO_USER_INBOX' }),
};
const load = Module._load;
Module._load = function (n, parent, ...a) {
  if (parent && /autopilot\.js$/.test(parent.filename || '')) { if (n === './youtube') return fakeYT; if (n === './tiktok') return fakeTT; }
  return load.call(this, n, parent, ...a);
};
const ap = require('../services/autopilot'); const T = ap._test; T.checkDelay(0);

let ROOT;
const J = (f, o) => { const x = path.join(ROOT, f); fs.mkdirSync(path.dirname(x), { recursive: true }); fs.writeFileSync(x, typeof o === 'string' ? o : JSON.stringify(o)); };
const idle = async () => { for (let i = 0; i < 200; i++) { await new Promise((r) => setTimeout(r, 10)); if (!T.plan().some((x) => x.status === 'running' || (x.asap && x.status === 'scheduled'))) break; } await new Promise((r) => setTimeout(r, 20)); };
const item = (id) => T.plan().find((x) => x.id === id);
function setup(ids = ['a'], settings = {}) {
  ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-post-')); T.setRoot(ROOT); sent.length = 0; hooks = {}; yt = {}; tt = {};
  J('data/report.json', ids.map((id, i) => ({ id, title: 'Song ' + id, rank: i + 1, score: null, tier: 'New — awaiting review', lyrics_source: 'transcribed', folder_name: id })));
  J('data/autopilot/settings.json', { enabled: true, ytAudited: true, ...settings });
  for (const id of ids) {
    for (const f of ['full_youtube_16x9.mp4', 'vertical_30s_tiktok_shorts.mp4', 'vertical_15s_tiktok_shorts.mp4']) J(`Songs/${id}/${f}`, 'x');
    J(`Songs/${id}/social/youtube.txt`, `TITLE:\nwilbous – Song ${id}\n\nDESCRIPTION:\nHello\n#tag\n(Lyrics transcribed automatically: check them in the Lyric Sync Editor before posting.)\n\nTAGS:\none, two\n\nSETTINGS: x`);
  }
}

test('nothing is posted until the song is approved', async () => {
  setup(); await ap.tick(); assert.equal(sent.length, 0); assert.equal(ap.overview().songs[0].toPost.length, 5);
});
test('approving uploads everything straight away, once', async () => {
  setup(); ap.postNow('a'); await idle();
  assert.equal(sent.filter((x) => x.to === 'yt').length, 3); assert.equal(sent.filter((x) => x.to === 'tt').length, 2);
  for (const u of sent.filter((x) => x.to === 'yt')) { assert.equal(u.privacy, 'public'); assert.equal(u.publishAt, null); }
  assert.ok(!sent.find((x) => /16x9/.test(x.file)).description.includes('transcribed automatically'), 'no private note in the public description');
  assert.equal(ap.overview().songs[0].toPost, null); assert.throws(() => ap.postNow('a'), /Nothing left/);
  await ap.tick(); assert.equal(sent.length, 5);
});
test('a song waiting on the calendar is brought forward, not doubled', async () => {
  setup(); const due = new Date(Date.now() + 9 * 864e5).toISOString();
  J('data/autopilot/plan.json', ['yt_full', 'tiktok_15'].map((kind) => ({ id: 'a:' + kind, songId: 'a', title: 'Song a', kind, due, status: 'scheduled', attempts: 0 })));
  await ap.tick(); assert.equal(sent.length, 0);
  ap.postNow('a'); await idle(); assert.equal(sent.length, 5); assert.equal(T.plan().length, 5);
});
test('approving a second song while the first is uploading is not lost', async () => {
  setup(['a', 'b']); let once = false;
  hooks.upload = async () => { if (!once) { once = true; ap.postNow('b'); } };
  ap.postNow('a'); await idle(); assert.equal(sent.length, 10);
});
test('a YouTube lock stops further uploads and hands them over', async () => {
  setup(); yt.privacy = 'private'; ap.postNow('a'); await idle();
  assert.equal(sent.filter((x) => x.to === 'yt').length, 1, 'only one locked copy, not three'); assert.equal(ap.settings().ytAudited, false);
  const y = T.plan().filter((x) => x.kind.startsWith('yt_')); assert.ok(y.every((x) => x.status === 'needs_you' && fs.existsSync(x.manual.file) && x.manual.title));
  assert.equal(sent.filter((x) => x.to === 'tt').length, 2);
});
test('without the audit nothing is uploaded to YouTube', async () => {
  setup(['a'], { ytAudited: false }); ap.postNow('a'); await idle();
  assert.equal(sent.filter((x) => x.to === 'yt').length, 0); assert.ok(item('a:yt_full').manual);
});
test('an expired login pauses without using up the retries, then carries on', async () => {
  setup(['a'], { channels: { tiktok: false } }); yt.fail = new Error('Token has been expired or revoked.'); ap.postNow('a'); await idle();
  const i = item('a:yt_full'); assert.equal(i.status, 'waiting'); assert.match(i.error, /Reconnect/); assert.equal(i.attempts, 0);
  yt.fail = null; for (const x of T.plan()) ap.updateItem(x.id, { nextTry: 0 }); await ap.tick(); assert.equal(sent.length, 3);
});
test('too many TikTok drafts pauses; other errors still retry', async () => {
  setup(['a'], { channels: { ytFull: false, ytShorts: false } }); tt.fail = Object.assign(new Error('x'), { reason: 'spam_risk_too_many_pending_share' });
  ap.postNow('a'); await idle(); assert.equal(item('a:tiktok_15').status, 'waiting');
  setup(); yt.fail = new Error('HTTP 503'); ap.postNow('a'); await idle(); assert.equal(item('a:yt_full').status, 'retry');
});
test('closing the app mid-upload never leaves a video stuck or sent twice', () => {
  setup(); J('data/autopilot/plan.json', [{ id: 'a:yt_full', songId: 'a', kind: 'yt_full', due: '2026-01-01', status: 'running', result: { videoId: 'v' } }, { id: 'a:yt_short_15', songId: 'a', kind: 'yt_short_15', due: '2026-01-01', status: 'running' }]);
  T.recoverInterrupted(); assert.equal(item('a:yt_full').status, 'checking'); assert.equal(item('a:yt_short_15').status, 'retry');
});
test('Spotify plan: videos stay off the calendar, or on it if you prefer', () => {
  for (const [asap, n] of [[true, 0], [false, 6]]) {
    setup(['a'], { postAsap: asap, requireTier: false, requireLyricsChecked: false });
    J('data/user/a.json', { rightsConfirmed: true, fields: { songwriters: 'X' } }); J('Songs/a/release/Song a - release master.flac', 'x');
    assert.deepEqual(ap.buildPlan(), ['Song a']); assert.equal(T.plan().filter((x) => /^(yt_|tiktok_)/.test(x.kind)).length, n); assert.ok(item('a:release_day'));
  }
});
test('scheduled YouTube uploads are only called live once they are public', async () => {
  setup(['a'], { postAsap: false, requireTier: false, requireLyricsChecked: false }); yt.privacy = 'private';
  J('data/user/a.json', { rightsConfirmed: true, fields: { songwriters: 'X' } }); J('Songs/a/release/Song a - release master.flac', 'x');
  const due = new Date(Date.now() + 36e5).toISOString(); J('data/autopilot/plan.json', [{ id: 'a:yt_full', songId: 'a', title: 'Song a', kind: 'yt_full', due, status: 'scheduled', attempts: 0 }]);
  await ap.tick(); assert.equal(sent[0].publishAt, due); assert.equal(item('a:yt_full').status, 'checking'); assert.equal(ap.settings().ytAudited, true);
  ap.updateItem('a:yt_full', { lastPoll: 0 }); await ap.tick(); assert.equal(item('a:yt_full').status, 'checking', 'private before its time is normal');
  ap.updateItem('a:yt_full', { lastPoll: 0, publishAt: '2026-01-01T00:00:00Z' }); await ap.tick(); assert.equal(item('a:yt_full').status, 'needs_you');
});
