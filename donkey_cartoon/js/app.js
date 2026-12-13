/* THE DONKEY APOCALYPSE — scene driver. Audio drives animation (mouth = voice RMS, shake/ears = bray RMS). */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const CUES = window.CUES.cues, TOTAL = window.CUES.total_s;
const rnd = (a, b) => a + Math.random() * (b - a), pick = a => a[(Math.random() * a.length) | 0];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x)), lerp = (a, b, k) => a + (b - a) * k;
const strip = s => s.replace(/[ً-ْٰ]/g, '');
const T_FIN = (CUES.find(c => c.seg === 'END') || { t: TOTAL - 12 }).t;   // finale begins
const T_STOP = TOTAL - 1.2;                                                  // sudden stop

// ---------------------------------------------------------------- timeline built from cue sheet
const WORDS = [], EVENTS = [], SEGS = [];
CUES.forEach(c => {
  if (c.kind === 'voice') {
    const ws = c.text.split(/\s+/).filter(Boolean), len = ws.map(w => strip(w).length + 1), sum = len.reduce((a, b) => a + b, 0);
    SEGS.push({ t: c.t, end: c.t + c.dur, seg: c.seg, text: c.text });
    let acc = 0;
    ws.forEach((w, i) => { WORDS.push({ t: c.t + c.dur * 0.97 * acc / sum, w, seg: c.seg, last: i === ws.length - 1 }); acc += len[i]; });
  } else EVENTS.push({ t: c.t, kind: c.kind, seg: c.seg });
});
WORDS.sort((a, b) => a.t - b.t); EVENTS.sort((a, b) => a.t - b.t);

const ERRORS = ['خطأ في النطق!', 'اللسان لا يستجيب', 'فشل تحميل الفصحى', 'المعالج فقد صوابه', 'جارٍ إعادة تشغيل الحمار...', 'سيبويه غير متاح حالياً', 'مزوّد الطاقة قدّم استقالته', 'المذربورد في حالة تأمل فلسفي', 'تعذّر العثور على الحرف «ض»', 'الفحص يطلب فحصاً آخر', 'الحافر غير متصل بالفم', 'ذاكرة الحمار ممتلئة (منذ 1914)'];
const TECH = ['CPU', 'RAM', 'PSU', 'MOTHERBOARD', '5VSB', 'PS_ON#', 'BIST', 'OptiPlex 7010', 'SATA', 'BIOS'];
const MON = ['> BOOT: FAILED', '> PSU: ???', '> 5VSB: ... ', '> PS_ON#: ...', '> أين الفصحى؟', '> FAN: ∞ RPM', '> DONKEY.EXE ✕', '> يعمل عند المصلّح!', '> لا يعمل في البيت!'];
const BSOD_MSGS = ['واجهت الفصحى مشكلة وتحتاج إلى إعادة تشغيل الحمار.', 'المعالج فقد صوابه. جارٍ جمع معلومات الخطأ...', 'خطأ فادح: اللسان لا يستجيب'];

// ---------------------------------------------------------------- elements
const stage = $('stage'), layer = $('layer'), cv = $('fx'), g = cv.getContext('2d'), bubble = $('bubble'), flash = $('flash');
const el = {}; ['head', 'jaw', 'cavity', 'tongue', 'earL', 'earR', 'pupL', 'pupR', 'eyeL', 'eyeR', 'browL', 'browR', 'lidL', 'armL', 'armR', 'legFL', 'legFR', 'legBL', 'legBR', 'tail', 'dRoot', 'body', 'drool', 'wallfan', 'pcfanblades', 'lamp1', 'lamp2', 'beam1', 'beam2', 'pcled', 'pcsmoke', 'mtext', 'mscreen', 'teethU'].forEach(k => el[k] = $(k));
let W = 0, H = 0, DPR = 1;
function resize() { DPR = Math.min(1.5, devicePixelRatio || 1); W = innerWidth; H = innerHeight; cv.width = W * DPR; cv.height = H * DPR; g.setTransform(DPR, 0, 0, DPR, 0, 0); }
addEventListener('resize', resize); resize();
const calm = () => document.body.classList.contains('calm');

