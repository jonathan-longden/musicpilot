// MusicPilot for Android: your catalogue (ranked songs, scores, A&R notes, player with live lyrics, clips, new lyrics,
// release checklist, to-do). It comes from a private catalogue file you load once; it is kept inside the app on this phone
// and never uploaded anywhere. (Same screens as the MusicPilot page on claude.ai.)
import * as Store from './catalogue-store.js';
let MEDIA = (n) => '';
const M = (n) => MEDIA(n);
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=s=>{s=Math.max(0,s||0);return Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0')};
const tierCls=t=>({'Release-ready':'t-r','Release after fixes':'t-f','Not ready':'t-n','Personal keepsake':'t-k'}[t]||'t-w');
const au=$('#au');let D=null,filter='all',cur=null;
const store={get(k){try{return JSON.parse(localStorage.getItem(k))||{}}catch(e){return{}}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};
function toast(m){const t=$('#toast');t.textContent=m;t.classList.add('on');clearTimeout(t.h);t.h=setTimeout(()=>t.classList.remove('on'),1800)}

function home(){
  if(!D){$('#sub').textContent='No catalogue on this phone yet';$('#home').innerHTML=loadCard(false);bindLoad();return}
  const S=D.songs,top=S[0],ready=S.filter(s=>s.tier==='Release-ready').length;
  $('#sub').textContent=`${S.length} tracks checked · ${ready} ready to release · nothing published yet`;
  const F={all:()=>true,ready:s=>s.tier==='Release-ready',fix:s=>s.tier==='Release after fixes',not:s=>['Not ready','Needs work','Personal keepsake'].includes(s.tier),video:s=>s.clips.length,lyr:s=>!!s.rewrite};
  const list=S.filter(F[filter]);
  $('#home').innerHTML=`
  <a class="hero" href="#song-${esc(top.id)}"><img src="${M(top.id+'.jpg')}" alt=""><div><small>Top pick · lead single</small><h2>${esc(top.title)}</h2><span class="tier t-r">${top.score}/100 · ${esc(top.tier)}</span></div></a>
  <div class="chips" role="group" aria-label="Filter">${[['all','All'],['ready','Ready'],['fix','Needs fixes'],['not','Not ready'],['lyr','New lyrics'],['video','With videos']].map(([k,l])=>`<button class="chip" data-f="${k}" aria-pressed="${filter===k}">${l}</button>`).join('')}</div>
  ${list.map(s=>`<a class="row" href="#song-${esc(s.id)}"><span class="n">${s.rank}</span><img src="${M(s.id+'.jpg')}" alt="" loading="lazy"><span><b>${esc(s.title)}</b><span class="tier ${tierCls(s.tier)}">${esc(s.tier)}</span>${s.rewrite?'<span class="badge">New lyrics</span>':''}${s.generated?'<span class="badge">Made with MusicPilot</span>':''}</span><span class="sc">${s.score??'new'}</span></a>`).join('')}
  <p class="note">Scores: 45 points measured from the audio + 55 points songwriting and market review. Full videos and release files are in Music › MusicPilot on your PC. To update this list, load a new catalogue file in To do.</p>`;
  document.querySelectorAll('[data-f]').forEach(b=>b.onclick=()=>{filter=b.dataset.f;home()});
}

function todo(){
  if(!D){$('#headline').textContent='What still needs you';$('#sub').textContent='';$('#home').innerHTML=loadCard(false);bindLoad();return}
  const done=store.get('mp-todo');
  $('#headline').textContent='What still needs you';$('#sub').textContent='Ticks are saved on this phone only.';
  $('#home').innerHTML=`<div class="todo">
  <h3>Your decisions</h3>${D.actions.map((a,i)=>`<label class="chk ${done[i]?'done':''}"><input type="checkbox" data-t="${i}" ${done[i]?'checked':''}><span>${esc(a.text)}</span></label>`).join('')}
  <h3>Accounts needed</h3>${D.needs.map(n=>`<div class="chk"><span><b>${esc(n.item)}</b><br><span style="color:var(--mute)">${esc(n.why)}</span></span></div>`).join('')}
  <h3>Progress</h3>${D.pipeline.map(p=>`<div class="pipe"><span>${esc(p.stage)}</span><em class="${p.status==='done'?'t-r':p.status==='partial'?'t-f':'t-n'}">${p.status==='done'?'Done':p.status==='partial'?'Partly':'Needs you'}</em></div>`).join('')}
  <p class="note">Free route to Spotify: RouteNote Free (you keep 85%). <a href="https://routenote.com" style="color:inherit">routenote.com</a></p>
  ${loadCard(true)}</div>`;
  bindLoad();
  document.querySelectorAll('[data-t]').forEach(c=>c.onchange=()=>{const d=store.get('mp-todo');d[c.dataset.t]=c.checked;store.set('mp-todo',d);c.parentElement.classList.toggle('done',c.checked)});
}

function sect(txt,lab){const m=txt.match(new RegExp(lab+':\\n([\\s\\S]*?)(\\n\\n[A-Z][A-Z /+]+:|$)'));return m?m[1].trim():''}

function song(id){
  const s=D.songs.find(x=>x.id===id);if(!s)return;cur=s;
  const sh=$('#sheet');sh.style.setProperty('--acc',s.accent);
  const tn={loudness:'Loudness',peaks:'True peak',clipping:'Clipping',dynamics:'Dynamics',tonal_balance:'Mix balance',stereo:'Stereo / phone-safe',fidelity:'Audio fidelity',ending:'Finished ending',vocal_clarity:'Vocal clarity'};
  const an={lyrics:['Lyrics',12],structure:['Structure',8],hook:['Hook',10],vocal_performance:['Vocal',7],emotion:['Emotion',8],commercial:['Commercial',10]};
  const chk=store.get('mp-rel-'+s.id);const yt=s.social.youtube||'',sh30=s.social.s30||'';
  sh.innerHTML=`<div class="bar"><button class="back" id="back" aria-label="Back">←</button><b>#${s.rank} of ${D.songs.length}</b></div>
  <div class="s-in">
  <img class="cover" src="${M(s.id+'.jpg')}" alt="Cover art for ${esc(s.title)}">
  <div class="titlebox"><div><span class="tier ${tierCls(s.tier)}">${esc(s.tier)}</span><h2>${esc(s.title)}</h2>${s.generated?`<span class="badge" style="margin:0">Made with MusicPilot (${esc(s.generated.engine||'ACE-Step')}${s.generated.take?', take '+s.generated.take:''})</span>`:''}</div><div class="big">${s.score??'new'}<small>${s.score==null?'':'/100'}</small></div></div>
  <p class="verdict">${esc(s.verdict)}</p>
  <div class="player"><div class="pctl"><button class="pbtn" id="pb" aria-label="Play">▶</button><div class="seek" id="sk"><i><b id="sf"></b></i></div><span class="tm" id="tt">0:00 / ${fmt(s.duration)}</span></div>
    <div class="lyr"><div class="cur" id="lc">${s.lines.length?'Press play: lyrics follow the vocal':''}</div><div class="nx" id="ln"></div>
    <div class="src">${s.lyricsSource==='artist'?'Your own lyrics, timed to the vocal':'Lyrics transcribed from the audio: check before posting'}</div></div>
    <div class="hook"><button data-j="${s.hooks['30s'].start}">▶ Best 30 s · ${fmt(s.hooks['30s'].start)}</button><button data-j="${s.hooks['15s'].start}">▶ Best 15 s · ${fmt(s.hooks['15s'].start)}</button></div></div>
  ${s.clips.length?`<div class="sec"><h3>TikTok & Shorts clips</h3><div class="clips">${s.clips.map(L=>`<div><video src="${M(s.id+'_'+L+'.mp4')}#t=1" controls playsinline preload="metadata"></video><span>${L} clip</span></div>`).join('')}</div><p class="note">The full YouTube video is in this song's folder on your PC.</p></div>`:''}
  <div class="sec"><h3>The A&R view</h3><p>${esc(s.summary)}</p>
    <h3 style="font-size:16px;margin-top:16px">Strengths</h3><ul class="l">${s.strengths.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>
    <h3 style="font-size:16px;margin-top:16px">Weaknesses</h3><ul class="l">${s.weaknesses.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>
    <h3 style="font-size:16px;margin-top:16px">How to improve it</h3><ul class="l">${s.improvements.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></div>
  ${s.rewrite?`<div class="sec rw"><h3>New lyrics for a Suno re-take</h3>
    <p style="margin:0 0 8px">Written to lift the songwriting score. Your recording keeps its real lyrics: these are for a <b>new take in Suno</b>, which then needs re-scoring.${s.rewrite.title!==s.title?` Suggested new title: <b>${esc(s.rewrite.title)}</b>.`:''}</p>
    <ul class="l">${s.rewrite.why.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>
    <div class="copy"><button data-rw="style">Copy</button><label>Suno style box</label>${esc(s.rewrite.style)}</div>
    <div class="copy"><button data-rw="lyrics">Copy for Suno</button><label>Lyrics (Suno custom mode)</label><div class="lyr-txt">${esc(s.rewrite.lyrics)}</div></div>
    <p class="note" style="margin:8px 0 0">Change any line that doesn't sound like you before using it. Suno and your distributor need the AI-assisted lyrics disclosed.</p></div>`:''}
  <div class="sec"><h3>Scores</h3><p class="note" style="margin:0 0 6px">Sound ${s.tech}/45 (measured) · Songwriting & market ${s.art}/55</p>
    ${Object.entries(s.artistic).map(([k,v])=>`<div class="meter"><div><span>${an[k][0]}</span><span>${v}/${an[k][1]}</span></div><i><b style="width:${v/an[k][1]*100}%"></b></i></div>`).join('')}
    ${Object.entries(s.technical).map(([k,v])=>`<div class="meter"><div><span>${tn[k]||k}</span><span>${v}/5</span></div><i><b style="width:${v/5*100}%"></b></i><small>${esc(s.why[k])}</small></div>`).join('')}</div>
  <div class="sec"><h3>Details</h3><dl class="facts"><dt>Genre</dt><dd>${esc(s.genre)}</dd><dt>Mood</dt><dd>${esc(s.mood)}</dd><dt>Audience</dt><dd>${esc(s.audience)}</dd><dt>Tempo · key</dt><dd>${s.tempo} bpm · ${esc(s.key)}</dd><dt>Loudness</dt><dd>${s.lufs} LUFS</dd></dl></div>
  ${s.release?`<div class="sec"><h3>Release checklist</h3><p class="note" style="margin:0">Suggested release: ${esc(new Date(s.release.date+'T12:00').toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric'}))} · master ${s.release.master.after.lufs.toFixed(1)} LUFS. Not uploaded anywhere.</p>
    ${s.release.blockers.map((b,i)=>`<label class="chk ${chk[i]?'done':''}"><input type="checkbox" data-c="${i}" ${chk[i]?'checked':''}><span>${esc(b)}</span></label>`).join('')}</div>`:''}
  ${yt?`<div class="sec"><h3>Ready to post</h3>
    ${[['YouTube title',sect(yt,'TITLE')],['TikTok / Shorts captions',sect(sh30,'CAPTION OPTIONS').split('\n').map(x=>x.trim()).join('\n')],['Hashtags',sect(sh30,'HASHTAGS')],['YouTube description',sect(yt,'DESCRIPTION')]].map(([l,t],i)=>`<div class="copy"><button data-cp="${i}">Copy</button><label>${l}</label>${esc(t)}</div>`).join('')}</div>`:''}
  </div>`;
  const copies=yt?[sect(yt,'TITLE'),sect(sh30,'CAPTION OPTIONS').split('\n').map(x=>x.trim()).join('\n'),sect(sh30,'HASHTAGS'),sect(yt,'DESCRIPTION')]:[];
  sh.querySelectorAll('[data-cp]').forEach(b=>b.onclick=()=>{navigator.clipboard.writeText(copies[b.dataset.cp]).then(()=>toast('Copied'),()=>toast('Copy blocked: press and hold the text instead'))});
  sh.querySelectorAll('[data-rw]').forEach(b=>b.onclick=()=>{navigator.clipboard.writeText(s.rewrite[b.dataset.rw]).then(()=>toast('Copied: paste it into Suno'),()=>toast('Copy blocked: press and hold the text instead'))});
  sh.querySelectorAll('[data-c]').forEach(c=>c.onchange=()=>{const d=store.get('mp-rel-'+s.id);d[c.dataset.c]=c.checked;store.set('mp-rel-'+s.id,d);c.parentElement.classList.toggle('done',c.checked)});
  $('#back').onclick=()=>{history.length>1?history.back():(location.hash='songs')};
  if(au.dataset.id!==s.id){au.pause();au.src=M(s.id+'.mp3');au.dataset.id=s.id}
  $('#pb').onclick=()=>{au.paused?au.play().catch(()=>toast('Tap play again')):au.pause()};
  sh.querySelectorAll('[data-j]').forEach(b=>b.onclick=()=>{au.currentTime=+b.dataset.j;au.play().catch(()=>{})});
  const sk=$('#sk');const seek=e=>{const r=sk.getBoundingClientRect();au.currentTime=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width))*s.duration};
  sk.onpointerdown=e=>{seek(e);sk.setPointerCapture(e.pointerId);sk.onpointermove=seek};sk.onpointerup=()=>sk.onpointermove=null;
  sync();sh.classList.add('on');sh.scrollTop=0;
}
function sync(){
  if(!cur||!$('#pb'))return;const t=au.currentTime,s=cur;
  $('#pb').textContent=au.paused?'▶':'❚❚';$('#sf').style.width=(t/s.duration*100)+'%';$('#tt').textContent=fmt(t)+' / '+fmt(s.duration);
  const i=s.lines.findIndex(l=>t>=l.s&&t<l.e);
  if(i>=0){$('#lc').textContent=s.lines[i].t;$('#ln').textContent=s.lines[i+1]?s.lines[i+1].t:''}
  else if(!au.paused){const nx=s.lines.find(l=>l.s>t);$('#lc').textContent='♪';$('#ln').textContent=nx?nx.t:''}
}
au.ontimeupdate=sync;au.onplay=sync;au.onpause=sync;

function route(){
  const h=location.hash.slice(1)||'songs';
  const tab=h==='fix'?'fix':h==='todo'?'todo':'songs';
  for(const[k,id]of[['songs','tabSongs'],['fix','tabFix'],['todo','tabTodo']]){const a=$('#'+id);if(k===tab)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')}
  $('#fixView').hidden=tab!=='fix';$('#home').hidden=tab==='fix';
  if(tab==='fix'){$('#sheet').classList.remove('on');$('#headline').textContent='Fix your songs';$('#sub').textContent='Loudness, peaks, clipping, silence, abrupt endings, DC offset, stereo, format, tags and cover size, fixed on this phone in one tap.';return}
  if(tab==='todo'){$('#sheet').classList.remove('on');todo();return}
  $('#headline').textContent='Your songs, ranked';
  if(h.startsWith('song-')&&D){song(h.slice(5));if(!$('#home').querySelector('.row'))home();return}
  $('#sheet').classList.remove('on');home();
}

// ---------- catalogue file: load / replace ----------
function loadCard(replace){
  const when=D&&D.updated?` (this one is from ${esc(new Date(D.updated).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}))})`:'';
  return `<div class="load"><h2>${replace?'Update your catalogue':'Load your catalogue'}</h2>
  <p>${replace?'Got a newer catalogue file? Load it here and it replaces the one on this phone'+when+'.':'Your ranked songs, scores, lyrics, clips and new lyrics come from your private <b>MusicPilot catalogue</b> file (it ends in <b>.mpcat</b>). It stays on this phone and is never uploaded anywhere.'}</p>
  ${replace?'':'<ol><li>Download the catalogue file Claude sent you (it lands in Downloads).</li><li>Tap the button below and pick it.</li></ol>'}
  <label class="btn ${replace?'':'pri'}" style="width:100%">📂 ${replace?'Load a newer catalogue file':'Load catalogue file'}<input type="file" id="catPick" accept=".mpcat,.zip,application/zip,application/octet-stream,*/*" hidden></label>
  <div id="catProg" hidden><div class="pbar"><i id="catBar"></i></div><p id="catStat" style="margin:8px 0 0"></p></div></div>`;
}
function bindLoad(){
  const inp=$('#catPick');if(!inp)return;
  inp.onchange=async e=>{
    const f=e.target.files[0];e.target.value='';if(!f)return;
    $('#catProg').hidden=false;
    const step=(p,msg)=>{$('#catBar').style.width=Math.round(p*100)+'%';$('#catStat').textContent=msg};
    try{
      const d=await Store.importFile(f,step);
      D=d;MEDIA=await Store.mediaResolver();toast('Catalogue loaded: '+d.songs.length+' songs');
      location.hash='songs';route();
    }catch(err){step(0,'');$('#catStat').textContent='Could not load it: '+err.message;$('#catStat').style.color='var(--bad)'}
  };
}
(async()=>{
  try{D=await Store.load();if(D)MEDIA=await Store.mediaResolver()}catch(e){D=null}
  route();addEventListener('hashchange',route);
})();
