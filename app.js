{
/* ================= setup ================= */
const MOODS = {
  calm: [[11, 61, 74], [31, 111, 139], [143, 211, 224]],
  joyful: [[255, 122, 61], [255, 201, 60], [255, 79, 129]],
  majestic: [[59, 10, 30], [158, 42, 43], [232, 176, 74]],
  reflective: [[18, 24, 38], [58, 74, 107], [184, 196, 224]],
  hopeful: [[43, 27, 61], [232, 106, 92], [255, 210, 154]],
  intimate: [[26, 15, 20], [107, 45, 74], [242, 167, 184]],
  flowing: [[8, 30, 48], [30, 120, 160], [160, 230, 255]]
};
const MOOD_NAMES = Object.keys(MOODS);
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rgb = c => `rgb(${c.map(Math.round).join(',')})`;
const uuid = () => crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });

const cfg = window.SING_CONFIG || {};
const sb = cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;

let songs = [], canEdit = false, userEmail = '', editing = null, draft = null, lang = 'en';

/* ================= data ================= */
const LS = 'singalong-songs';
const localLoad = () => { try { return JSON.parse(localStorage.getItem(LS) || '[]'); } catch { return []; } };
const localSave = () => { try { localStorage.setItem(LS, JSON.stringify(songs)); } catch {} };
const pick = s => ({ id: s.id, title: s.title, title_ar: s.title_ar || '', origin: s.origin || '', artist: s.artist || '', lang: s.lang, sections: s.sections, chords: s.chords || '' });
const hasAr = s => s.lang === 'ar' || (s.sections || []).some(x => x.lines.some(l => /[\u0600-\u06FF]/.test(l.sub || '')));
const hasEn = s => s.lang === 'en' || (s.sections || []).some(x => x.lines.some(l => l.tr));
const originOf = s => ['en', 'ar', 'both'].includes(s.origin) ? s.origin : (hasEn(s) && hasAr(s) ? 'both' : s.lang);
const ORIGIN = { en: 'Original English', ar: 'Original Arabic · عربي', both: 'English & Arabic · عربي' };
const tags = s => `<span class="tag tag-${originOf(s)}">${ORIGIN[originOf(s)]}</span>`;

/* ---- search: titles, artist and every lyric line, Arabic-friendly ---- */
const AR_MARKS = /[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/;   // vowel marks and tatweel
const foldChar = c => ({ 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ة': 'ه', 'ى': 'ي', 'ؤ': 'و', 'ئ': 'ي', '’': "'", '‘': "'" }[c] || c).toLowerCase();
function fold(str) {           // returns folded text plus a map from folded index to original index
  let out = '', map = [];
  for (let i = 0; i < str.length; i++) { if (AR_MARKS.test(str[i])) continue; out += foldChar(str[i]); map.push(i); }
  return { out, map };
}
const foldStr = str => fold(String(str || '')).out;
function highlight(text, q) {  // wrap the match in <mark>, cut long lines around it
  const { out, map } = fold(text), at = out.indexOf(q);
  if (at < 0) return esc(text);
  const a = map[at]; let b = map[at + q.length - 1] + 1;
  while (b < text.length && AR_MARKS.test(text[b])) b++;   // keep trailing vowel marks inside the highlight
  let from = Math.max(0, a - 40), to = Math.min(text.length, b + 40);
  return (from ? '…' : '') + esc(text.slice(from, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>' + esc(text.slice(b, to)) + (to < text.length ? '…' : '');
}
function findIn(s, q) {        // first lyric line that matches, as {html, label}
  for (const sec of s.sections || []) for (const l of sec.lines) for (const k of ['main', 'sub', 'tr'])
    if (l[k] && foldStr(l[k]).includes(q)) return { html: highlight(l[k], q), label: sec.label, sec };
  if (s.chords && foldStr(s.chords).includes(q)) { const line = s.chords.split('\n').find(x => foldStr(x).includes(q)); return { html: highlight(line, q), label: 'Chords' }; }
  return null;
}
let filter = 'all';
const fullTitle = s => s.title + (s.title_ar ? ' · ' + s.title_ar : '');

async function loadSongs() {
  if (!sb) { songs = localLoad(); render(); return; }
  $('#syncNote').textContent = 'Loading library…';
  const { data, error } = await sb.from('songs').select('*').order('title');
  if (error) { $('#syncNote').textContent = 'The library could not load. Check your connection and the Supabase settings.'; return; }
  $('#syncNote').textContent = '';
  songs = data; render();
}
async function saveSong(s) {
  if (!sb) { songs = songs.filter(x => x.id !== s.id).concat(pick(s)); localSave(); render(); return; }
  const { data, error } = await sb.from('songs').upsert(pick(s)).select('id');
  if (error || !data?.length) throw new Error(error?.message || 'Not allowed');
  await loadSongs();
}
async function removeSong(id) {
  if (!sb) { songs = songs.filter(x => x.id !== id); localSave(); render(); return; }
  const { data, error } = await sb.from('songs').delete().eq('id', id).select('id');
  if (error || !data?.length) throw new Error(error?.message || 'Not allowed');
  await loadSongs();
}

/* ================= auth ================= */
async function refreshAuth() {
  if (!sb) { canEdit = true; userEmail = ''; return applyAuth(); }
  const { data: { session } } = await sb.auth.getSession();
  userEmail = session?.user?.email || '';
  canEdit = false;
  if (session) {
    const { data } = await sb.from('editors').select('user_id').eq('user_id', session.user.id).maybeSingle();
    canEdit = !!data;
  }
  applyAuth();
}
function applyAuth() {
  const logged = !!userEmail;
  $('#loginBtn').hidden = !sb || logged;
  $('#logoutBtn').hidden = !logged;
  $('#addBtn').hidden = !canEdit;
  $('#importBtn').hidden = !canEdit;
  $('#who').textContent = logged ? (canEdit ? `Editor: ${userEmail}` : `${userEmail} is not an editor yet`) : '';
  render();
}
$('#loginBtn').onclick = () => { $('#loginStatus').textContent = ''; $('#loginSheet').classList.add('on'); $('#lEmail').focus(); };
$('#loginCancel').onclick = () => $('#loginSheet').classList.remove('on');
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  $('#loginStatus').textContent = 'Logging in…';
  const { error } = await sb.auth.signInWithPassword({ email: $('#lEmail').value.trim(), password: $('#lPass').value });
  if (error) { $('#loginStatus').innerHTML = '<span class="err">Wrong email or password.</span>'; return; }
  $('#lPass').value = '';
  $('#loginSheet').classList.remove('on');
  await refreshAuth();
};
$('#logoutBtn').onclick = async () => { await sb.auth.signOut(); await refreshAuth(); };

/* ================= library ================= */
/* Songs saved with one mood everywhere (the default) get varied scenes automatically:
   each song gets its own set of 3 scenes from its title, choruses lift to a brighter scene,
   bridges and endings go dramatic, and a repeated part keeps the scene it had the first time. */
const THEMES = [
  ['reflective', 'calm', 'majestic'], ['intimate', 'flowing', 'hopeful'], ['hopeful', 'joyful', 'majestic'],
  ['calm', 'reflective', 'joyful'], ['flowing', 'intimate', 'majestic'], ['reflective', 'hopeful', 'joyful'],
  ['intimate', 'calm', 'hopeful'], ['calm', 'joyful', 'majestic'], ['flowing', 'hopeful', 'joyful']
];
function songMoods(s) {
  const secs = (s.sections || []).filter(x => x.lines?.length);
  if (new Set(secs.map(x => x.mood || 'calm')).size > 1) return secs.map(x => MOODS[x.mood] ? x.mood : 'calm');
  let h = 0; for (const c of (s.title || '') + (s.title_ar || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const th = THEMES[h % THEMES.length], seen = new Map();
  return secs.map((x, i) => {
    const key = (x.lines || []).map(l => (l.main || '') + (l.sub || '')).join('|').toLowerCase();
    if (seen.has(key)) return seen.get(key);
    const lab = (x.label || '').toLowerCase();
    let m;
    if (/chorus|refrain|قرار|كورس/.test(lab)) m = th[1];
    else if (/bridge|ending|tag|outro|جسر|ختام|قفلة/.test(lab)) m = th[2];
    else if (/verse|intro|عدد|مقطع|مقدمة/.test(lab)) m = th[0];
    else m = i === secs.length - 1 && secs.length > 2 ? th[2] : th[i % 2];
    seen.set(key, m); return m;
  });
}
const thumbBg = s => { const m = MOODS[songMoods(s)[0]] || MOODS.calm; return `linear-gradient(135deg,${rgb(m[0])},${rgb(m[1])} 55%,${rgb(m[2])})`; };
function render() {
  const q = foldStr($('#q').value.trim());
  document.querySelectorAll('#filters button').forEach(b => b.setAttribute('aria-pressed', b.dataset.f === filter));
  const list = songs
    .filter(s => filter === 'all' || originOf(s) === filter)
    .map(s => {
      if (!q) return { s };
      const inTitle = foldStr(s.title + ' ' + (s.title_ar || '') + ' ' + (s.artist || '')).includes(q);
      const hit = inTitle ? null : findIn(s, q);
      return inTitle || hit ? { s, hit, rank: inTitle ? 0 : 1 } : null;
    })
    .filter(Boolean)
    .sort((x, y) => (x.rank || 0) - (y.rank || 0) || x.s.title.localeCompare(y.s.title));
  $('#count').textContent = q || filter !== 'all' ? `${list.length} of ${songs.length} songs` : '';
  $('#grid').innerHTML = list.length ? list.map(({ s, hit }) => `<article class="song">
    <button class="thumb" style="background:${thumbBg(s)}" data-play="${esc(s.id)}" aria-label="Play ${esc(s.title)}"><span class="tt"><b dir="auto">${esc(s.title)}</b>${s.title_ar ? `<b class="ar" dir="rtl" lang="ar">${esc(s.title_ar)}</b>` : ''}</span><span class="play"></span></button>
    <div class="meta"><span dir="auto">${esc(s.artist || 'Unknown artist')} · ${s.sections?.length || 0} parts</span><span class="tags">${tags(s)}</span>
    ${hit ? `<p class="hit" dir="auto"><small>${esc(hit.label)}</small>${hit.html}</p>` : ''}
    ${s.chords?.trim() ? `<button data-chords="${esc(s.id)}" title="Lyrics with chords for the music team">Chords</button>` : ''}
    ${canEdit ? `<span class="bar"><button data-edit="${esc(s.id)}">Edit</button><button data-del="${esc(s.id)}">Delete</button></span>` : ''}</div></article>`).join('')
    : `<div class="empty">${songs.length ? ($('#q').value.trim() ? 'No songs match your search.' : 'No songs with this tag yet.') : canEdit ? 'Your library is empty. Add your first song.' : 'No songs yet.'}</div>`;
}
/* ---- search results dropdown ---- */
let hits = [], active = -1;
function renderResults() {
  const q = foldStr($('#q').value.trim()), box = $('#results');
  if (!q) { box.hidden = true; hits = []; return; }
  hits = [];
  for (const s of songs) {
    if (filter !== 'all' && originOf(s) !== filter) continue;
    const t = s.title + (s.title_ar ? ' · ' + s.title_ar : '');
    if (foldStr(t + ' ' + (s.artist || '')).includes(q)) {
      const first = s.sections?.[0]?.lines?.[0];
      hits.push({ s, rank: 0, title: highlight(t, q), line: esc(first ? (first.main || first.sub) : ''), label: '' });
      continue;
    }
    const h = findIn(s, q);
    if (h) hits.push({ s, rank: 1, title: esc(t), line: h.html, label: h.label, sec: h.sec });
  }
  hits.sort((a, b) => a.rank - b.rank || a.s.title.localeCompare(b.s.title));
  active = hits.length ? 0 : -1;
  box.innerHTML = hits.length
    ? hits.slice(0, 40).map((h, i) => `<button class="res${i === active ? ' on' : ''}" data-i="${i}" role="option">
        <b dir="auto">${h.title}</b><span dir="auto">${h.label ? `<small>${esc(h.label)}</small> ` : ''}${h.line}</span></button>`).join('')
    : '<p class="res-none">No songs or lyrics match.</p>';
  box.hidden = false;
}
function openHit(i) { const h = hits[i]; if (!h) return; $('#results').hidden = true; present(h.s, h.sec); }
function moveActive(d) {
  if (!hits.length) return;
  active = (active + d + Math.min(hits.length, 40)) % Math.min(hits.length, 40);
  document.querySelectorAll('#results .res').forEach((b, i) => b.classList.toggle('on', i === active));
  document.querySelector('#results .res.on')?.scrollIntoView({ block: 'nearest' });
}
$('#results').addEventListener('mousedown', e => e.preventDefault());   // keep focus in the box
$('#results').addEventListener('click', e => { const b = e.target.closest('.res'); if (b) openHit(+b.dataset.i); });
$('#q').addEventListener('keydown', e => {
  if ($('#results').hidden) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); moveActive(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); moveActive(-1); }
  else if (e.key === 'Enter') { e.preventDefault(); openHit(active); }
  else if (e.key === 'Escape') { e.stopPropagation(); $('#results').hidden = true; }
});
$('#q').addEventListener('focus', renderResults);
$('#q').addEventListener('blur', () => setTimeout(() => { $('#results').hidden = true; }, 120));
$('#q').addEventListener('input', () => { render(); renderResults(); });
$('#filters').addEventListener('click', e => { const b = e.target.closest('button[data-f]'); if (b) { filter = b.dataset.f; render(); } });
$('#grid').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const find = id => songs.find(s => s.id === id);
  if (b.dataset.play) present(find(b.dataset.play));
  if (b.dataset.chords) openChords(find(b.dataset.chords));
  if (b.dataset.edit) openEditor(find(b.dataset.edit));
  if (b.dataset.del) {
    if (!b.dataset.armed) {
      b.dataset.armed = 1; b.textContent = 'Confirm delete';
      setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = 'Delete'; } }, 3000);
      return;
    }
    try { await removeSong(b.dataset.del); } catch { b.textContent = 'Not allowed'; }
  }
});