// ---------------------------------------------------------------- audio engine
let ctx = null, master, buffers = null, srcs = [], an = {}, t0 = 0, playing = false, started = false, muted = false;
const b64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
async function initAudio() {
  if (ctx) return;
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  master = ctx.createGain(); master.gain.value = +$('vol').value; master.connect(ctx.destination);
  const names = ['voice', 'bray', 'fx']; buffers = {};
  await Promise.all(names.map(async n => buffers[n] = await ctx.decodeAudioData(b64(window.AUDIO_B64[n]))));
  names.forEach(n => { const a = ctx.createAnalyser(); a.fftSize = 1024; an[n] = { a, d: new Float32Array(1024) }; });
}
function level(n) { const o = an[n]; if (!o) return 0; o.a.getFloatTimeDomainData(o.d); let s = 0; for (let i = 0; i < o.d.length; i++) s += o.d[i] * o.d[i]; return Math.sqrt(s / o.d.length); }
function startSources(off) {
  srcs.forEach(s => { try { s.stop(); } catch (e) {} }); srcs = [];
  ['voice', 'bray', 'fx'].forEach(n => {
    const s = ctx.createBufferSource(); s.buffer = buffers[n]; s.connect(an[n].a); an[n].a.connect(master); s.start(0, off); srcs.push(s);
  });
  master.gain.cancelScheduledValues(ctx.currentTime); master.gain.setValueAtTime(muted ? 0 : +$('vol').value, ctx.currentTime);
  t0 = ctx.currentTime - off;
}
const now = () => ctx ? ctx.currentTime - t0 : 0;

// ---------------------------------------------------------------- state
let wi = 0, ei = 0, si = -1, dead = false, lastT = 0;
const S = { mouth: 0, br: 0, brPrev: 0, hoofPrev: 0, hop: 0, hopV: 0, bend: 0, bendT: 0, nextBend: 1, expr: 0, nextExpr: 0, browA: 0, browB: 0, lid: .35, nextBlink: 2, blink: 0, tapL: 0, tapR: 0, shake: 0, nextErr: 0, nextSym: 0, nextWire: 0, nextArc: 0, nextTech: 0, bsodUntil: 0, monT: 0, ge: 0 };
const parts = [], wires = [], arcs = [], pows = [];

function resetRun(off) {
  wi = WORDS.findIndex(w => w.t >= off); if (wi < 0) wi = WORDS.length; ei = EVENTS.findIndex(e => e.t >= off); if (ei < 0) ei = EVENTS.length;
  si = -1; dead = false; layer.innerHTML = ''; parts.length = wires.length = arcs.length = pows.length = 0;
  $('final').style.display = 'none'; $('bsod').style.display = 'none'; bubble.style.opacity = 0; $('caption').textContent = '';
  Object.assign(S, { mouth: 0, hop: 0, hopV: 0, bend: 0, bsodUntil: 0 });
}
async function begin(off = 0) {
  await initAudio(); await ctx.resume(); resetRun(off); startSources(off); playing = true; started = true; $('start').style.display = 'none'; $('bPlay').textContent = '⏸';
}
$('startBtn').onclick = async () => { $('startBtn').disabled = true; $('loadState').textContent = 'جارٍ فكّ ترميز الصوت…'; try { await begin(0); } catch (e) { $('loadState').textContent = 'تعذّر تشغيل الصوت: ' + e.message; $('startBtn').disabled = false; } };
$('bPlay').onclick = async () => { if (!started) return; if (playing) { await ctx.suspend(); playing = false; $('bPlay').textContent = '▶'; } else { await ctx.resume(); playing = true; $('bPlay').textContent = '⏸'; } };
$('bRestart').onclick = async () => { if (!started) return $('startBtn').click(); await begin(0); };
$('bMute').onclick = () => { muted = !muted; $('bMute').textContent = muted ? '🔇' : '🔊'; if (ctx) master.gain.value = muted ? 0 : +$('vol').value; };
$('vol').oninput = () => { if (ctx && !muted) master.gain.value = +$('vol').value; };
$('cCap').onchange = () => { $('caption').style.display = $('cCap').checked ? '' : 'none'; };
$('cCalm').onchange = () => document.body.classList.toggle('calm', $('cCalm').checked);
$('startBtn').disabled = false; $('loadState').textContent = 'جاهز.';
window.__seek = async s => begin(s);                       // used by the automated browser test

