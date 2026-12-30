'use strict';
const VERSION = 'english-listening-2';   // 앱을 새로 올릴 때 sw.js의 이름과 함께 올린다
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = t => { t = Math.max(0, Math.round(t)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
const today = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
const aud = $('#aud');

/* 펜슬로 길게 눌러도 글자가 선택되지 않게 한다. 글자를 넣는 칸(연결 주소)은 붙여넣어야 하므로 뺀다. */
const typing = el => !!el?.closest?.('input,textarea');
const unselect = () => { if (!typing(document.activeElement)) getSelection()?.removeAllRanges(); };
for (const t of ['selectstart', 'contextmenu', 'dragstart']) document.addEventListener(t, e => { if (!typing(e.target)) e.preventDefault(); }, true);
document.addEventListener('selectionchange', unselect);
document.addEventListener('pointerdown', unselect, true);

/* ---------- 저장: kv(설정과 기록), chapters(지문과 시간), audio(부분별 음성) ---------- */
const Store = (() => {
  const open = new Promise((ok, no) => {
    const r = indexedDB.open('english-listening', 1);
    r.onupgradeneeded = () => ['kv', 'chapters', 'audio'].forEach(n => r.result.createObjectStore(n));
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  const run = async (names, mode, f) => {
    const db = await open;
    return new Promise((ok, no) => {
      const t = db.transaction(names, mode), r = f(t);
      t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error || new Error('저장 실패'));
    });
  };
  const audioOf = key => IDBKeyRange.bound(key + 'p', key + 'p\uffff');
  return {
    get: k => run(['kv'], 'readonly', t => t.objectStore('kv').get(k)),
    set: (k, v) => run(['kv'], 'readwrite', t => t.objectStore('kv').put(v, k)),
    chapters: () => run(['chapters'], 'readonly', t => t.objectStore('chapters').getAll()),
    audio: id => run(['audio'], 'readonly', t => t.objectStore('audio').get(id)),
    // 지문과 음성을 한 번에 바꾼다. 중간에 실패하면 예전 자료가 그대로 남는다.
    put: (ch, sounds) => run(['chapters', 'audio'], 'readwrite', t => {
      const a = t.objectStore('audio'); a.delete(audioOf(ch.key));
      sounds.forEach(([id, buf]) => a.put(buf, id)); t.objectStore('chapters').put(ch, ch.key);
    }),
    drop: key => run(['chapters', 'audio'], 'readwrite', t => { t.objectStore('audio').delete(audioOf(key)); t.objectStore('chapters').delete(key); }),
  };
})();

const FRESH = () => ({ tol: 1, touch: false, rate: 1, fs: 22, hist: [], fix: {}, last: {} });
let ST = FRESH(), CH = [];
const save = () => Store.set('state', ST).catch(() => say('기록을 저장하지 못했습니다. 저장 공간을 확인해 주세요.'));
const say = t => { $('#say').textContent = t; };
const show = id => $$('.view').forEach(v => v.classList.toggle('on', '#' + v.id === id));

/* ---------- 속도와 설정 ---------- */
const SPEEDS = [0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3];
function setRate(r) {
  if (P.log.started && !P.done && P.log.rates.at(-1) !== r) P.log.rates.push(r);
  ST.rate = r; applyRate();
  $$('.speed').forEach(s => { s.value = String(r); });
}
function applyRate() { aud.defaultPlaybackRate = aud.playbackRate = ST.rate; aud.preservesPitch = aud.webkitPreservesPitch = true; }
$$('.speed').forEach(sel => {
  sel.innerHTML = SPEEDS.map(r => `<option value="${r}">${r}배</option>`).join('');
  sel.onchange = () => { setRate(+sel.value); save(); };
});
aud.addEventListener('loadedmetadata', applyRate);
$('#setTol').onchange = e => { ST.tol = +e.target.value; save(); };
$('#setTouch').onchange = e => { ST.touch = e.target.checked; save(); };

/* ---------- 첫 화면 ---------- */
function renderHome() {
  CH.sort((a, b) => a.book - b.book || a.n - b.n);
  let h = '', book = null;
  for (const c of CH) {
    if (c.book !== book) { book = c.book; h += `<h2 class="book">${c.book}권 · ${esc(c.bookTitle)}</h2>`; }
    h += `<div class="card"><b>${esc(c.title)}</b><div class="parts">` + c.parts.map(p =>
      `<button data-id="${esc(p.id)}">${esc(p.title)}<small>${fmt(p.len)}${ST.last[p.id] !== undefined ? ` · 지난번 ${+ST.last[p.id]}%` : ''}</small></button>`).join('') + '</div></div>';
  }
  $('#chapters').innerHTML = h || '<div class="card">아직 자료가 없습니다. 아래 "자료 불러오기"로 챕터 파일을 넣어 주세요.</div>';
  $('#hist').innerHTML = ST.hist.slice(-10).reverse().map(r => `<div>${esc(r.d)} · ${esc(r.t)} · 맞음 ${+r.ok}% · ${esc(r.u)}</div>`).join('') || '아직 기록이 없습니다.';
  $('#files').innerHTML = CH.map(c => `<div class="row between"><span>${c.book}권 ${c.n}장 <span class="mut">${(c.bytes / 1e6).toFixed(0)}MB</span></span><button data-drop="${esc(c.key)}">지우기</button></div>`).join('');
  $('#setTol').value = ST.tol; $('#setTouch').checked = ST.touch; setRate(ST.rate);
  space();
}
async function space() {
  try {
    const { usage } = await navigator.storage.estimate(), kept = await navigator.storage.persisted();
    $('#space').textContent = `이 기기에 쓰는 공간 약 ${(usage / 1e6).toFixed(0)}MB · 오래 보관 설정 ${kept ? '됨' : '안 됨(기기가 자료를 지우면 챕터 파일을 다시 넣어야 합니다)'}`;
  } catch { $('#space').textContent = ''; }
}
$('#chapters').onclick = e => { const b = e.target.closest('[data-id]'); if (b) openPart(b.dataset.id); };

// 화면 안에서 한 번 더 묻는다.
function ask(box, text, yes, act) {
  box.hidden = false;
  box.innerHTML = `${esc(text)}<br><button class="primary">${esc(yes)}</button><button>취소</button>`;
  const [y, n] = box.querySelectorAll('button');
  n.onclick = () => { box.hidden = true; }; y.onclick = () => { box.hidden = true; act(); };
}
$('#histClear').onclick = () => ask($('#histAsk'), "기록과 '지난번' 점수를 모두 지울까요?", '지우기', () => { ST.hist = []; ST.last = {}; save(); renderHome(); });
$('#files').onclick = e => {
  const key = e.target.dataset.drop; if (!key) return;
  const c = CH.find(x => x.key === key), row = e.target.closest('.row');
  if (row.nextElementSibling?.className === 'ask') return;
  const box = document.createElement('div'); box.className = 'ask'; row.after(box);
  ask(box, `${c.book}권 ${c.n}장 자료를 이 기기에서 지울까요? 점수 기록은 남습니다.`, '지우기', async () => {
    try { await Store.drop(key); CH = CH.filter(x => x.key !== key); say(`${c.book}권 ${c.n}장을 지웠습니다.`); } catch { say('지우지 못했습니다. 다시 해 보세요.'); }
    renderHome();
  });
};

/* ---------- 자료 불러오기 ---------- */
function toBuffer(b64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64).buffer;
  const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer;
}
const num = Number.isFinite;
function readChapter(d) {
  const whole = n => Number.isInteger(n) && n > 0;
  if (d?.kind !== 'english-listening-chapter' || !whole(d.book) || !whole(d.n) || !Array.isArray(d.parts) || !d.parts.length) throw new Error('형식');
  const key = `b${d.book}c${d.n}`, sounds = [];
  const parts = d.parts.map((p, i) => {
    if (!num(p.len) || !Array.isArray(p.sents) || !p.sents.length || !p.sents.every(s => typeof s.x === 'string' && num(s.a) && num(s.b))) throw new Error('형식');
    const id = `${key}p${i + 1}`; sounds.push([id, toBuffer(p.audio)]);
    // skip: 영화 장면이 끼어들거나 오래 쉬는 구간. 이때는 판정을 쉰다
    const skip = (Array.isArray(p.skip) ? p.skip : []).filter(q => Array.isArray(q) && q.length === 2 && q.every(num));
    return { id, title: String(p.title), len: p.len, skip, sents: p.sents.map(({ f, x, a, b }) => ({ f, x, a, b })) };
  });
  return [{ key, book: d.book, bookTitle: String(d.bookTitle), n: d.n, title: String(d.title), bytes: sounds.reduce((n, s) => n + s[1].byteLength, 0), parts }, sounds];
}
async function putFile(f) {
  const got = readChapter(JSON.parse(await f.text()));
  try { await Store.put(...got); } catch (e) { throw Sync.wrong('save', { cause: e }); }
  CH = CH.filter(c => c.key !== got[0].key).concat(got[0]);
  return got[0];
}
$('#pick').onclick = () => $('#file').click();
$('#file').onchange = async e => {
  const files = [...e.target.files], done = [], bad = []; e.target.value = '';
  if (!files.length) return;
  $('#pick').disabled = true; navigator.storage?.persist?.().catch(() => {});
  for (const f of files) {
    say(`${f.name} 넣는 중…`);
    try { const c = await putFile(f); done.push(`${c.book}권 ${c.n}장`); }
    catch (err) { bad.push(err.code === 'save' ? `${f.name}: 저장하지 못했습니다. 저장 공간을 확인해 주세요.` : `${f.name}: 챕터 파일이 아니거나 깨져 있습니다.`); }
  }
  $('#pick').disabled = false;
  renderHome(); say([done.length ? `${done.join(', ')}을 넣었습니다.` : '', ...bad].filter(Boolean).join(' ')); $('#vHome').scrollTop = 0;
};

/* ---------- 기록 백업 ---------- */
$('#backup').onclick = async () => {
  const file = new File([JSON.stringify({ kind: 'english-listening-backup', version: 1, at: Date.now(), state: ST })], `영어듣기_기록_${today()}.json`, { type: 'application/json' });
  // 아이패드에서는 공유 창의 "파일에 저장"을 쓰고, 안 되면 내려받는다.
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'), url = URL.createObjectURL(file);
  a.href = url; a.download = file.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
};
function readBackup(b) {
  const s = b?.state, obj = o => o && typeof o === 'object' && !Array.isArray(o);
  if (b?.kind !== 'english-listening-backup' || !num(b.at) || !obj(s) || !Array.isArray(s.hist) || !s.hist.every(obj) || !obj(s.fix) || !obj(s.last)) throw new Error('형식');
  const n = FRESH();
  return { ...n, hist: s.hist, fix: s.fix, last: s.last, touch: !!s.touch, tol: [0, 1, 2, 3].includes(s.tol) ? s.tol : n.tol, rate: SPEEDS.includes(s.rate) ? s.rate : n.rate, fs: num(s.fs) ? Math.min(40, Math.max(14, s.fs)) : n.fs };
}
$('#restore').onclick = () => $('#file2').click();
$('#file2').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  let b, s; try { b = JSON.parse(await f.text()); s = readBackup(b); } catch { say('백업 파일이 아니거나 깨져 있습니다. 기록은 그대로입니다.'); return; } finally { e.target.value = ''; }
  ask($('#histAsk'), `${new Date(b.at).toLocaleDateString('ko')} 백업으로 되살릴까요? 지금 기록과 설정은 백업한 때의 것으로 바뀝니다.`, '되살리기', () => { ST = s; save(); renderHome(); say('백업에서 되살렸습니다.'); });
};

/* ---------- 펜슬 테스트 ---------- */
{
  const c = $('#padTest'), x = c.getContext('2d'); let dn = false;
  const at = e => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const fit = () => { const r = c.getBoundingClientRect(); c.width = r.width * 2; c.height = r.height * 2; x.scale(2, 2); x.lineWidth = 3; x.strokeStyle = '#2f5fd0'; x.lineCap = 'round'; };
  $('#padClear').onclick = () => { fit(); $('#ptype').textContent = '없음'; $('#pnote').textContent = ''; };
  c.onpointerdown = e => {
    if (Math.abs(c.width - c.getBoundingClientRect().width * 2) > 2) fit();
    dn = true; c.setPointerCapture(e.pointerId); x.beginPath(); x.moveTo(...at(e));
    $('#ptype').textContent = e.pointerType;
    $('#pnote').textContent = { pen: '(펜슬로 인식됨)', touch: '(터치로 인식됨: 펜슬이 터치로 나오면 위의 손가락 긋기를 켜세요)' }[e.pointerType] || '';
  };
  c.onpointermove = e => { if (dn) { x.lineTo(...at(e)); x.stroke(); } };
  c.onpointerup = c.onpointercancel = () => { dn = false; };
}

/* ---------- 듣기 화면 ---------- */
const P = { part: null, S: [], spans: [], rects: [], stats: [], pen: { i: null, at: 0 }, log: { started: false, pauses: 0, rates: [1] }, timer: null, done: false, fix: false, pick: null, stopAt: null, quiet: false, back: 0, url: null, ended: false, full: false, far: 0, count: null };
const SC = $('#scroller'), CT = $('#content'), ink = $('#ink');

// 고친 시간은 자료의 시간이 그때와 같을 때만 쓴다(자료를 새로 만들면 문장 번호가 달라질 수 있다).
const sign = part => part.sents.length + ':' + part.sents.reduce((n, s) => n + s.a, 0).toFixed(1);
const fixes = part => { const f = ST.fix[part.id]; return f && f.sig === sign(part) ? f.t : {}; };
function sentsFor(part) {
  const fx = fixes(part), S = part.sents.map((s, i) => ({ ...s, a: num(fx[i]) ? fx[i] : s.a }));
  for (let i = 0; i < S.length - 1; i++) S[i].b = S[i + 1].a;   // 다음 문장 시작 = 이 문장 끝
  return S;
}
// 아이가 멈춘 것이 아닌 정지는 일시정지로 세지 않는다.
const hush = () => { if (!aud.paused) { P.quiet = true; aud.pause(); } };
const stopTimer = () => { clearInterval(P.timer); P.timer = null; };

async function openPart(id) {
  const part = CH.flatMap(c => c.parts.map(p => ({ ...p, book: c.book }))).find(p => p.id === id); if (!part) return;
  uncount(); hush(); stopTimer(); say('');
  aud.load();   // 사파리는 누른 순간에 한 번 불러 두어야 3초 뒤에 소리를 낼 수 있다
  Object.assign(P, { part, S: sentsFor(part), done: false, ended: false, full: false, far: 0, fix: false, pick: null, stopAt: null, pen: { i: null, at: 0 }, log: { started: false, pauses: 0, rates: [ST.rate] } });
  P.stats = P.S.map(() => ({ n: 0, ok: 0, late: 0, early: 0, far: 0, none: 0 }));
  ink.replaceChildren(); ink.classList.remove('faded'); stroke = null;
  $('#pTitle').textContent = `${part.book}권 ${part.title}`; $('#btnFix').classList.remove('on'); $('#fixBar').hidden = true;
  const box = $('#txt'); box.replaceChildren(); let pe = null;
  P.spans = P.S.map((s, i) => {
    if (s.f || !pe) { pe = document.createElement('p'); box.append(pe); }
    const sp = document.createElement('span'); sp.className = 's'; sp.dataset.i = i; sp.textContent = s.x + ' '; pe.append(sp); return sp;
  });
  show('#vPlay'); SC.scrollTop = 0; SC.classList.toggle('draw', ST.touch);
  $('#resBox').innerHTML = '<span class="mut">소리가 나오는 곳에 펜슬로 밑줄을 그으며 따라가 보세요. 화면은 손가락이나 ▲▼ 버튼으로 올리고 내려요. 다 들었으면 위의 ✔ 완료를 눌러요. 그러면 결과가 여기에 나와요.</span>';
  $('#pStat').textContent = '0:00 / ' + fmt(part.len);
  layout();
  const btn = $('#pPlay'); btn.hidden = false; btn.disabled = true; btn.classList.remove('playing'); btn.textContent = '소리 준비 중…';
  $('#pDone').disabled = false; $('#pDone').classList.remove('primary', 'pulse');
  try {
    const buf = await Store.audio(id); if (P.part !== part) return;
    if (!buf) throw new Error('음성 없음');
    if (P.url) URL.revokeObjectURL(P.url);
    aud.src = P.url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' })); aud.load(); applyRate();
    P.quiet = false; btn.disabled = false; label();
  } catch { if (P.part === part) btn.textContent = '소리를 불러오지 못했어요'; }
}

function layout() {
  CT.style.fontSize = ST.fs + 'px';
  ink.style.strokeWidth = Math.max(3, Math.round(ST.fs * 0.14));
  const r = CT.getBoundingClientRect(), lh = ST.fs * 2.5;
  // 밑줄은 글자 아래 빈칸에 그으므로 아래쪽을 더 넓게 잡는다.
  P.rects = P.spans.map(sp => [...sp.getClientRects()].map(q => {
    const gap = Math.max(0, lh - q.height);
    return { l: q.left - r.left - 6, r: q.right - r.left + 6, t: q.top - r.top - gap * 0.15, b: q.bottom - r.top + gap * 0.85 };
  }));
}
addEventListener('resize', () => { if ($('#vPlay').classList.contains('on')) layout(); });
const size = d => { ST.fs = Math.min(40, Math.max(14, ST.fs + d)); save(); layout(); };
$('#fsUp').onclick = () => size(2); $('#fsDn').onclick = () => size(-2);
const page = d => SC.scrollBy({ top: d * SC.clientHeight * 0.8, behavior: 'smooth' });
$('#pgUp').onclick = () => page(-1); $('#pgDn').onclick = () => page(1);

/* 펜슬. 책 전체 크기의 캔버스는 아이패드의 크기 제한에 걸릴 수 있어 SVG 선으로 그린다. */
let stroke = null;
const okInput = e => e.pointerType === 'pen' || (ST.touch && (e.pointerType === 'touch' || e.pointerType === 'mouse'));
const local = e => { const r = CT.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
function hit(x, y) { return P.rects.findIndex(rs => rs.some(q => x >= q.l && x <= q.r && y >= q.t && y <= q.b)); }
function penAt(q) { const i = hit(...q); if (i >= 0) P.pen = { i, at: performance.now() }; }
function begin(q) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  stroke = { id: stroke?.id, el, d: `M${q[0].toFixed(1)} ${q[1].toFixed(1)}l0 0` }; el.setAttribute('d', stroke.d); ink.append(el);
}
// 펜슬이 세로로 조금 움직여도 화면이 끌리지 않게 한다. 손가락 스크롤은 그대로 둔다.
CT.addEventListener('touchstart', e => { if (!P.done && !P.fix && [...e.changedTouches].some(t => t.touchType === 'stylus')) e.preventDefault(); }, { passive: false });
CT.addEventListener('pointerdown', e => {
  if (P.fix || P.done || !okInput(e) || stroke) return;
  e.preventDefault(); try { CT.setPointerCapture(e.pointerId); } catch { /* 없어도 그을 수 있다 */ }
  const q = local(e); begin(q); stroke.id = e.pointerId; penAt(q);
});
CT.addEventListener('pointermove', e => {
  if (!stroke || stroke.id !== e.pointerId) return; e.preventDefault();
  const evs = e.getCoalescedEvents?.() || [];
  for (const v of evs.length ? evs : [e]) { const q = local(v); if (stroke.cut) { stroke.cut = false; begin(q); } else stroke.d += `L${q[0].toFixed(1)} ${q[1].toFixed(1)}`; }
  stroke.el.setAttribute('d', stroke.d); penAt(local(e));
});
for (const n of ['pointerup', 'pointercancel']) CT.addEventListener(n, e => { if (stroke?.id === e.pointerId) stroke = null; });
SC.addEventListener('scroll', () => { if (stroke) stroke.cut = true; });   // 스크롤 중에는 선을 끊는다
CT.addEventListener('click', e => { if (P.fix || P.done) { const s = e.target.closest('.s'); if (s) pickSent(+s.dataset.i); } });

/* 재생 */
// 버튼 글자: 듣기 시작 → 3초 세기 → 듣는 중(초록) → 멈추면 이어 듣기 → 결과 뒤 다시 하기
function label() {
  const b = $('#pPlay'); if (P.count) return;
  const on = !aud.paused && !P.done && !P.fix;
  b.textContent = P.done ? '↻ 다시 하기' : on ? '🎧 듣는 중' : P.log.started ? '▶ 이어 듣기' : '▶ 듣기 시작';
  b.classList.toggle('playing', on);
}
function uncount() { if (!P.count) return; clearInterval(P.count); P.count = null; $('#cd').hidden = true; label(); }
$('#pPlay').onclick = () => {
  if (P.done) return openPart(P.part.id);
  if (P.count || !aud.paused || P.fix) return;
  let n = 3; const put = () => { $('#pPlay').textContent = n + '…'; $('#cd').textContent = n; };
  put(); $('#pPlay').classList.add('playing'); $('#cd').hidden = false;
  P.count = setInterval(() => {
    if (--n > 0) return put();
    uncount(); P.stopAt = null;
    aud.play().catch(e => { if (e.name === 'NotAllowedError') $('#resBox').innerHTML = '<b>소리가 나오지 않으면 ▶ 버튼을 한 번 더 눌러요.</b>'; });
  }, 1000);
};
$('#pPause').onclick = () => { uncount(); aud.pause(); };
$('#pBack10').onclick = () => {
  P.stopAt = null; aud.currentTime = Math.max(0, aud.currentTime - 10);
  if (P.ended && !P.done) { P.ended = false; $('#pPlay').disabled = false; }   // 끝까지 간 뒤에도 돌아가 더 들을 수 있다
};
$('#pDone').onclick = () => {
  uncount(); if (P.done || P.fix) return;
  if (P.stats.some(s => s.n)) return finish();
  $('#resBox').innerHTML = '<div><b>아직 들은 부분이 없어요.</b> <span class="mut">▶ 듣기 시작을 누르고 들은 뒤에 완료를 눌러요.</span></div>';
};
$('#pBack').onclick = () => { uncount(); hush(); stopTimer(); P.part = null; show('#vHome'); renderHome(); };
aud.addEventListener('play', () => {   // 이어폰이나 제어 센터로 시작해도 같다
  uncount(); if (P.part) label();
  if (!P.part || P.done || P.fix) return;
  if (!P.log.started) P.log = { started: true, pauses: 0, rates: [ST.rate] };
  P.timer ??= setInterval(tick, 200);
});
aud.addEventListener('timeupdate', () => {
  if (P.stopAt !== null && aud.currentTime >= P.stopAt) { P.stopAt = null; aud.pause(); }
  if (P.part) $('#pStat').textContent = fmt(aud.currentTime) + ' / ' + fmt(P.part.len);
});
aud.addEventListener('ended', () => { if (P.part && !P.fix && !P.done) reachedEnd(); });
aud.addEventListener('pause', () => {
  if (P.part && !$('#pPlay').disabled) label();
  if (P.quiet) { P.quiet = false; return; }
  if (P.part && P.log.started && !P.done && !P.fix && !aud.ended) P.log.pauses++;
});
const range = () => P.full ? '끝까지 들음' : `들은 곳 ${fmt(P.far)} / ${fmt(P.part.len)}`;
const usage = () => (P.log.pauses ? `일시정지 ${P.log.pauses}번` : '일시정지 없음') + ' · ' +
  (P.log.rates.length > 1 ? `속도 바꿈(${P.log.rates.map(r => r + '배').join(' → ')})` : `속도 그대로(${P.log.rates[0]}배)`);

function tick() {
  if (aud.paused || P.done || P.fix) return;
  const t = aud.currentTime; if (t >= P.S.at(-1).b - 0.05) return reachedEnd();
  P.far = Math.max(P.far, t);
  const e = P.S.findIndex(s => t >= s.a && t < s.b); if (e < 0) return;   // 제목을 읽는 동안은 세지 않는다
  if (P.part.skip?.some(q => t >= q[0] && t < q[1] + 1)) return;
  const st = P.stats[e]; st.n++;
  if (P.pen.i === null || performance.now() - P.pen.at >= 3000 / ST.rate) { st.none++; return; }
  const d = P.pen.i - e, off = Math.abs(d);
  st[off <= ST.tol ? 'ok' : off > ST.tol + 2 ? 'far' : d < 0 ? 'late' : 'early']++;
}
// 끝까지 가면 소리만 멈춘다. 결과는 아이가 완료를 눌러야 나온다.
function reachedEnd() {
  if (P.ended) return; P.ended = P.full = true; hush(); stopTimer(); label(); $('#pPlay').disabled = true;
  $('#pDone').classList.add('primary', 'pulse');
  $('#resBox').innerHTML = '<b>끝까지 들었어요! 위의 ✔ 완료를 누르면 결과가 나와요.</b>';
}
function finish() {
  P.done = true; $('#pDone').disabled = true; $('#pDone').classList.remove('primary', 'pulse'); stroke = null; ink.classList.add('faded'); aud.pause(); stopTimer();
  let okN = 0, tot = 0;
  P.stats.forEach((s, i) => {
    if (!s.n) return; tot++;
    const c = s.ok / s.n >= 0.6 ? 'ok' : s.none / s.n >= 0.5 ? 'miss' : ['late', 'early', 'far', 'none'].reduce((a, k) => s[k] > s[a] ? k : a).replace('none', 'miss');
    if (c === 'ok') okN++; P.spans[i].className = 's ' + c;
  });
  const pct = tot ? Math.round(okN / tot * 100) : 0;
  const msg = pct >= 80 ? '아주 잘 따라갔어요!' : pct >= 50 ? '절반 넘게 따라갔어요.' : '다시 한번 도전해 봐요.';
  $('#resBox').innerHTML = `<div class="grow"><b>맞음 ${pct}%</b> (${okN}/${tot}문장) · ${msg}
    <div class="legend"><span class="s ok">맞음</span><span class="s late">조금 늦거나 앞섬</span><span class="s far">엉뚱한 곳</span><span class="s miss">펜슬 없음</span></div>
    <div>${range()} · ${usage()}</div><div class="mut">문장을 누르면 그 부분 소리를 다시 들을 수 있어요.</div></div>
    <div class="dad">오늘도 잘했어.<div>- 사랑하는 아빠가 -</div></div>`;
  $('#pPlay').disabled = false; label();
  ST.last[P.part.id] = pct; ST.hist.push({ d: today(), t: $('#pTitle').textContent, ok: pct, u: range() + ' · ' + usage() }); ST.hist = ST.hist.slice(-80); save();
}

/* 문장 다시 듣기, 부모용 시간 고치기 */
function pickSent(i) {
  P.spans[P.pick]?.classList.remove('pick'); P.pick = i; P.spans[i].classList.add('pick'); playSent();
  if (P.fix) $('#fixInfo').textContent = `${i + 1}번째 문장 · 시작 ${P.S[i].a.toFixed(1)}초`;
}
function playSent() { if (P.pick === null) return; const s = P.S[P.pick]; aud.currentTime = s.a; P.stopAt = s.b; aud.play().catch(() => {}); }
$('#btnFix').onclick = () => {
  uncount(); hush(); P.stopAt = null; P.fix = !P.fix;
  if (P.fix) P.back = aud.currentTime; else if (!P.done) aud.currentTime = P.back;   // 듣던 자리로 돌아간다
  P.spans[P.pick]?.classList.remove('pick'); P.pick = null;
  label(); $('#pPlay').hidden = $('#pDone').hidden = P.fix; $('#btnFix').classList.toggle('on', P.fix); $('#fixBar').hidden = !P.fix;
  $('#fixInfo').textContent = '문장을 누르면 그 문장 소리가 나옵니다. 시작이 어긋나면 버튼으로 옮기세요.';
};
function nudge(d) {
  const i = P.pick; if (i === null) return;
  const lo = i ? P.S[i - 1].a + 0.2 : 0, hi = P.S[i].b - 0.2;
  P.S[i].a = +Math.max(lo, Math.min(hi, P.S[i].a + d)).toFixed(2); if (i) P.S[i - 1].b = P.S[i].a;
  ST.fix[P.part.id] = { sig: sign(P.part), t: { ...fixes(P.part), [i]: P.S[i].a } }; save(); pickSent(i);
}
$('#fixM').onclick = () => nudge(-0.3); $('#fixP').onclick = () => nudge(0.3); $('#fixPlay').onclick = playSent;
$('#fixReset').onclick = () => { hush(); delete ST.fix[P.part.id]; save(); P.S = sentsFor(P.part); $('#fixInfo').textContent = '이 부분의 고친 시간을 처음 상태로 되돌렸습니다.'; };

/* ---------- 시작 ---------- */
(async () => {
  $('#ver').textContent = '앱 버전 ' + VERSION.split('-').pop();
  try { ST = { ...ST, ...await Store.get('state') }; CH = await Store.chapters(); renderHome();
    // 책 자료는 공유폴더에 있는 장만 받는다. 기기에서 지운 장은 "지금 확인하기"를 눌러야 다시 받는다.
    Sync.start({ name: 'english-listening', files: Array.from({ length: 18 }, (_, i) => `2권_${i + 1}장.json`), calm: () => $('#vHome').classList.contains('on') && !$('#pick').disabled, say, have: n => CH.some(c => `${c.book}권_${c.n}장.json` === n), put: async f => { navigator.storage?.persist?.().catch(() => {}); await putFile(f); renderHome(); } });
    $('#syncline').innerHTML = Sync.line(); $('#syncmenu').innerHTML = Sync.menu(); }
  catch (e) { console.error(e); $('#chapters').innerHTML = '<div class="card">저장된 자료를 열지 못했어요. 앱을 닫았다가 다시 열어 주세요.</div>'; }
  if (isSecureContext) navigator.serviceWorker?.register('sw.js').catch(() => {});
})();