/* export / import */
$('#exportBtn').onclick = () => {
  const blob = new Blob([JSON.stringify(songs.map(({ id, ...s }) => s), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'sing-along-library.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('#importBtn').onclick = () => $('#importFile').click();
$('#importFile').onchange = async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try {
    const list = JSON.parse(await file.text());
    if (!Array.isArray(list)) throw 0;
    const key = t => String(t || '').trim().toLowerCase();
    const byTitle = new Map(songs.map(s => [key(s.title), s]));
    const valid = list.filter(s => s?.title && Array.isArray(s.sections));
    const dupes = valid.filter(s => byTitle.has(key(s.title))).length;
    const replace = dupes > 0 && confirm(`${dupes} of these songs are already in your library. Replace them with the versions in this file?\n\nOK = replace them. Cancel = skip them.`);
    let added = 0, updated = 0;
    $('#syncNote').textContent = 'Importing…';
    for (const s of valid) {
      const old = byTitle.get(key(s.title));
      if (old && !replace) continue;
      await saveSong({ id: old?.id || uuid(), title: String(s.title), title_ar: String(s.title_ar || old?.title_ar || ''), origin: String(s.origin || old?.origin || ''), artist: String(s.artist || ''), lang: s.lang === 'ar' ? 'ar' : 'en', sections: s.sections, chords: String(s.chords || old?.chords || '') });
      old ? updated++ : added++;
    }
    $('#syncNote').textContent = `Added ${added} new song${added === 1 ? '' : 's'}` + (updated ? `, updated ${updated}.` : '.') + (dupes && !replace ? ` Skipped ${dupes} already in your library.` : '');
  } catch { $('#syncNote').textContent = 'That file could not be imported.'; }
};

/* ================= editor ================= */
function setLang(l) {
  lang = l;
  document.querySelectorAll('.seg button[data-lang]').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === l));
  $('#subLbl').textContent = l === 'en' ? 'Arabic translation' : 'Pronunciation in English letters';
  $('#fSub').placeholder = l === 'en' ? 'One line for each lyric line' : 'e.g. inta noori fid-dalma';
  $('#trCol').hidden = l !== 'ar';
  if (draft) renderDraft();
}
document.querySelectorAll('.seg button[data-lang]').forEach(b => b.onclick = () => setLang(b.dataset.lang));
let origin = 'en';
function setOrigin(o) { origin = o; document.querySelectorAll('.seg button[data-origin]').forEach(b => b.setAttribute('aria-pressed', b.dataset.origin === o)); }
document.querySelectorAll('.seg button[data-origin]').forEach(b => b.onclick = () => setOrigin(b.dataset.origin));

function openEditor(s) {
  editing = s || null;
  draft = s ? JSON.parse(JSON.stringify(s.sections)) : null;
  $('#edTitle').textContent = s ? 'Edit song' : 'Add song';
  $('#fTitle').value = s?.title || '';
  $('#fArtist').value = s?.artist || '';
  $('#fTitleAr').value = s?.title_ar || '';
  setOrigin(s ? originOf(s) : 'en');
  const join = k => s && s.sections.some(x => x.lines.some(l => l[k])) ? s.sections.map(x => x.lines.map(l => l[k] || '-').join('\n')).join('\n\n') : '';
  $('#fRaw').value = s ? s.sections.map(x => `[${x.label}]\n` + x.lines.map(l => l.main).join('\n')).join('\n\n') : '';
  $('#fSub').value = join('sub');
  $('#fTr').value = join('tr');
  $('#fChords').value = s?.chords || '';
  $('#chordsBox').open = !!s?.chords;
  $('#status').textContent = '';
  sel = 0;
  setLang(s?.lang || 'en');
  $('#sheet').classList.add('on');
  renderDraft();
  $('#fTitle').focus();
}
$('#addBtn').onclick = () => openEditor();
$('#closeEd').onclick = () => $('#sheet').classList.remove('on');

/* --- finding parts without AI --- */
const LABEL = /^\s*(?:\[(.+?)\]|\(((?:verse|chorus|pre-?chorus|bridge|intro|outro|tag|refrain|ending)[^)]*)\)|((?:verse|chorus|pre-?chorus|bridge|intro|outro|tag|refrain|ending|كورال|قرار|مقطع|عدد|ردة)(?:\s*\d+)?)\s*:?)\s*$/i;
const JUNK = /^\s*(\d+\s*contributors?.*|.*\blyrics\b\s*$|embed|you might also like|translations?|see .* live|get tickets.*|written by.*|copyright.*|©.*|ccli.*|\(?repeat( chorus)?\)?|\(?x\d\)?)\s*$/i;
const CHORDS = /^\s*([A-G][#b]?(m|maj|min|sus|dim|aug|add)?\d*(\/[A-G][#b]?)?\s*)+$/;
const REPEAT = /\s*(?:[\(\[]\s*(?:x|×)\s*(\d)\s*[\)\]]|\s(?:x|×)(\d))\s*$/i;

function expand(line) {
  const m = line.match(REPEAT);
  if (!m) return [line];
  const text = line.replace(REPEAT, '').trim();
  return Array(+(m[1] || m[2])).fill(text);
}
function blocksFrom(raw) {
  const blocks = []; let cur = null;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    const lab = line.match(LABEL);
    if (lab) { cur = { label: (lab[1] || lab[2] || lab[3]).trim(), lines: [] }; blocks.push(cur); continue; }
    if (!line) { if (cur && cur.lines.length) cur = null; continue; }
    if (JUNK.test(line) || CHORDS.test(line)) continue;
    if (!cur) { cur = { label: null, lines: [] }; blocks.push(cur); }
    cur.lines.push(...expand(line));
  }
  return blocks.filter(b => b.lines.length);
}
function plainLines(text) {
  return text.split(/\r?\n/).map(l => l.trim()).filter(l => l && !LABEL.test(l) && !JUNK.test(l) && !CHORDS.test(l)).flatMap(expand).map(l => l === '-' ? '' : l);
}
function nameBlocks(blocks) {
  if (blocks.some(b => b.label)) { let n = 0; blocks.forEach(b => { if (!b.label) b.label = 'Part ' + (++n); }); return blocks; }
  if (blocks.length === 1 && blocks[0].lines.length > 6) {
    const one = blocks[0].lines; blocks = [];
    for (let i = 0; i < one.length; i += 4) blocks.push({ label: null, lines: one.slice(i, i + 4) });
    blocks.forEach((b, i) => b.label = 'Part ' + (i + 1));
    return blocks;
  }
  const key = b => b.lines.join('\n').toLowerCase().replace(/[^\p{L}\p{N}\n]/gu, '');
  const count = {}; blocks.forEach(b => count[key(b)] = (count[key(b)] || 0) + 1);
  const chorusAt = blocks.map((b, i) => count[key(b)] > 1 ? i : -1).filter(i => i >= 0);
  let v = 0;
  blocks.forEach((b, i) => {
    if (count[key(b)] > 1) b.label = 'Chorus';
    else if (chorusAt.length >= 2 && i > chorusAt[1]) b.label = 'Bridge';
    else b.label = 'Verse ' + (++v);
  });
  return blocks;
}
function moodFor(label) {
  const l = label.toLowerCase();
  if (/pre/.test(l)) return 'hopeful';
  if (/chorus|refrain|كورال|قرار|ردة/.test(l)) return 'joyful';
  if (/bridge/.test(l)) return 'majestic';
  if (/tag|ending|outro/.test(l)) return 'intimate';
  return 'calm';
}
function build() {
  const raw = $('#fRaw').value;
  const blocks = nameBlocks(blocksFrom(raw));
  const subs = plainLines($('#fSub').value), trs = lang === 'ar' ? plainLines($('#fTr').value) : [];
  const oldMood = Object.fromEntries((draft || []).map(s => [s.label, s.mood]));
  let k = 0;
  const secs = blocks.map(b => ({
    label: b.label,
    mood: oldMood[b.label] || moodFor(b.label),
    lines: b.lines.map(main => { const l = { main, sub: subs[k] || '', tr: trs[k] || '' }; k++; return l; })
  }));
  const msgs = [];
  if (subs.length && subs.length !== k) msgs.push(`${lang === 'en' ? 'Arabic translation' : 'Pronunciation'} has ${subs.length} lines but the lyrics have ${k}.`);
  if (trs.length && trs.length !== k) msgs.push(`English translation has ${trs.length} lines but the lyrics have ${k}.`);
  return { secs, msgs };
}
$('#buildBtn').onclick = () => {
  const { secs, msgs } = build();
  draft = secs; sel = 0;
  renderDraft();
  $('#status').innerHTML = !secs.length ? 'Add some lyrics first.'
    : `Found ${secs.length} parts. Check the names and lines below.` + (msgs.length ? `<br><span class="err">${esc(msgs.join(' '))} Check for missing or extra lines.</span>` : '');
};

let sel = 0;
/* Fill translations into the parts as you paste or type, without rebuilding the parts. */
let fillT;
function fillFromBoxes() {
  if (!draft?.length) return;
  const subs = plainLines($('#fSub').value), trs = lang === 'ar' ? plainLines($('#fTr').value) : [];
  let k = 0;
  draft.forEach(sec => sec.lines.forEach(l => { if (subs.length) l.sub = subs[k] || ''; if (trs.length) l.tr = trs[k] || ''; k++; }));
  renderDraft();
  const msgs = [];
  if (subs.length && subs.length !== k) msgs.push(`${lang === 'en' ? 'Arabic translation' : 'Pronunciation'} has ${subs.length} lines but the lyrics have ${k}.`);
  if (trs.length && trs.length !== k) msgs.push(`English translation has ${trs.length} lines but the lyrics have ${k}.`);
  $('#status').innerHTML = msgs.length ? `<span class="err">${esc(msgs.join(' '))}</span>` : (subs.length || trs.length ? 'Translations matched to the lyrics.' : '');
}
$('#fRaw').addEventListener('input', () => { if (draft?.length) $('#status').innerHTML = '<span class="err">You changed the lyrics. Press Find parts and match lines to update the parts below.</span>'; });
['#fSub', '#fTr'].forEach(id => $(id).addEventListener('input', () => { clearTimeout(fillT); fillT = setTimeout(fillFromBoxes, 300); }));

function renderDraft() {
  $('#edgrid').hidden = !draft || !draft.length;
  if (!draft) { $('#secs').innerHTML = ''; return; }
  sel = Math.max(0, Math.min(sel, draft.length - 1));
  const cols = lang === 'ar' ? 3 : 2;
  const hdr = lang === 'ar' ? ['Arabic', 'Pronunciation', 'English'] : ['English', 'Arabic'];
  const last = draft.length - 1;
  $('#secs').innerHTML = draft.map((s, i) => `<div class="sec${i === sel ? ' sel' : ''}" data-sec="${i}"><div class="sec-h">
    <input value="${esc(s.label)}" data-i="${i}" data-k="label" aria-label="Part name">
    <select data-i="${i}" data-k="mood" aria-label="Background mood">${MOOD_NAMES.map(m => `<option ${m === s.mood ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
    <div class="tools" style="margin-bottom:8px">
      <button data-act="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move part up">↑ Up</button>
      <button data-act="down" data-i="${i}" ${i === last ? 'disabled' : ''} aria-label="Move part down">↓ Down</button>
      <button data-act="dup" data-i="${i}">Duplicate</button>
      <button data-act="mergeUp" data-i="${i}" ${i === 0 ? 'disabled' : ''}>Join with part above</button>
      <button data-act="del" data-i="${i}">Delete part</button>
    </div>
    ${s.lines.map((l, j) => `<div class="ln" style="--c:${cols}">${['main', 'sub', 'tr'].slice(0, cols).map((k, c) => `<input dir="auto" value="${esc(l[k])}" placeholder="${hdr[c]}" aria-label="${hdr[c]}" data-i="${i}" data-j="${j}" data-k="${k}">`).join('')}
      <span class="lt">${j > 0 ? `<button data-act="split" data-i="${i}" data-j="${j}" title="Start a new part from this line">Split</button>` : ''}<button data-act="delLine" data-i="${i}" data-j="${j}" aria-label="Delete line">×</button></span></div>`).join('')}
    <button data-act="addLine" data-i="${i}" style="min-height:36px;font-size:13px">+ Add line</button></div>`).join('')
    + `<button data-act="addPart" style="margin-top:12px">+ Add part</button>`;
  renderMini();
}
function renderMini() {
  if (!draft?.length) return;
  const s = draft[sel];
  const m = MOODS[s.mood] || MOODS.calm;
  $('#mini').style.background = `radial-gradient(circle at 25% 30%,${rgb(m[1])},transparent 60%),radial-gradient(circle at 80% 75%,rgba(${m[2].join(',')},.65),transparent 55%),${rgb(m[0].map(v => v * .5))}`;
  renderSlide($('#miniWords'), s);
  $('#pvLabel').textContent = `${s.label} (${sel + 1} of ${draft.length})`;
  document.querySelectorAll('.sec').forEach(el => el.classList.toggle('sel', +el.dataset.sec === sel));
}
function selectPart(i) { if (i !== sel && draft?.[i]) { sel = i; renderMini(); } }
$('#pvPrev').onclick = () => selectPart(Math.max(0, sel - 1));
$('#pvNext').onclick = () => selectPart(Math.min(draft.length - 1, sel + 1));
$('#secs').addEventListener('focusin', e => { const s = e.target.closest('.sec'); if (s) selectPart(+s.dataset.sec); });
$('#secs').addEventListener('click', e => {
  const s = e.target.closest('.sec'); if (s) selectPart(+s.dataset.sec);
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const i = +b.dataset.i, j = +b.dataset.j, d = draft, blank = () => ({ main: '', sub: '', tr: '' });
  switch (b.dataset.act) {
    case 'up': [d[i - 1], d[i]] = [d[i], d[i - 1]]; sel = i - 1; break;
    case 'down': [d[i + 1], d[i]] = [d[i], d[i + 1]]; sel = i + 1; break;
    case 'dup': d.splice(i + 1, 0, JSON.parse(JSON.stringify(d[i]))); sel = i + 1; break;
    case 'mergeUp': d[i - 1].lines.push(...d[i].lines); d.splice(i, 1); sel = i - 1; break;
    case 'del': d.splice(i, 1); sel = Math.min(i, d.length - 1); break;
    case 'split': d.splice(i + 1, 0, { label: d[i].label + ' (part 2)', mood: d[i].mood, lines: d[i].lines.splice(j) }); sel = i + 1; break;
    case 'delLine': d[i].lines.splice(j, 1); if (!d[i].lines.length) d.splice(i, 1); break;
    case 'addLine': d[i].lines.push(blank()); break;
    case 'addPart': d.push({ label: 'New part', mood: 'calm', lines: [blank()] }); sel = d.length - 1; break;
  }
  renderDraft();
});
$('#secs').addEventListener('input', e => {
  const { i, j, k } = e.target.dataset; if (i == null) return;
  if (j != null) draft[i].lines[j][k] = e.target.value; else draft[i][k] = e.target.value;
  selectPart(+i); renderMini();
});
$('#secs').addEventListener('change', e => { if (e.target.dataset.k === 'mood') renderMini(); });

function currentSong() {
  if (!draft) draft = build().secs;
  return { id: editing?.id || uuid(), title: $('#fTitle').value.trim() || 'Untitled song', title_ar: $('#fTitleAr').value.trim(), origin, artist: $('#fArtist').value.trim(), lang, sections: draft, chords: $('#fChords').value };
}
$('#previewBtn').onclick = () => { const s = currentSong(); if (s.sections.length) present(s); else $('#status').textContent = 'Add some lyrics first.'; };
$('#saveBtn').onclick = async () => {
  const s = currentSong();
  if (!s.sections.length) { $('#status').textContent = 'Add some lyrics first.'; return; }
  try { await saveSong(s); $('#sheet').classList.remove('on'); }
  catch { $('#status').innerHTML = '<span class="err">Could not save. Make sure you are logged in as an editor.</span>'; }
};

/* ================= chords view ================= */
const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const CHORD = /^\(?[A-G][#b]?(?:maj|min|m|M|sus|dim|aug|add|\+|°|ø)?\d*(?:(?:sus|add|maj|b|#)\d+)*(?:\/[A-G][#b]?)?\)?$/;
const FILLER = /^(\||\/|-|x\d|\(x\d\)|N\.?C\.?)$/i;
const HEAD = /^\s*\[?\s*((?:verse|chorus|pre-?chorus|bridge|intro|outro|tag|ending|interlude|instrumental|refrain|turnaround|كورال|قرار|مقطع|عدد|ردة)[^\]:]*)\]?\s*:?\s*$/i;
let chordSong = null, shift = 0, cfs = 17;
try { cfs = +localStorage.getItem('singalong-cfs') || 17; } catch {}

function tNote(n, st, flat) {
  let i = SHARP.indexOf(n); if (i < 0) i = FLAT.indexOf(n); if (i < 0) return n;
  return (flat ? FLAT : SHARP)[(i + st + 120) % 12];
}
function tChord(c, st) {
  if (!st) return c;
  const flat = /^\(?[A-G]b/.test(c) || (st < 0 && !/#/.test(c));
  return c.replace(/^(\(?)([A-G][#b]?)/, (_, p, n) => p + tNote(n, st, flat)).replace(/\/([A-G][#b]?)/, (_, n) => '/' + tNote(n, st, flat));
}
// a chord line is mostly chords; notes like "(B7 2nd time)" are allowed
const isChordLine = line => {
  if (/[\u0600-\u06FF]/.test(line)) return false;
  const outside = line.replace(/\([^)]*\)?/g, ' ').trim().split(/\s+/).filter(x => x && !FILLER.test(x));
  return outside.length > 0 && outside.every(x => CHORD.test(x));
};
const chordSpan = c => `<span class="ch">${esc(c)}</span>`;
function chordLineHtml(line) {
  // transpose each chord, keep the spacing so chords stay over the right words
  let out = '', pad = 0;
  line.split(/(\s+)/).forEach(tok => {
    if (!tok) return;
    if (/^\s+$/.test(tok)) { const n = Math.max(1, tok.length - pad); out += ' '.repeat(n); pad = 0; return; }
    if (CHORD.test(tok)) { const t = tChord(tok, shift); pad = Math.max(0, t.length - tok.length); out += chordSpan(t); }
    else out += esc(tok);
  });
  return out;
}
function inlineToTwoLines(line) {
  // "[G]Amazing [C]grace" -> chords line above lyric line
  let chords = '', lyric = '';
  line.split(/(\[[^\]]+\])/).forEach(part => {
    const m = part.match(/^\[([^\]]+)\]$/);
    if (m && CHORD.test(m[1].trim())) {
      const c = tChord(m[1].trim(), shift);
      if (chords.length > lyric.length) lyric += ' '.repeat(chords.length - lyric.length + 1);
      chords += ' '.repeat(Math.max(0, lyric.length - chords.length)) + '\u0000' + c + '\u0001';
    } else lyric += part;
  });
  const html = esc(chords).replace(/\u0000(.*?)\u0001/g, (_, c) => chordSpan(c));
  return `<span class="cl">${html}</span><span class="cl">${esc(lyric) || ' '}</span>`;
}
function renderChart() {
  const blocks = [[]];
  for (const raw of (chordSong.chords || '').replace(/\t/g, '    ').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    const head = line.match(HEAD) || (/^\s*\[[^\]]+\]\s*$/.test(line) && !CHORD.test(line.trim().slice(1, -1)) ? [0, line.trim().slice(1, -1)] : null);
    if (head) { blocks.push([`<h3 dir="auto">${esc(head[1].trim())}</h3>`]); continue; }
    const cur = blocks[blocks.length - 1];
    if (!line.trim()) { if (cur.length) blocks.push([]); continue; }
    if (/\[[A-G][^\]]*\]/.test(line) && line.match(/\[([^\]]+)\]/g).some(x => CHORD.test(x.slice(1, -1).trim()))) cur.push(inlineToTwoLines(line));
    else if (isChordLine(line)) cur.push(`<span class="cl">${chordLineHtml(line)}</span>`);
    else cur.push(`<span class="cl"${/[\u0600-\u06FF]/.test(line) ? ' dir="rtl"' : ''}>${esc(line)}</span>`);   // Arabic keeps brackets the right way round
  }
  $('#chart').innerHTML = blocks.filter(b => b.length).map(b => `<div class="blk">${b.join('')}</div>`).join('');
  $('#chart').style.setProperty('--cfs', cfs + 'px');
  $('#cKey').textContent = shift ? `Transposed ${shift > 0 ? '+' : ''}${shift}` : 'Original key';
}
function openChords(s) {
  if (!s) return;
  chordSong = s; shift = 0;
  $('#cTitle').textContent = fullTitle(s);
  renderChart();
  $('#chordView').classList.add('on');
  $('#chordView').scrollTop = 0;
}
// keep the shift between -5 and +6 (12 steps is the same key)
const move = d => { shift = (((shift + d) % 12) + 12) % 12; if (shift > 6) shift -= 12; renderChart(); };
$('#tUp').onclick = () => move(1);
$('#tDown').onclick = () => move(-1);
const setFs = d => { cfs = Math.max(12, Math.min(32, cfs + d)); try { localStorage.setItem('singalong-cfs', cfs); } catch {} renderChart(); };
$('#fsUp').onclick = () => setFs(2);
$('#fsDown').onclick = () => setFs(-2);
$('#cClose').onclick = () => $('#chordView').classList.remove('on');

/* ================= presenter ================= */
let slides = [], idx = 0, idleT;
/* Draw one whole part and shrink the text until all of it fits the box. */
function renderSlide(box, part) {
  box.innerHTML = `<div class="inner">${part.lines.filter(l => l.main || l.sub || l.tr).map(l => `<div class="pair">${l.main ? `<div class="m" dir="auto">${esc(l.main)}</div>` : ''}${l.sub ? `<div class="s" dir="auto">${esc(l.sub)}</div>` : ''}${l.tr ? `<div class="t" dir="auto">${esc(l.tr)}</div>` : ''}</div>`).join('')}</div>`;
  fit(box);
}
function fit(box) {
  const inner = box.firstElementChild; if (!inner) return;
  const cs = getComputedStyle(box);
  const availH = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const availW = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  if (availH <= 0 || availW <= 0) return;
  let size = Math.min(availW * .075, availH * .16, 72);
  box.style.fontSize = size + 'px';
  while (size > 8 && (inner.scrollHeight > availH || inner.scrollWidth > availW)) { size *= .93; box.style.fontSize = size + 'px'; }
}
document.fonts?.ready.then(() => { if ($('#stage').classList.contains('on')) fit($('#words')); });
window.addEventListener('resize', () => {
  if ($('#stage').classList.contains('on')) fit($('#words'));
  if ($('#sheet').classList.contains('on')) fit($('#miniWords'));
});
let slideMoods = [];
function present(s, startSec) {
  if (!s) return;
  slides = s.sections.filter(x => x.lines.length); idx = 0;
  if (!slides.length) return;
  slideMoods = songMoods(s);
  $('#stTitle').textContent = fullTitle(s);
  $('#stage').classList.add('on');
  show(Math.max(0, slides.indexOf(startSec)), true); poke(); startBg();
}
function show(i, instant) {
  idx = Math.max(0, Math.min(slides.length - 1, i));
  const sl = slides[idx], w = $('#words');
  setMood(slideMoods[idx] || sl.mood);
  const paint = () => { renderSlide(w, sl); w.classList.remove('fade'); };
  if (instant) paint(); else { w.classList.add('fade'); setTimeout(paint, matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 420); }
  $('#dots').innerHTML = slides.map((x, k) => `<button data-k="${k}" aria-current="${k === idx}">${esc(x.label)}</button>`).join('');
}
const go = d => { if (slides.length) show(idx + d); };
$('#prevBtn').onclick = () => go(-1);
$('#nextBtn').onclick = () => go(1);
$('#dots').onclick = e => { const b = e.target.closest('button'); if (b) show(+b.dataset.k); };

const isFs = () => document.fullscreenElement || document.webkitFullscreenElement;
const exitFs = () => (document.exitFullscreen || document.webkitExitFullscreen)?.call(document)?.catch?.(() => {});
function closeStage() { $('#stage').classList.remove('on'); stopBg(); if (isFs()) exitFs(); }
$('#exitBtn').onclick = closeStage;
$('#fsBtn').onclick = () => {
  if (isFs()) return exitFs();
  const el = document.documentElement, req = el.requestFullscreen || el.webkitRequestFullscreen;
  req?.call(el)?.catch?.(() => {});
};
const fsLabel = () => { $('#fsBtn').textContent = isFs() ? 'Exit full screen' : 'Full screen'; };
document.addEventListener('fullscreenchange', fsLabel);
document.addEventListener('webkitfullscreenchange', fsLabel);

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#stage').classList.contains('on')) {
    if ($('#chordView').classList.contains('on')) return $('#chordView').classList.remove('on');
    if ($('#loginSheet').classList.contains('on')) return $('#loginSheet').classList.remove('on');
    if ($('#sheet').classList.contains('on')) return $('#sheet').classList.remove('on');
    if ($('#chordView').classList.contains('on')) return $('#chordView').classList.remove('on');
  }
  if (!$('#stage').classList.contains('on')) return;
  if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); go(1); }
  else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); go(-1); }
  else if (e.key === 'Escape' && !isFs()) closeStage();
  else if (e.key === 'f') $('#fsBtn').click();
  poke();
});
let tx = null;
$('#stage').addEventListener('touchstart', e => { tx = e.touches[0].clientX; }, { passive: true });
$('#stage').addEventListener('touchend', e => { if (tx == null) return; const dx = e.changedTouches[0].clientX - tx; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); tx = null; poke(); });
function poke() { $('#stage').classList.remove('idle'); clearTimeout(idleT); idleT = setTimeout(() => $('#stage').classList.add('idle'), 3000); }
$('#stage').addEventListener('mousemove', poke);

/* ================= living background ================= */
/* Each mood has its own scene, blended smoothly when the mood changes:
   reflective = night sky with stars, intimate = moonlit sea, flowing = lit fountain, calm = aurora, joyful = sunshine and clouds,
   hopeful = sunrise, majestic = beams of light with golden sparkles. */
let cv = $('#bg'), cx = null;
const glBg = initGL();
if (!glBg) cx = cv.getContext('2d');
let raf = 0, cur = MOODS.calm.map(c => c.slice()), target = MOODS.calm, moodName = 'calm';
const t0 = performance.now();
const SCENE = { calm: 'aurora', joyful: 'sun', majestic: 'rays', reflective: 'space', hopeful: 'dawn', intimate: 'sea', flowing: 'fountain' };
const wgt = { space: 0, aurora: 1, sun: 0, dawn: 0, rays: 0, sea: 0, fountain: 0 };
const rnd = Math.random;
const blobs = Array.from({ length: 6 }, (_, i) => ({ ph: i * 1.7, sp: .6 + rnd() * .6, r: .35 + rnd() * .3, ci: i % 3 }));
const motes = Array.from({ length: 40 }, () => ({ x: rnd(), y: rnd(), s: rnd() * 2 + .6, v: rnd() * .4 + .1 }));
const stars = Array.from({ length: 240 }, () => ({ x: rnd(), y: rnd(), r: rnd() ** 3 * 1.8 + .3, ph: rnd() * 6.3, tw: .5 + rnd() * 2 }));
const clouds = Array.from({ length: 7 }, (_, i) => ({ x: rnd() * 1.4 - .2, y: .08 + rnd() * .5, s: .5 + rnd() * .8, v: .004 + rnd() * .006 }));
let shoot = null, nextShoot = 3;
// one soft cloud drawn once, reused many times
const cloudImg = document.createElement('canvas'); cloudImg.width = 420; cloudImg.height = 170;
{ const c = cloudImg.getContext('2d');
  [[110, 105, 70], [180, 80, 85], [260, 95, 75], [320, 115, 55], [70, 120, 45], [215, 120, 70], [150, 125, 60]].forEach(([x, y, r]) => {
    const g = c.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(.6, 'rgba(255,255,255,.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(0, 0, 420, 170); }); }
function setMood(m) { moodName = MOODS[m] ? m : 'calm'; target = MOODS[moodName]; }
function radial(x, y, r, stops) { const g = cx.createRadialGradient(x, y, 0, x, y, r); stops.forEach(([o, c]) => g.addColorStop(o, c)); return g; }
function frame(now) {
  const W = cv.width = cv.clientWidth * devicePixelRatio, H = cv.height = cv.clientHeight * devicePixelRatio, D = devicePixelRatio;
  const reduce = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const t = (now - t0) / 1000, speed = (moodName === 'joyful' ? 1.6 : moodName === 'majestic' ? 1.1 : .7) * (reduce ? 0 : 1);
  const rot = Math.floor(t / 14) % 3; // palette slowly rotates so the scene keeps changing
  for (let i = 0; i < 3; i++) { const tg = target[(i + rot) % 3]; for (let k = 0; k < 3; k++) cur[i][k] += (tg[k] - cur[i][k]) * .015; }
  for (const k in wgt) wgt[k] += ((SCENE[moodName] === k ? 1 : 0) - wgt[k]) * (reduce ? 1 : .02);
  const ws = wgt.space, ts = t * (reduce ? 0 : 1);

  // base colour and drifting light
  cx.fillStyle = rgb(cur[0].map(v => v * (.35 - .2 * ws))); cx.fillRect(0, 0, W, H);
  cx.globalCompositeOperation = 'screen';
  blobs.forEach((b, i) => {
    const a = t * .08 * speed * b.sp + b.ph;
    const x = W * (.5 + .38 * Math.sin(a * 1.3 + i)), y = H * (.5 + .34 * Math.cos(a * .9 + i * 2)), r = Math.max(W, H) * b.r;
    cx.fillStyle = radial(x, y, r, [[0, `rgba(${cur[b.ci].map(Math.round)},${.55 * (1 - .65 * ws)})`], [1, 'rgba(0,0,0,0)']]); cx.fillRect(0, 0, W, H);
  });

  // night sky: nebula, twinkling stars, shooting stars
  const starA = ws + .45 * wgt.aurora + .35 * wgt.dawn;
  if (starA > .01) {
    if (ws > .01) {
      cx.fillStyle = radial(W * (.3 + .05 * Math.sin(ts * .03)), H * .35, Math.max(W, H) * .45, [[0, `rgba(120,70,200,${.22 * ws})`], [1, 'rgba(0,0,0,0)']]); cx.fillRect(0, 0, W, H);
      cx.fillStyle = radial(W * .75, H * (.65 + .05 * Math.cos(ts * .04)), Math.max(W, H) * .4, [[0, `rgba(40,110,200,${.18 * ws})`], [1, 'rgba(0,0,0,0)']]); cx.fillRect(0, 0, W, H);
    }
    stars.forEach(s => {
      const limit = wgt.dawn > ws ? .55 : 1; if (s.y > limit && ws < .5) return;
      const a = starA * (.35 + .65 * (.5 + .5 * Math.sin(ts * s.tw + s.ph)));
      const x = s.x * W, y = s.y * H, r = s.r * D;
      cx.fillStyle = `rgba(255,255,255,${a})`; cx.beginPath(); cx.arc(x, y, r, 0, 7); cx.fill();
      if (s.r > 1.4) { cx.fillStyle = radial(x, y, r * 6, [[0, `rgba(200,220,255,${a * .5})`], [1, 'rgba(0,0,0,0)']]); cx.fillRect(x - r * 6, y - r * 6, r * 12, r * 12); }
    });
    if (ws > .5 && !reduce) {
      if (!shoot && t > nextShoot) shoot = { x: rnd() * .7 + .2, y: rnd() * .35, t: t };
      if (shoot) {
        const p = (t - shoot.t) / 1.1, x = (shoot.x - p * .35) * W, y = (shoot.y + p * .2) * H, len = .12 * W;
        const g = cx.createLinearGradient(x, y, x + len, y - len * .57); g.addColorStop(0, `rgba(255,255,255,${(1 - p) * ws})`); g.addColorStop(1, 'rgba(255,255,255,0)');
        cx.strokeStyle = g; cx.lineWidth = 2 * D; cx.beginPath(); cx.moveTo(x, y); cx.lineTo(x + len, y - len * .57); cx.stroke();
        if (p >= 1) { shoot = null; nextShoot = t + 4 + rnd() * 6; }
      }
    }
  }

  // aurora ribbons
  if (wgt.aurora > .01) {
    [[120, 255, 200, .0], [80, 200, 255, 2], [170, 120, 255, 4]].forEach(([r, g, b, o], i) => {
      cx.beginPath();
      for (let x = 0; x <= W; x += W / 40) { const y = H * (.28 + i * .07) + Math.sin(x / W * 6 + ts * .35 + o) * H * .06 + Math.sin(x / W * 13 + ts * .6) * H * .015; x ? cx.lineTo(x, y) : cx.moveTo(x, y); }
      cx.strokeStyle = `rgba(${r},${g},${b},${.16 * wgt.aurora})`; cx.lineWidth = H * .09; cx.stroke();
      cx.strokeStyle = `rgba(${r},${g},${b},${.22 * wgt.aurora})`; cx.lineWidth = H * .025; cx.stroke();
    });
  }

  // sunshine: glowing sun, turning rays, drifting clouds
  const wsun = wgt.sun, wd = wgt.dawn;
  if (wsun > .01) {
    const sx = W * .78, sy = H * .2, R = Math.min(W, H);
    { const g = cx.createLinearGradient(0, 0, 0, H * .7); g.addColorStop(0, `rgba(255,200,120,${.2 * wsun})`); g.addColorStop(1, 'rgba(255,200,120,0)'); cx.fillStyle = g; cx.fillRect(0, 0, W, H); }
    cx.save(); cx.translate(sx, sy); cx.rotate(ts * .03);
    for (let i = 0; i < 16; i++) { cx.rotate(Math.PI / 8); cx.fillStyle = `rgba(255,230,160,${.07 * wsun})`; cx.beginPath(); cx.moveTo(0, 0); cx.lineTo(R * 1.4, -R * .06); cx.lineTo(R * 1.4, R * .06); cx.fill(); }
    cx.restore();
    cx.fillStyle = radial(sx, sy, R * .55, [[0, `rgba(255,250,220,${.95 * wsun})`], [.12, `rgba(255,230,150,${.8 * wsun})`], [.4, `rgba(255,180,80,${.25 * wsun})`], [1, 'rgba(255,150,50,0)']]); cx.fillRect(0, 0, W, H);
  }
  if (wsun + wd > .01) {
    cx.globalCompositeOperation = 'source-over';
    clouds.forEach((c, i) => {
      c.x += c.v * speed / 60; if (c.x > 1.25) { c.x = -.35; c.y = .08 + rnd() * .5; }
      const cw = W * .32 * c.s, ch = cw * 170 / 420, y = c.y * H * (wd > wsun ? .7 : 1);
      cx.globalAlpha = (.55 * wsun + .35 * wd) * (.7 + .3 * Math.sin(i + ts * .2));
      cx.drawImage(cloudImg, c.x * W - cw / 2, y, cw, ch);
    });
    cx.globalAlpha = 1; cx.globalCompositeOperation = 'screen';
  }

  // sunrise: big warm glow rising from the horizon
  if (wd > .01) {
    const R = Math.max(W, H), lift = .5 + .5 * Math.sin(ts * .05);
    cx.fillStyle = radial(W * .5, H * (1.1 - .05 * lift), R * .8, [[0, `rgba(255,240,200,${.9 * wd})`], [.15, `rgba(255,180,120,${.6 * wd})`], [.45, `rgba(240,110,130,${.25 * wd})`], [1, 'rgba(0,0,0,0)']]); cx.fillRect(0, 0, W, H);
    for (let i = 0; i < 5; i++) { const y = H * (.72 + i * .05); cx.fillStyle = `rgba(255,210,170,${.05 * wd})`; cx.fillRect(0, y, W, H * .012); }
  }

  // beams of light from above with golden sparkles
  if (wgt.rays > .01) {
    const ox = W * .5, oy = -H * .15;
    for (let i = 0; i < 9; i++) {
      const ang = Math.PI / 2 + (i - 4) * .13 + Math.sin(ts * .15 + i) * .03, len = H * 1.5, wdt = .045 + .02 * Math.sin(i * 3.1);
      const g = cx.createLinearGradient(ox, oy, ox + Math.cos(ang) * len, oy + Math.sin(ang) * len);
      g.addColorStop(0, `rgba(255,225,150,${.2 * wgt.rays})`); g.addColorStop(1, 'rgba(255,225,150,0)');
      cx.fillStyle = g; cx.beginPath(); cx.moveTo(ox, oy); cx.lineTo(ox + Math.cos(ang - wdt) * len, oy + Math.sin(ang - wdt) * len); cx.lineTo(ox + Math.cos(ang + wdt) * len, oy + Math.sin(ang + wdt) * len); cx.fill();
    }
  }

  // floating motes (golden sparkles in "majestic", soft dust elsewhere, hidden in space)
  const moteA = 1 - ws;
  if (moteA > .01) motes.forEach(m => {
    m.y -= m.v * .0006 * speed; if (m.y < -.02) { m.y = 1.02; m.x = rnd(); }
    const x = m.x * W + Math.sin(t * .5 + m.s * 9) * 12, y = m.y * H, r = m.s * D * (1 + wgt.rays);
    cx.fillStyle = wgt.rays > .3 ? `rgba(255,220,140,${.7 * moteA})` : `rgba(${cur[2].map(v => Math.round(v * .5 + 127))},${.5 * moteA})`;
    cx.beginPath(); cx.arc(x, y, r, 0, 7); cx.fill();
  });

  cx.globalCompositeOperation = 'source-over';
  const v = cx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .3, W / 2, H / 2, Math.max(W, H) * .75);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, `rgba(0,0,0,${.55 - .2 * wsun})`); cx.fillStyle = v; cx.fillRect(0, 0, W, H);
  // keep the lyrics readable on bright scenes
  if (wsun + wd > .01) { cx.fillStyle = `rgba(0,0,0,${.18 * (wsun + wd)})`; cx.fillRect(0, 0, W, H); }
  raf = requestAnimationFrame(frame);
}

/* ---------- realistic WebGL scenes (falls back to the 2D version above) ---------- */
function initGL() {
  let gl;
  try { gl = cv.getContext('webgl', { antialias: false, depth: false, alpha: false, powerPreference: 'low-power' }); } catch (e) { gl = null; }
  if (!gl) return null;
  const VS = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  const FS = `precision highp float;
uniform vec2 R;uniform float T,A,uSpace,uAur,uSun,uDawn,uRays,uSea,uFount;uniform vec3 uTint;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
const mat2 M=mat2(1.6,1.2,-1.2,1.6);
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<6;i++){v+=a*noise(p);p=M*p;a*=.5;}return v;}
float fbmL(vec2 p){float v=0.,a=.5;for(int i=0;i<3;i++){v+=a*noise(p);p=M*p;a*=.5;}return v+.0625;}
vec3 stars(vec2 uv,float sc,float dens){
 vec2 g=uv*sc,id=floor(g),f=fract(g)-.5;float h=hash(id);
 if(h>dens)return vec3(0);
 vec2 o=vec2(hash(id+3.1),hash(id+7.7))-.5;float d=length(f-o*.7);
 float b=pow(hash(id+1.3),6.)*1.6+.15;
 float tw=.65+.35*sin(T*(.8+2.5*hash(id+5.))+h*60.);
 vec3 c=mix(vec3(.75,.85,1.),vec3(1.,.85,.7),hash(id+9.));
 return c*b*tw*(exp(-d*d*900.)+.25*exp(-d*d*90.));}
vec3 starfield(vec2 uv,float mw){
 return stars(uv,90.,.12+.25*mw)+stars(uv+7.3,180.,.10+.3*mw)*.7+stars(uv+2.1,40.,.05)*1.3;}
vec3 shoot(vec2 s,float seed){
 float P=4.5+seed*2.;float tt=T+seed*7.3;float k=floor(tt/P);float t=mod(tt,P);float D=1.1;
 if(t>D)return vec3(0);
 vec2 a=vec2((.25+.75*hash(vec2(k,seed+1.)))*A,.6+.35*hash(vec2(seed+2.,k)));
 vec2 dir=normalize(vec2(-1.,-.35-.45*hash(vec2(k+3.,seed))));
 float pr=t/D;vec2 head=a+dir*pr*.6;vec2 rel=s-head;
 float al=dot(rel,-dir),pe=dot(rel,vec2(-dir.y,dir.x));float len=.06+.14*pr;
 float fade=sin(pr*3.1416);
 float tail=step(0.,al)*step(al,len)*pow(1.-al/len,2.)*exp(-pe*pe/(.0000045+max(al,0.)*.00001));
 float hd=exp(-dot(rel,rel)*25000.)*2.+exp(-dot(rel,rel)*900.)*.25;
 return vec3(1.,.94,.85)*(tail*1.6+hd)*fade;}
vec3 night(vec2 uv,float milky){
 vec3 col=mix(vec3(.008,.01,.025),vec3(.02,.03,.07),uv.y);
 vec2 q=uv+vec2(T*.002,0.);
 float dl=dot(uv-vec2(A*.55,.5),normalize(vec2(1.,.55)));
 float band=exp(-dl*dl*9.)*milky;
 float n=fbm(q*3.),n2=fbm(q*7.+5.);
 col+=band*(vec3(.30,.28,.40)*n*n*1.3+vec3(.12,.08,.16)*n2);
 col*=1.-band*.55*smoothstep(.45,.75,fbm(q*5.+9.));
 float neb=fbm(q*1.4+vec2(T*.004,2.));col+=uTint*pow(neb,3.)*.55*milky;
 col+=starfield(uv,band);
 col+=shoot(uv,0.)+shoot(uv,1.)*.8;
 return col;}
float ridge(float x,float base,float amp,float seed){return base+amp*fbm(vec2(x*1.8+seed,seed))+amp*.25*noise(vec2(x*9.+seed,seed));}
float cloudAt(vec2 s,float hy,float cover,float spd,bool hi){
 float y=s.y-hy;if(y<.004)return 0.;
 float dep=1./(y+.12);
 vec2 p=vec2((s.x-A*.5)*dep*1.6,dep*2.6)+vec2(T*spd,T*spd*.15);
 float n=hi?fbm(p):fbmL(p);
 return smoothstep(cover,cover+.32,n)*smoothstep(0.,.07,y);}
vec3 sky(vec2 s,vec2 sun,float hy,vec3 top,vec3 hor,vec3 sunC,vec3 cLit,vec3 cDark,float cover,float shaftK,float spd){
 float y=clamp((s.y-hy)/(1.-hy),0.,1.);
 vec3 col=mix(hor,top,pow(y,.55));
 float ds=length(s-sun);
 col+=sunC*(exp(-ds*ds*900.)*4.+exp(-ds*7.)*.6+exp(-ds*2.5)*.15);
 float d=cloudAt(s,hy,cover,spd,true);
 if(d>0.){
  vec2 toS=normalize(sun-s);
  float d2=cloudAt(s+toS*.035,hy,cover,spd,true);
  float lit=clamp(.62-(d2-d)*3.2+(1.-d)*.25,0.,1.);
  vec3 cc=mix(cDark,cLit,lit);
  cc+=sunC*exp(-ds*3.)*(1.-d)*1.6;
  col=mix(col,cc,d);}
 vec2 st=(sun-s)/24.;vec2 p=s+st*hash(gl_FragCoord.xy);float acc=0.,w=1.;
 float base=0.;for(int i=0;i<24;i++){p+=st;float e=exp(-length(p-sun)*3.)*w;acc+=(1.-cloudAt(p,hy,cover,spd,false))*e;base+=e;w*=.96;}
 float sh=acc/max(base,1e-4);col+=sunC*pow(sh,4.)*exp(-ds*1.6)*shaftK*.3;
 return col;}
vec3 sea(vec2 s){
 float hy=.3;vec2 moon=vec2(A*.64,.74);vec3 c;
 if(s.y>hy){
  c=night(s,.45)*.85;
  c+=vec3(.06,.07,.13)*exp(-(s.y-hy)*7.);
  float dm=length(s-moon);
  float disk=smoothstep(.043,.039,dm);
  vec3 mc=vec3(.98,.95,.86)*(.82+.18*fbm((s-moon)*60.));
  c=mix(c,mc,disk);
  c+=vec3(.55,.6,.78)*(exp(-dm*9.)*.45+exp(-dm*2.5)*.12);
 }else{
  float d=hy-s.y;float dep=1./(d+.015);
  vec2 p=vec2((s.x-moon.x)*dep*.35,dep*1.2);
  float w=fbm(p*vec2(1.,2.5)+vec2(T*.05,T*.25));
  vec3 water=mix(vec3(.006,.012,.03),vec3(.03,.05,.09),w)*(1.-d*.8);
  float wid=.015+d*.55;float colm=exp(-pow((s.x-moon.x)/wid,2.));
  float gl=smoothstep(.62,.9,noise(p*vec2(5.,9.)+vec2(T*.3,T*1.4)))*1.4+smoothstep(.5,.8,w)*.4;
  c=water+vec3(.95,.92,.8)*colm*gl+vec3(.25,.3,.45)*colm*.12;
  c+=vec3(.06,.07,.13)*exp(-d*25.);
 }
 return c;}
vec3 fountain(vec2 s){
 vec3 c=mix(vec3(.008,.02,.035),vec3(.02,.05,.09),s.y)+starfield(s,0.)*.45;
 vec2 o=vec2(A*.5,.2);
 float ds=length((s-o)*vec2(1.,2.));
 c+=vec3(.15,.5,.7)*exp(-ds*5.)*.5;
 vec3 acc=vec3(0);
 for(int i=0;i<170;i++){
  float fi=float(i);float h=hash(vec2(fi,1.7));
  float tier=step(.55,h);
  float life=mix(1.6,1.1,tier);float t=mod(T+h*13.,life);
  float ang=(hash(vec2(fi,4.2))-.5)*mix(.5,1.5,tier);
  float sp=mix(1.25,.85,tier)*(.92+.08*hash(vec2(fi,8.1)));
  vec2 v=vec2(sin(ang),cos(ang))*sp;float g=1.7;
  vec2 pos=o+vec2(v.x*t,v.y*t-.5*g*t*t)*.62;
  if(pos.y<o.y-.01)continue;
  vec2 vel=vec2(v.x,v.y-g*t)*.62;
  vec2 a=pos-vel*.035,b=pos;vec2 pa=s-a,ba=b-a;float hh=clamp(dot(pa,ba)/max(dot(ba,ba),1e-6),0.,1.);
  float d=length(pa-ba*hh);
  float br=(1.-t/life*.6);
  acc+=br*(exp(-d*d*120000.)*.9+exp(-d*d*6000.)*.07);}
 c+=acc*vec3(.75,.95,1.);
 float jet=exp(-pow((s.x-o.x)*60.,2.))*smoothstep(o.y+.55,o.y,s.y)*step(o.y,s.y);
 c+=vec3(.7,.92,1.)*jet*(.5+.5*noise(vec2(s.y*40.-T*8.,1.)));
 if(s.y<o.y){
  float d=o.y-s.y;float dep=1./(d+.01);
  float r=fbm(vec2((s.x-o.x)*dep*.6+sin(length(s-o)*90.-T*4.)*.15,dep*1.5-T*.4));
  vec3 pool=mix(vec3(.01,.04,.06),vec3(.05,.16,.22),r)*(1.-d*2.);
  pool+=vec3(.4,.75,.9)*exp(-pow((s.x-o.x)/(.05+d*.9),2.))*smoothstep(.55,.85,r)*.8;
  c=pool;}
 return c;}
void main(){
 vec2 s=gl_FragCoord.xy/R.y;vec3 col=vec3(0);
 if(uSpace>.004)col+=uSpace*night(s,1.);
 if(uAur>.004){
  vec3 c=night(s,.35);
  vec3 ac=vec3(0);
  for(int i=0;i<4;i++){float fi=float(i);float x=s.x*1.1+fi*.37;
   float yc=.5+fi*.06+.07*sin(x*1.7+T*.12+fi*1.3)+.12*(fbm(vec2(x*1.2,T*.04+fi))-.5);
   float d=s.y-yc;
   float a=smoothstep(-.015,.01,d)*exp(-max(d,0.)*(5.+fi*2.));
   a*=.35+.65*fbm(vec2(x*30.,T*.25+fi*3.));
   a*=.6+.4*sin(x*3.+T*.2+fi);
   ac+=a*(1.-fi*.18)*mix(vec3(.15,1.,.45),vec3(.65,.25,1.),clamp(d*5.,0.,1.));}
  c+=ac*.9;
  float r1=ridge(s.x,.05,.16,4.),r2=ridge(s.x,.0,.12,9.);
  c=mix(c,vec3(.02,.04,.05)+ac*.05,smoothstep(r1+.002,r1-.002,s.y));
  c=mix(c,vec3(.005,.01,.012),smoothstep(r2+.002,r2-.002,s.y));
  col+=uAur*c;}
 if(uSun>.004){
  vec3 c=sky(s,vec2(A*.76,.80),-.35,vec3(.10,.26,.58),vec3(.85,.62,.42),vec3(1.,.85,.6),vec3(1.,.93,.82),vec3(.42,.42,.52),.5,2.2,.012);
  col+=uSun*c*.8;}
 if(uDawn>.004){
  float hy=.2;
  vec3 c=sky(s,vec2(A*.5,hy+.015),hy,vec3(.10,.09,.26),vec3(1.,.48,.28),vec3(1.,.72,.42),vec3(1.,.58,.45),vec3(.24,.14,.28),.5,1.4,.008);
  float r1=ridge(s.x,hy-.06,.1,2.),r2=ridge(s.x,.02,.12,6.);
  vec3 haze=vec3(.45,.2,.25);
  c=mix(c,mix(haze,vec3(.25,.12,.2),.3),smoothstep(r1+.002,r1-.002,s.y));
  c=mix(c,vec3(.06,.03,.07),smoothstep(r2+.002,r2-.002,s.y));
  col+=uDawn*c;}
 if(uSea>.004)col+=uSea*sea(s);
 if(uFount>.004)col+=uFount*fountain(s);
 if(uRays>.004){
  vec3 c=sky(s,vec2(A*.5,1.18),-.3,vec3(.03,.012,.025),vec3(.2,.06,.04),vec3(1.,.7,.36),vec3(.8,.45,.25),vec3(.06,.02,.03),.42,4.,.006);
  vec2 dp=s+vec2(sin(T*.05)*.05,-T*.006);
  c+=stars(dp,60.,.18)*vec3(1.,.8,.45)*1.5+stars(dp*.7+3.,30.,.1)*vec3(1.,.75,.4);
  col+=uRays*c;}
 col=(col*(2.51*col+.03))/(col*(2.43*col+.59)+.14);
 vec2 v=gl_FragCoord.xy/R-.5;col*=1.-.55*dot(v,v);
 col+=(hash(gl_FragCoord.xy+fract(T))-.5)/255.;
 gl_FragColor=vec4(clamp(col,0.,1.),1.);}`;
  const sh = (t, src) => { const o = gl.createShader(t); gl.shaderSource(o, src); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(o)); return null; } return o; };
  const v = sh(gl.VERTEX_SHADER, VS), f = sh(gl.FRAGMENT_SHADER, FS);
  const pr = v && f && gl.createProgram();
  if (pr) { gl.attachShader(pr, v); gl.attachShader(pr, f); gl.linkProgram(pr); }
  if (!pr || !gl.getProgramParameter(pr, gl.LINK_STATUS)) { const c = cv.cloneNode(); cv.replaceWith(c); cv = c; return null; }
  gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = {}; ['R', 'T', 'A', 'uSpace', 'uAur', 'uSun', 'uDawn', 'uRays', 'uSea', 'uFount', 'uTint'].forEach(n => U[n] = gl.getUniformLocation(pr, n));
  return { gl, U, scale: 1, slow: 0, last: 0 };
}
function frameGL(now) {
  const g = glBg, gl = g.gl, reduce = matchMedia('(prefers-reduced-motion:reduce)').matches;
  // render at a modest resolution (soft sky scales up nicely) and step down if the device struggles
  const cw = cv.clientWidth || 1, ch = cv.clientHeight || 1;
  const k = Math.min(devicePixelRatio, 1100 / cw) * g.scale;
  const W = Math.max(1, Math.round(cw * k)), H = Math.max(1, Math.round(ch * k));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  if (g.last) { const dt = now - g.last; g.slow = dt > 40 ? g.slow + 1 : Math.max(0, g.slow - 1); if (g.slow > 20 && g.scale > .45) { g.scale *= .8; g.slow = 0; } }
  g.last = now;
  const mix = reduce ? 1 : 1 - Math.exp(-Math.min(.25, (now - (g.prev || now)) / 1000) / .9); g.prev = now;
  for (const key in wgt) wgt[key] += ((SCENE[moodName] === key ? 1 : 0) - wgt[key]) * mix;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) cur[i][j] += (target[i][j] - cur[i][j]) * mix;
  gl.viewport(0, 0, W, H);
  gl.uniform2f(g.U.R, W, H); gl.uniform1f(g.U.T, reduce ? 20 : (now - t0) / 1000); gl.uniform1f(g.U.A, W / H);
  gl.uniform1f(g.U.uSpace, wgt.space); gl.uniform1f(g.U.uAur, wgt.aurora); gl.uniform1f(g.U.uSun, wgt.sun);
  gl.uniform1f(g.U.uDawn, wgt.dawn); gl.uniform1f(g.U.uRays, wgt.rays); gl.uniform1f(g.U.uSea, wgt.sea); gl.uniform1f(g.U.uFount, wgt.fountain);
  gl.uniform3f(g.U.uTint, ...cur[1].map(x => x / 255));
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  raf = requestAnimationFrame(frameGL);
}
const startBg = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(glBg ? frameGL : frame); };
const stopBg = () => cancelAnimationFrame(raf);

/* ================= start ================= */
$('#demoBanner').hidden = !!sb;
if (sb) sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT' || ev === 'TOKEN_REFRESHED') refreshAuth(); });
refreshAuth().then(loadSongs);
}