// ---------------------------------------------------------------- spawners
const headPos = () => { const r = $('head').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * .68, top: r.top }; };
function cap() { while (layer.children.length > (W < 700 ? 34 : 70)) layer.removeChild(layer.firstChild); }
function fly(text, cls, I, origin) {
  const p = origin || headPos(), d = document.createElement('div'); d.className = 'fw ' + (cls || ''); d.textContent = text;
  const ang = rnd(-Math.PI, 0) , dist = rnd(.18, .42 + .25 * I) * Math.min(W, H * 1.6);
  d.style.left = p.x + 'px'; d.style.top = p.y + 'px';
  d.style.setProperty('--dx', Math.cos(ang) * dist * 1.25 + 'px'); d.style.setProperty('--dy', Math.sin(ang) * dist * .9 + 'px');
  d.style.setProperty('--r', rnd(-200, 200) + 'deg'); d.style.setProperty('--d', rnd(1.8, 3.0) + 's');
  layer.appendChild(d); cap(); setTimeout(() => d.remove(), 3200);
}
function say(w, I) {
  const hard = /ذر|ض|ظ|ع|غ/.test(w.w) || w.w.length > 7;
  if (w.seg === '10' || Math.random() < .14 + .25 * I) { [...strip(w.w)].forEach((ch, i) => setTimeout(() => fly(ch, 'let', I), i * 40)); }
  else fly(w.w, '', I);
  bubble.textContent = strip(w.w); const p = headPos(); bubble.style.left = p.x + 'px'; bubble.style.top = (p.top - 6) + 'px';
  bubble.style.opacity = 1; bubble.style.transform = `translate(-50%,-100%) rotate(${rnd(-8, 8)}deg) scale(${hard ? 1.35 : 1})`;
  clearTimeout(say.t); say.t = setTimeout(() => bubble.style.opacity = 0, 650);
  if (hard) S.shake = Math.max(S.shake, .35);
}
function errWin(I, kind) {
  if (W < 700 && layer.querySelectorAll('.win').length > 3) return;
  const d = document.createElement('div'); d.className = 'win' + (Math.random() < .35 && !calm() ? ' glitch' : '');
  const left = Math.random() < .5 ? rnd(1, 20) : rnd(60, 80);
  d.style.left = left + '%'; d.style.top = rnd(6, 66) + '%';
  const msg = pick(ERRORS), bar = kind === 'load' ? '<div class="pb"><i></i></div>' : '';
  d.innerHTML = `<div class="tb"><span>${kind === 'load' ? 'جارٍ التحميل…' : 'خطأ'}</span><b>✕</b></div><div class="bd"><div class="ic">${kind === 'load' ? '⏳' : pick(['⚠️', '❌', '🛑'])}</div><div>${kind === 'load' ? 'تحميل الفصحى… ' + ((Math.random() * 99) | 0) + '%<br>لا ينتهي' : msg}${bar}</div></div>`;
  layer.appendChild(d); cap(); setTimeout(() => d.remove(), rnd(2000, 3800));
}
function boom(x, y, txt, I) {
  pows.push({ x, y, life: 0, max: .55, txt: txt || pick(['بوم!', 'كراااش!', 'زززت!', 'POW!']), r: rnd(80, 150) + 100 * I, rot: rnd(-.4, .4), col: pick(['#ffe14a', '#ff7a2e', '#ff4d5e']) });
  for (let i = 0; i < 26; i++) { const a = rnd(0, 6.28), v = rnd(120, 520); parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 100, life: 0, max: rnd(.4, 1), c: pick(['#ffe14a', '#ff9d2e', '#fff', '#7dd3ff']), s: rnd(3, 8) }); }
}
function wire(I) {
  const p = headPos(), a = rnd(-Math.PI, 0);
  wires.push({ x: p.x, y: p.y, ex: p.x, ey: p.y, vx: Math.cos(a) * rnd(300, 700), vy: Math.sin(a) * rnd(300, 700), ph: rnd(0, 6), life: 0, max: rnd(1.4, 2.6), c: pick(['#e6a800', '#d33', '#3a8bd6', '#4c4', '#ddd']) });
}
function arc(I) { const p = { x: W * (.18 + .1 * Math.random()), y: H * rnd(.42, .7) }; arcs.push({ x: p.x, y: p.y, life: 0, max: rnd(.12, .3), tx: rnd(W * .15, W * .85), ty: rnd(H * .2, H * .75) }); }
function showBSOD(ms) {
  const b = $('bsod'); $('bsodMsg').textContent = pick(BSOD_MSGS); b.style.display = 'flex'; S.bsodUntil = now() + (calm() ? ms / 2000 : ms / 1000); S.bsodStart = now();
}

// ---------------------------------------------------------------- per-frame
function setT(e, str) { e.setAttribute('transform', str); }
function frame() {
  requestAnimationFrame(frame);
  if (!started) { idle(); return; }
  const t = now(), dt = clamp(t - lastT, 0, .1); lastT = t;
  if (!playing || dead) { if (playing && dead) draw(dt); return; }
  const I = t >= T_FIN ? 1 : Math.pow(clamp(t / T_FIN, 0, 1), 1.35), fin = t >= T_FIN;
  // audio levels
  const lv = level('voice'), lb = level('bray'), lf = level('fx');
  S.mouth = lerp(S.mouth, clamp(lv * 10, 0, 1), .55);
  S.br = lerp(S.br, clamp(lb * 7, 0, 1), .4);
  const brayOn = lb > .035;
  if (brayOn && !S.brPrev) { const p = headPos(); boom(p.x + rnd(-120, 120), p.y - rnd(0, 140), null, I); if (!calm()) { flash.style.transition = 'none'; flash.style.opacity = .55; requestAnimationFrame(() => { flash.style.transition = 'opacity .35s'; flash.style.opacity = 0; }); } S.hopV = -420; fly(pick(['!!!', '؟!', '؟؟', '!']), 'sym', I); }
  S.brPrev = brayOn;
  if (lf > .05 && S.hoofPrev <= .05) { if (Math.random() < .5) S.tapL = 1; else S.tapR = 1; const p = headPos(); for (let i = 0; i < 6; i++) parts.push({ x: p.x + rnd(-200, 200), y: H * .9, vx: rnd(-120, 120), vy: rnd(-260, -80), life: 0, max: .5, c: '#c9b79c', s: rnd(3, 6) }); }
  S.hoofPrev = lf;
  // timeline events
  while (wi < WORDS.length && WORDS[wi].t <= t) { say(WORDS[wi], I); wi++; }
  while (ei < EVENTS.length && EVENTS[ei].t <= t) { const e = EVENTS[ei++]; if (e.kind === 'static') { showBSOD(900); } if (e.kind === 'whistle') { for (let k = 0; k < 4; k++) wire(I); } if (e.kind === 'finale_bray_chaos') showBSOD(1000); }
  const seg = SEGS.findIndex(s => t >= s.t && t < s.end + .4);
  if (seg !== si) { si = seg; $('caption').textContent = seg >= 0 ? strip(SEGS[seg].text) : ''; if (seg >= 0 && (SEGS[seg].seg === '09' || SEGS[seg].seg === '10') ) showBSOD(1100); }
  // chaos spawners (ramp with I)
  const spawn = (key, rate, fn) => { if (t >= S[key]) { fn(); S[key] = t + rnd(.6, 1.4) / Math.max(.05, rate); } };
  const mult = calm() ? .4 : 1;
  if (t > 3) spawn('nextErr', (.25 + 2.6 * I * I + (fin ? 3 : 0)) * mult, () => errWin(I, Math.random() < .3 ? 'load' : 'err'));
  if (t > 6) spawn('nextSym', (.3 + 2 * I) * mult, () => fly(pick(['!', '؟', '?!', '!!', '؟!', '‽']), 'sym', I));
  if (t > 8) spawn('nextTech', (.25 + 1.8 * I) * mult, () => fly(pick(TECH), 'tech', I));
  if (t > 5) spawn('nextWire', (.15 + 1.3 * I) * mult, () => wire(I));
  if (t > 10) spawn('nextArc', (.2 + 2 * I) * mult, () => arc(I));
  if (t > 12 && Math.random() < .004 + .02 * I) { const p = headPos(); bubble.textContent = pick(['خطأ في النطق!', 'اللسان لا يستجيب']); bubble.style.left = p.x + 'px'; bubble.style.top = (p.top - 6) + 'px'; bubble.style.opacity = 1; setTimeout(() => { bubble.style.opacity = 0; boom(p.x, p.top - 40, 'طَخ!', I); }, 600); }
  if (S.bsodUntil && t > S.bsodUntil) { $('bsod').style.display = 'none'; S.bsodUntil = 0; }
  else if (S.bsodUntil) $('bsodPct').textContent = Math.min(100, ((t - S.bsodStart) * 100 / Math.max(.5, S.bsodUntil - S.bsodStart)) | 0) + '% اكتمل';

  animate(t, dt, I, fin);
  draw(dt);
  $('progBar').style.width = clamp(t / TOTAL * 100, 0, 100) + '%'; $('time').textContent = Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  if (t >= T_STOP) stopAll();
}
function idle() { const t = performance.now() / 1000; setT(el.earL, `translate(-85 -90) rotate(${Math.sin(t * 3) * 6})`); setT(el.earR, `translate(85 -90) rotate(${Math.sin(t * 4 + 1) * 8})`); el.pupL.setAttribute('transform', `translate(${Math.cos(t) * 12} ${Math.sin(t * 1.3) * 8})`); el.pupR.setAttribute('transform', `translate(${-Math.cos(t * 1.4) * 8} ${Math.sin(t * .8) * 8})`); setT(el.lidL, `translate(0 ${-44 + 16})`); }

function animate(t, dt, I, fin) {
  const m = S.mouth, br = S.br, R = calm() ? .35 : 1;
  // expression
  if (t > S.nextExpr) { S.expr = (Math.random() * 3) | 0; if (I > .6 && Math.random() < .5) S.expr = 2; S.nextExpr = t + rnd(1.2, 2.8); }
  const tb = S.expr === 0 ? [-10, -10, -8] : S.expr === 1 ? [-24, 14, 12] : [-34, -34, 0];       // brow y L, y R, tilt
  S.browA = lerp(S.browA, tb[0], .15); S.browB = lerp(S.browB, tb[1], .15);
  setT(el.browL, `translate(0 ${S.browA - 6}) rotate(${S.expr === 0 ? -9 : S.expr === 1 ? 8 : -3} 0 -60)`); setT(el.browR, `translate(0 ${S.browB - 6}) rotate(${S.expr === 0 ? 10 : S.expr === 1 ? -14 : 3} 0 -45)`);
  // eyes: independent, opposite in finale
  const fx = fin ? 1 : I * .6;
  const lx = Math.cos(t * 1.7) * 16 + fx * 14 * Math.sign(Math.sin(t * 9)), ly = Math.sin(t * 2.3) * 12;
  const rx = Math.cos(t * 1.1 + 2) * 10 * (fin ? -1 : 1) - (fin ? lx * .8 : 0) , ry = Math.sin(t * 3.1) * 9;
  el.pupL.setAttribute('transform', `translate(${lx} ${ly})`); el.pupR.setAttribute('transform', `translate(${fin ? -lx : rx} ${fin ? ly * -1 : ry})`);
  const sh = S.expr === 2 || br > .3 ? 1.15 + .12 * Math.sin(t * 30) * br : 1;
  setT(el.eyeL, `translate(-58 -40) scale(${sh})`); setT(el.eyeR, `translate(62 -34) scale(${1 + (sh - 1) * 1.4 - (S.expr === 1 ? .1 : 0)})`);
  if (t > S.nextBlink) { S.blink = 1; S.nextBlink = t + rnd(1, 4); } S.blink = Math.max(0, S.blink - dt * 6);
  S.lid = lerp(S.lid, S.expr === 2 ? 0 : .38, .1);
  setT(el.lidL, `translate(0 ${-44 + 44 * Math.min(1.2, S.lid + S.blink * 1.1)})`);
  // ears: independent random + bray flail
  const ea = Math.sin(t * 7.3) * 10 + Math.sin(t * 17) * 5 * I + br * Math.sin(t * 40) * 35 * R + (fin ? Math.sin(t * 55) * 18 : 0) + Math.sin(t * .9) * 8;
  const eb = Math.sin(t * 5.1 + 1) * 12 + Math.sin(t * 23) * 6 * I - br * Math.sin(t * 36) * 38 * R + (fin ? Math.sin(t * 61) * 20 : 0) + 6;
  setT(el.earL, `translate(-85 -90) rotate(${ea})`); setT(el.earR, `translate(85 -90) rotate(${eb})`);
  // neck bend / head
  if (t > S.nextBend) { S.bendT = rnd(-22, 22) * (.5 + I); S.nextBend = t + rnd(1.5, 4); setTimeout(() => S.bendT = 0, 450); }
  S.bend = lerp(S.bend, S.bendT, .18);
  const lift = Math.max(br, fin && S.br > .1 ? 1 : 0);
  const hx = Math.sin(t * 3.1) * 6 * I + (m * Math.sin(t * 38) * 5 * R), hy = -lift * 60 - m * 8 + Math.sin(t * 2) * 4 + (m > .6 ? Math.sin(t * 50) * 3 * R : 0);
  setT(el.head, `translate(${400 + hx} ${250 + hy}) rotate(${S.bend + (S.expr === 1 ? 7 : 0) - lift * 12 + Math.sin(t * 4.2) * 3} 0 140) scale(${1 + lift * .08})`);
  // mouth: jaw + cavity + wobble
  const open = clamp(m * 1.15 + lift * .9 + (fin ? .15 * Math.sin(t * 20) : 0), 0, 1), h = open * 74;
  setT(el.jaw, `translate(${Math.sin(t * 13) * 4 * m} ${h}) rotate(${Math.sin(t * 17) * 5 * m} 0 108)`);
  el.cavity.setAttribute('cy', 100 + h / 2); el.cavity.setAttribute('ry', 4 + h / 2); el.cavity.setAttribute('rx', 84 - open * 8);
  setT(el.tongue, `translate(${Math.sin(t * 21) * 14 * m} ${-open * 6})`);
  el.drool.setAttribute('opacity', clamp(I * 1.2 - .3, 0, 1) * (.4 + .6 * open));
  // body: hop, shake, tail, hooves
  S.hopV += 1500 * dt; S.hop += S.hopV * dt; if (S.hop > 0) { S.hop = 0; S.hopV = 0; }
  if (Math.random() < .004 + .006 * I) S.hopV = -rnd(160, 300);
  setT(el.dRoot, `translate(${Math.sin(t * 31) * br * 7 * R} ${S.hop * .12 * (1 + .6 * I)}) rotate(${Math.sin(t * 2.5) * 1.2 + br * Math.sin(t * 45) * 3 * R} 400 600)`);
  setT(el.tail, `translate(205 470) rotate(${Math.sin(t * 9) * 18 + I * Math.sin(t * 20) * 14})`);
  const gest = (side) => clamp(.25 + m * (.9 + .4 * Math.sin(t * 11 + side * 2)) + (side ? S.tapR : S.tapL) * .8 + Math.sin(t * 2.2 + side * 3) * .15, 0, 1.25);
  setT(el.armL, `translate(300 420) rotate(${-(8 + 70 * gest(0))})`); setT(el.armR, `translate(480 420) rotate(${8 + 70 * gest(1)})`);
  S.tapL = Math.max(0, S.tapL - dt * 4); S.tapR = Math.max(0, S.tapR - dt * 4);
  setT(el.legFL, `translate(0 ${-S.tapL * 14})`); setT(el.legFR, `translate(0 ${-S.tapR * 14})`);
  setT(el.legBL, `translate(0 ${Math.max(0, Math.sin(t * 12)) * -6 * m})`); setT(el.legBR, `translate(0 ${Math.max(0, Math.sin(t * 12 + 3)) * -6 * m})`);
  // screen shake on bray / hard words (decays)
  S.shake = Math.max(S.shake - dt * 2.5, br);
  const sk = S.shake * 14 * R + (fin ? 6 * R : 0); stage.style.transform = sk > .5 ? `translate(${rnd(-sk, sk)}px,${rnd(-sk, sk)}px) rotate(${rnd(-sk, sk) * .05}deg)` : '';
  // lab: fan, lamps, pc, monitor
  el.wallfan.setAttribute('transform', `rotate(${(t * (200 + 2400 * I * I + (fin ? 1800 : 0))) % 360})`);
  el.pcfanblades.setAttribute('transform', `rotate(${(t * (400 + 3000 * I)) % 360})`);
  const bl = Math.sin(t * (calm() ? 3 : 4 + 14 * I)) > 0;
  el.lamp1.setAttribute('opacity', bl ? 1 : .15); el.lamp2.setAttribute('opacity', bl ? .15 : 1); el.beam1.setAttribute('opacity', bl ? .7 * I + .15 : 0); el.beam2.setAttribute('opacity', bl ? 0 : .7 * I + .15);
  el.pcled.setAttribute('fill', Math.random() < .03 + .1 * I ? '#4cff7a' : '#2a2a2a'); el.pcsmoke.setAttribute('opacity', clamp((I - .55) * 2, 0, .9) * (.6 + .4 * Math.sin(t * 6)));
  el.mscreen.setAttribute('fill', Math.random() < .04 * I ? '#000' : (Math.sin(t * 20) > .95 && I > .5 ? '#a00' : '#0a2a4a'));
  if (t > S.monT) { S.monT = t + (.9 - .6 * I); const L = []; for (let i = 0; i < 6; i++) L.push(pick(MON)); el.mtext.innerHTML = L.map((s, i) => `<text x="262" y="${42 + i * 24}" text-anchor="start" direction="rtl" style="unicode-bidi:plaintext">${s.replace(/&/g, '&amp;')}</text>`).join(''); }
}

function draw(dt) {
  g.clearRect(0, 0, W, H);
  for (let i = parts.length - 1; i >= 0; i--) { const p = parts[i]; p.life += dt; if (p.life > p.max) { parts.splice(i, 1); continue; } p.vy += 700 * dt; p.x += p.vx * dt; p.y += p.vy * dt; g.globalAlpha = 1 - p.life / p.max; g.fillStyle = p.c; g.fillRect(p.x, p.y, p.s, p.s); }
  g.globalAlpha = 1;
  for (let i = wires.length - 1; i >= 0; i--) {
    const w = wires[i]; w.life += dt; if (w.life > w.max) { wires.splice(i, 1); continue; } w.vy += 500 * dt; w.ex += w.vx * dt; w.ey += w.vy * dt; w.ph += dt * 14;
    const mx = (w.x + w.ex) / 2 + Math.sin(w.ph) * 50, my = (w.y + w.ey) / 2 + Math.cos(w.ph) * 50;
    g.globalAlpha = 1 - Math.pow(w.life / w.max, 3); g.strokeStyle = w.c; g.lineWidth = 6; g.lineCap = 'round'; g.beginPath(); g.moveTo(w.x, w.y); g.quadraticCurveTo(mx, my, w.ex, w.ey); g.stroke();
    g.fillStyle = '#ccc'; g.save(); g.translate(w.ex, w.ey); g.rotate(w.ph); g.fillRect(-9, -6, 18, 12); g.fillStyle = '#ffd34a'; g.fillRect(9, -4, 8, 3); g.fillRect(9, 1, 8, 3); g.restore();
  }
  g.globalAlpha = 1;
  for (let i = arcs.length - 1; i >= 0; i--) { const a = arcs[i]; a.life += dt; if (a.life > a.max) { arcs.splice(i, 1); continue; } g.strokeStyle = '#bfe6ff'; g.shadowColor = '#5ac8ff'; g.shadowBlur = 14; g.lineWidth = 3; g.beginPath(); let x = a.x, y = a.y; g.moveTo(x, y); for (let k = 1; k <= 8; k++) { x = lerp(a.x, a.tx, k / 8) + rnd(-26, 26); y = lerp(a.y, a.ty, k / 8) + rnd(-26, 26); g.lineTo(x, y); } g.stroke(); g.shadowBlur = 0; }
  for (let i = pows.length - 1; i >= 0; i--) {
    const p = pows[i]; p.life += dt; if (p.life > p.max) { pows.splice(i, 1); continue; }
    const k = p.life / p.max, r = p.r * (.4 + 1.1 * Math.sin(Math.min(1, k * 1.2) * Math.PI / 2)); g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.globalAlpha = 1 - k * k;
    g.beginPath(); for (let j = 0; j < 20; j++) { const rr = j % 2 ? r * .55 : r; const a = j / 20 * 6.2832; g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); } g.closePath(); g.fillStyle = p.col; g.fill(); g.lineWidth = 6; g.strokeStyle = '#111'; g.stroke();
    g.fillStyle = '#111'; g.font = `900 ${r * .42}px Tahoma,Arial`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(p.txt, 0, 0); g.restore();
  }
  g.globalAlpha = 1;
}

function stopAll() {
  dead = true; layer.innerHTML = ''; parts.length = wires.length = arcs.length = pows.length = 0; bubble.style.opacity = 0; $('bsod').style.display = 'none'; stage.style.transform = ''; flash.style.opacity = 0;
  if (ctx) { master.gain.cancelScheduledValues(ctx.currentTime); master.gain.setValueAtTime(0, ctx.currentTime); }
  // freeze the donkey in a dead, flat pose
  S.mouth = 0; S.br = 0;
  el.pupL.setAttribute('transform', 'translate(0 6)'); el.pupR.setAttribute('transform', 'translate(0 6)');
  setT(el.lidL, 'translate(0 0)'); setT(el.head, 'translate(400 262) rotate(4 0 140)'); setT(el.jaw, 'translate(0 4)'); el.cavity.setAttribute('ry', 6);
  setT(el.earL, 'translate(-85 -90) rotate(-30)'); setT(el.earR, 'translate(85 -90) rotate(28)'); setT(el.armL, 'translate(300 420) rotate(0)'); setT(el.armR, 'translate(480 420) rotate(0)');
  setT(el.dRoot, ''); setT(el.legFL, ''); setT(el.legFR, ''); setT(el.browL, 'translate(0 6)'); setT(el.browR, 'translate(0 6)');
  const f = $('final'); $('finalMsg').textContent = 'تم إيقاف الحمار بسبب تجاوز حدود الفصحى.'; f.style.display = 'flex'; $('caption').textContent = '';
  $('progBar').style.width = '100%'; playing = true; $('bPlay').textContent = '▶';
  g.clearRect(0, 0, W, H);
}
$('final').addEventListener('click', () => $('bRestart').click());
requestAnimationFrame(frame);
})();
