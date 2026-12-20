'use strict';
const $ = id => document.getElementById(id);
const video = document.createElement('video');
video.muted = true; video.playsInline = true; video.loop = false;
const stage = $('stage'), sctx = stage.getContext('2d');
const traceC = $('trace'), tctx = traceC.getContext('2d');
const writeC = $('write'), wctx = writeC.getContext('2d');

// ---------- estado ----------
const SW = 640;                       // ancho de trabajo para el seguimiento
const work = document.createElement('canvas');
const wk = work.getContext('2d', { willReadFrequently: true });
let sh = 180;                         // alto de trabajo
let source = null;                    // 'file' | 'camera' | null
let stream = null;
let camT0 = 0;
let points = [];                      // {t,x,y,brk}  x,y normalizados 0..1
const N = 21, HALF = 10;               // plantilla 21x21
const trk = { on: false, x: 0, y: 0, vx: 0, vy: 0, tpl: null, lost: 0, wasLost: false };
let lastFrameT = -1, fpsCount = 0, fpsT = performance.now(), fps = 0, seeking = false;

function toast(msg) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => t.style.display = 'none', 5000); }
const nowT = () => source === 'camera' ? (performance.now() - camT0) / 1000 : video.currentTime;

// ---------- cargar vídeo ----------
function stopCamera() {
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  video.srcObject = null;
  $('camBtn').textContent = 'Conectar cámara'; $('camBtn').classList.remove('live');
}
function resetTracking() { if (source && $('mode').value === 'auto') ensureDetector(); trk.on = false; trk.lost = 0; points = []; setChip(); }

function loadFile(file) {
  if (!file) return;
  stopCamera(); resetTracking();
  if (video.src) URL.revokeObjectURL(video.src);
  video.src = URL.createObjectURL(file);
  source = 'file';
  $('mName').textContent = file.name.replace(/\.[^.]+$/, '');
  video.onerror = () => toast('No se puede reproducir este formato/códec (' + file.name + '). Prueba MP4 (H.264) o WebM.');
  video.onloadedmetadata = () => {
    $('seek').disabled = false; $('play').disabled = false;
    $('hint').style.display = 'none';
    $('mRes').textContent = video.videoWidth + '×' + video.videoHeight;
    sh = Math.round(SW * video.videoHeight / video.videoWidth); work.width = SW; work.height = sh;
    video.currentTime = 0;
    toast.h && 0;
  };
  video.onended = () => { $('play').textContent = '▶ Reproducir'; };
  video.load();
  video.pause(); $('play').textContent = '▶ Reproducir';
}
$('file').onchange = e => { loadFile(e.target.files[0]); e.target.value = ''; };

// ---------- cámara ----------
async function listCams() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    const sel = $('camSel'), cur = sel.value;
    sel.innerHTML = '<option value="">Cámara predeterminada</option>' +
      devs.map((d, i) => `<option value="${d.deviceId}">${d.label || 'Cámara ' + (i + 1)}</option>`).join('');
    sel.value = cur;
  } catch (e) { }
}
async function toggleCamera() {
  if (stream) { stopCamera(); source = null; $('seek').disabled = true; $('play').disabled = true; $('hint').style.display = ''; $('mName').textContent = 'sin fuente'; return; }
  if (!navigator.mediaDevices?.getUserMedia) { toast('Este navegador no permite acceso a la cámara.'); return; }
  try {
    const id = $('camSel').value;
    stream = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id }, width: { ideal: 1280 } } : { width: { ideal: 1280 } }, audio: false });
  } catch (e) { toast('No se pudo abrir la cámara: ' + e.message); return; }
  if (video.src) { URL.revokeObjectURL(video.src); video.removeAttribute('src'); }
  resetTracking();
  video.srcObject = stream; source = 'camera'; camT0 = performance.now();
  await video.play().catch(() => { });
  const s = stream.getVideoTracks()[0].getSettings();
  $('mName').textContent = stream.getVideoTracks()[0].label || 'Cámara en vivo';
  $('mRes').textContent = (s.width || video.videoWidth) + '×' + (s.height || video.videoHeight) + ' · LIVE';
  sh = Math.round(SW * (s.height || video.videoHeight || 9) / (s.width || video.videoWidth || 16)); work.width = SW; work.height = sh;
  $('hint').style.display = 'none';
  $('seek').disabled = true; $('play').disabled = true;
  $('camBtn').textContent = 'Desconectar cámara'; $('camBtn').classList.add('live');
  listCams();
}
$('camBtn').onclick = toggleCamera;
navigator.mediaDevices?.enumerateDevices && listCams();

// ---------- detector de manos (modo automático) ----------
let detector = null, detLoading = null, lastHand = null, lastDetMs = 0;
function ensureDetector() {
  if (detector || detLoading) return;
  toast('Cargando detector de manos…');
  detLoading = (async () => {
    const { HandLandmarker, FilesetResolver } = await import('../vendor/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks('../vendor/wasm');
    const create = d => HandLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: '../vendor/hand_landmarker.task', delegate: d }, runningMode: 'VIDEO', numHands: 2 });
    detector = await create('GPU').catch(() => create('CPU'));
    $('toast').style.display = 'none';
  })().catch(e => { toast('No se pudo cargar el detector: ' + e.message); $('mode').value = 'pen'; }).finally(() => detLoading = null);
}
// Punta estimada: más allá de la yema del índice, siguiendo la dirección del dedo
function penTipFromHand(lm) {
  const a = lm[5], b = lm[8];
  return { x: b.x + 0.35 * (b.x - a.x), y: b.y + 0.35 * (b.y - a.y) };
}
function autoTrack() {
  if (!detector) { ensureDetector(); return; }
  const ms = Math.max(performance.now(), lastDetMs + 1); lastDetMs = ms;
  let res; try { res = detector.detectForVideo(video, ms); } catch (e) { return; }
  const hands = res.landmarks || [];
  if (!hands.length) { trk.lost++; lastHand = null; trk.on = true; return; }
  // si hay dos manos, la que lleva el bolígrafo suele ser la más baja en la imagen
  const lm = hands.reduce((m, h) => (h[8].y > m[8].y ? h : m), hands[0]);
  const t = penTipFromHand(lm), nx = Math.min(1, Math.max(0, t.x)) * SW, ny = Math.min(1, Math.max(0, t.y)) * sh;
  if (!trk.on || trk.lost > 0) { trk.x = nx; trk.y = ny; } else { trk.x += 0.6 * (nx - trk.x); trk.y += 0.6 * (ny - trk.y); }
  trk.lost = 0; trk.on = true; lastHand = lm;
}

// ---------- IA: segmentación del lapicero (MediaPipe Interactive Segmenter) ----------
let segmenter = null, segLoading = null, lastSeg = 0;
const segC = document.createElement('canvas'), segX = segC.getContext('2d', { willReadFrequently: true });
function ensureSegmenter() {
  if (segmenter || segLoading) return;
  segLoading = (async () => {
    const { InteractiveSegmenter, FilesetResolver } = await import('../vendor/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks('../vendor/wasm');
    const create = d => InteractiveSegmenter.createFromOptions(files, { baseOptions: { modelAssetPath: '../vendor/magic_touch.tflite', delegate: d }, outputCategoryMask: true, outputConfidenceMasks: false });
    segmenter = await create('GPU').catch(() => create('CPU'));
  })().catch(e => toast('No se pudo cargar la IA de lapicero: ' + e.message)).finally(() => segLoading = null);
}
// Segmenta el objeto bajo (kx,ky) [coords de trabajo] en un recorte alrededor y devuelve sus dos extremos.
// "top" es el extremo más lejos de la mano (el capuchón); "other" el que queda hacia los dedos.
function segPen(hf, kx, ky) {
  if (!segmenter) { ensureSegmenter(); return null; }
  const vw = video.videoWidth, vh = video.videoHeight, vs = vw / SW;
  const C = Math.round(Math.min(360, vh, Math.max(240, hf.s * vs * 1.8)));
  const ox = Math.round(Math.min(vw - C, Math.max(0, kx * vs - C / 2))), oy = Math.round(Math.min(vh - C, Math.max(0, ky * vs - C / 2)));
  segC.width = segC.height = C; segX.drawImage(video, ox, oy, C, C, 0, 0, C, C);
  let res; try { segmenter.segment(segC, { keypoint: { x: (kx * vs - ox) / C, y: (ky * vs - oy) / C } }, r => { res = r; }); } catch (e) { return null; }
  const m = res && res.categoryMask; if (!m) return null;
  const a = m.getAsUint8Array(); let n1 = 0; for (let i = 0; i < a.length; i++) if (a[i]) n1++;
  const fg = n1 < a.length - n1 ? 1 : 0; // el lapicero es la parte minoritaria
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let y = 0, i = 0; y < C; y++) for (let x = 0; x < C; x++, i++) if ((a[i] ? 1 : 0) === fg) { n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
  try { m.close(); } catch (e) { }
  if (n < 120 || n > 0.15 * C * C) return null;
  const mx = sx / n, my = sy / n, cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
  const tr = cxx + cyy, det = Math.sqrt(Math.max(0, (cxx - cyy) * (cxx - cyy) / 4 + cxy * cxy));
  const l1 = tr / 2 + det, l2 = Math.max(1e-3, tr / 2 - det);
  if (Math.sqrt(l1 / l2) < 2.5) return null;              // no es alargado: no parece un lapicero
  const th = 0.5 * Math.atan2(2 * cxy, cxx - cyy), ux = Math.cos(th), uy = Math.sin(th);
  let t0 = 1e9, t1 = -1e9;
  for (let y = 0, i = 0; y < C; y++) for (let x = 0; x < C; x++, i++) if ((a[i] ? 1 : 0) === fg) { const t = (x - mx) * ux + (y - my) * uy; if (t < t0) t0 = t; if (t > t1) t1 = t; }
  const e0 = [mx + t0 * ux, my + t0 * uy], e1 = [mx + t1 * ux, my + t1 * uy];
  const P = [hf.px * vs - ox, hf.py * vs - oy];
  const far0 = Math.hypot(e0[0] - P[0], e0[1] - P[1]) > Math.hypot(e1[0] - P[0], e1[1] - P[1]);
  const top = far0 ? e0 : e1, other = far0 ? e1 : e0, cv = p => [(ox + p[0]) / vs, (oy + p[1]) / vs];
  return { top: cv(top), other: cv(other) };
}

// ---------- controles ----------
$('play').onclick = () => {
  if (source !== 'file') return;
  if (video.paused) { video.play(); $('play').textContent = '❚❚ Pausa'; } else { video.pause(); $('play').textContent = '▶ Reproducir'; }
};
$('mode').onchange = () => { resetTracking(); lastHand = null; if ($('mode').value === 'auto') ensureDetector(); };
$('rate').onchange = () => video.playbackRate = +$('rate').value;
$('seek').oninput = () => { if (video.duration) { seeking = true; video.currentTime = $('seek').value / 1000 * video.duration; } };
video.addEventListener('seeked', () => { seeking = false; trimFuture(); lastFrameT = -1; trk.lost = Math.max(trk.lost, 1); });
$('clear').onclick = () => { points = []; };
$('label').oninput = setChip;
function setChip() { $('chipTxt').textContent = $('label').value || 'Objetivo'; $('chip').classList.toggle('lost', trk.on && trk.lost > 8); }
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && e.target.type === 'text') return;
  if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
  if (e.key === 'c' || e.key === 'C') $('clear').click();
});
['dragenter', 'dragover'].forEach(ev => window.addEventListener(ev, e => { e.preventDefault(); document.body.classList.add('drag'); }));
['dragleave', 'drop'].forEach(ev => window.addEventListener(ev, e => { e.preventDefault(); document.body.classList.remove('drag'); }));
window.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) loadFile(f); });

function trimFuture() { if (source === 'file') { const t = video.currentTime; points = points.filter(p => p.t <= t); } }

// ---------- geometría del escenario (contain) ----------
// Zoom automático: la vista se acerca a la zona del lapicero cuando hay seguimiento
const view = { x: 0, y: 0, w: 1, h: 1 };
function updateView() {
  let tw = 1, cx = 0.5, cy = 0.5;
  if (trk.on && $('zoom').checked && trk.lost < 6 && sh) {
    tw = 1 / 2.6; const tp = trk.pen ? [(trk.pen.top[0] + trk.pen.other[0]) / 2, (trk.pen.top[1] + trk.pen.other[1]) / 2] : [trk.x, trk.y];
    cx = tp[0] / SW; cy = tp[1] / sh;
  }
  const tx = Math.min(1 - tw, Math.max(0, cx - tw / 2)), ty = Math.min(1 - tw, Math.max(0, cy - tw / 2)), a = tw === 1 ? 0.15 : 0.12;
  view.w += a * (tw - view.w); view.h = view.w; view.x += a * (tx - view.x); view.y += a * (ty - view.y);
}
// de coordenadas de trabajo (0..SW, 0..sh) a píxeles del escenario
function toS(f, mir, x, y) {
  let nx = (x / SW - view.x) / view.w; if (mir) nx = 1 - nx;
  return [f.x + nx * f.w, f.y + ((y / sh - view.y) / view.h) * f.h];
}
function fitRect() {
  const vw = video.videoWidth || 16, vh = video.videoHeight || 9, cw = stage.width, ch = stage.height;
  const s = Math.min(cw / vw, ch / vh), w = vw * s, h = vh * s;
  return { x: (cw - w) / 2, y: (ch - h) / 2, w, h };
}
function resizeCanvases() {
  const dpr = window.devicePixelRatio || 1;
  for (const c of [stage, traceC, writeC]) {
    const r = c.getBoundingClientRect();
    c.width = Math.max(10, Math.round(r.width * dpr)); c.height = Math.max(10, Math.round(r.height * dpr));
  }
}
new ResizeObserver(resizeCanvases).observe(document.body); resizeCanvases();

stage.addEventListener('pointerdown', e => {
  if (!source || !video.videoWidth) return;
  $('mode').value = 'pen';
  const b = stage.getBoundingClientRect(), dpr = stage.width / b.width;
  const px = (e.clientX - b.left) * dpr, py = (e.clientY - b.top) * dpr, f = fitRect();
  let nx = (px - f.x) / f.w; if ($('mirror').checked) nx = 1 - nx;
  const ux = view.x + nx * view.w, ny = view.y + (py - f.y) / f.h * view.h;
  if (ux < 0 || ux > 1 || ny < 0 || ny > 1) return;
  wk.drawImage(video, 0, 0, SW, sh);
  const g = gray(wk.getImageData(0, 0, SW, sh));
  trk.x = Math.min(SW - HALF - 1, Math.max(HALF, Math.round(ux * SW)));
  trk.y = Math.min(sh - HALF - 1, Math.max(HALF, Math.round(ny * sh)));
  trk.vx = trk.vy = 0; trk.on = true; trk.lost = 0; trk.miss = 0; trk.wasLost = true; trk.seg = null; trk.pen = null;
  if (!penInit(g, trk.x, trk.y)) { trk.on = false; toast('No encuentro el lapicero ahí: haz clic justo en el extremo de arriba.'); return; }
  points = []; setChip();
});

// ---------- seguimiento por plantilla (SAD) ----------
function gray(img) {
  const d = img.data, n = d.length / 4, g = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return g;
}
function cut(g, cx, cy) {
  const t = new Float32Array(N * N); let k = 0;
  for (let y = -HALF; y <= HALF; y++) for (let x = -HALF; x <= HALF; x++) t[k++] = g[(cy + y) * SW + cx + x];
  return t;
}
// Marco de la mano: punto de pinza (entre yema del pulgar e índice, donde se agarra el lapicero)
// + orientación y tamaño de la palma. El capuchón se guarda en coordenadas de ese marco,
// así que sigue a la mano aunque ésta gire, se acerque o se aleje.
function handFrame() {
  if (!detector) { ensureDetector(); return null; }
  const ms = Math.max(performance.now(), lastDetMs + 1); lastDetMs = ms;
  let res; try { res = detector.detectForVideo(video, ms); } catch (e) { return null; }
  const hs = res.landmarks || []; lastHand = null;
  let best = null, bd = 1e9;
  for (const h of hs) {
    const px = (h[4].x + h[8].x) / 2 * SW, py = (h[4].y + h[8].y) / 2 * sh;
    let ux = (h[9].x - h[0].x) * SW, uy = (h[9].y - h[0].y) * sh; const sc = Math.hypot(ux, uy) || 1;
    ux /= sc; uy /= sc;
    const d = Math.hypot(px - trk.x, py - trk.y);
    if (d < bd) { bd = d; best = { px, py, ux, uy, s: sc }; lastHand = h; }
  }
  return best;
}
function toLocal(hf, x, y) {
  const dx = x - hf.px, dy = y - hf.py;
  return { a: (dx * hf.ux + dy * hf.uy) / hf.s, b: (-dx * hf.uy + dy * hf.ux) / hf.s };
}
function fromLocal(hf, a, b) {
  return { x: hf.px + hf.s * (a * hf.ux - b * hf.uy), y: hf.py + hf.s * (a * hf.uy + b * hf.ux) };
}
const clampX = x => Math.min(SW - HALF - 1, Math.max(HALF, x)), clampY = y => Math.min(sh - HALF - 1, Math.max(HALF, y));
function track(g, hf) {
  if (!hf) {                              // sin mano: seguir con la inercia un momento
    trk.miss = (trk.miss || 0) + 1;
    if (trk.miss <= 10) { trk.x = clampX(trk.x + trk.vx); trk.y = clampY(trk.y + trk.vy); trk.vx *= 0.8; trk.vy *= 0.8; }
    else trk.lost++;
    return;
  }
  trk.miss = 0;
  const p = fromLocal(hf, trk.la, trk.lb), nx = clampX(p.x), ny = clampY(p.y);
  const firstAfterLoss = trk.lost > 0;
  const ox = trk.x, oy = trk.y;
  if (firstAfterLoss) { trk.x = nx; trk.y = ny; } else { trk.x += 0.65 * (nx - trk.x); trk.y += 0.65 * (ny - trk.y); }
  trk.vx = trk.x - ox; trk.vy = trk.y - oy; trk.lost = 0;
  // IA: segmentar el lapicero cerca de lo predicho y quedarse con su extremo superior
  let fresh = false; const now = performance.now();
  if (now - lastSeg > 30) {
    lastSeg = now;
    const k = { x: trk.x + 0.45 * (hf.px - trk.x), y: trk.y + 0.45 * (hf.py - trk.y) };
    let m = segPen(hf, k.x, k.y);
    if (!m) m = segPen(hf, trk.x + 0.7 * (hf.px - trk.x), trk.y + 0.7 * (hf.py - trk.y));
    if (m && Math.hypot(m.top[0] - trk.x, m.top[1] - trk.y) < 110) {
      trk.x += 0.75 * (m.top[0] - trk.x); trk.y += 0.75 * (m.top[1] - trk.y); trk.pen = m; trk.segOk = now; fresh = true;
    } else if (now - (trk.segOk || 0) > 800) trk.pen = null;
  }
  // el lapicero puede cambiar un poco de ángulo en la mano: adaptar despacio
  const l = toLocal(hf, trk.x, trk.y); const w = fresh ? 0.3 : 0.02; trk.la += w * (l.a - trk.la); trk.lb += w * (l.b - trk.lb);
}

// ---------- modelo de lapicero: segmento largo y fino (cresta de brillo) ----------
// Un lapicero es una "cresta" alargada: el centro difiere de los dos lados. Eso lo distingue del fondo
// mejor que comparar un cuadrado de imagen (que casi siempre es fondo y deja el punto clavado).
const PW = 5;                                    // distancia lateral de muestreo (px de trabajo)
function samp(g, x, y) {
  if (x < 1 || y < 1 || x >= SW - 2 || y >= sh - 2) return -1;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * SW + x0;
  return g[i] * (1 - fx) * (1 - fy) + g[i + 1] * fx * (1 - fy) + g[i + SW] * (1 - fx) * fy + g[i + SW + 1] * fx * fy;
}
function ridge(g, x, y, nx, ny) {
  const c = samp(g, x, y), l = samp(g, x + nx * PW, y + ny * PW), r = samp(g, x - nx * PW, y - ny * PW);
  if (c < 0 || l < 0 || r < 0) return 0;
  return Math.abs(c - (l + r) / 2);
}
let PRED = null; const PREDW = 0.5;
function segScore(g, P) {
  const dx = P.tx - P.bx, dy = P.ty - P.by, L = Math.hypot(dx, dy); if (L < 20) return 0;
  const ux = dx / L, uy = dy / L, nx = -uy, ny = ux, n = Math.floor(L / 3); let sum = 0;
  for (let i = 0; i <= n; i++) { const t = i / n; sum += ridge(g, P.bx + dx * t, P.by + dy * t, nx, ny); }
  return sum / (n + 1) - (PRED ? PREDW * Math.hypot(P.tx - PRED.x, P.ty - PRED.y) : 0);
}
const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
function rigid(P, dx, dy, rot) {
  const mx = (P.tx + P.bx) / 2, my = (P.ty + P.by) / 2, c = Math.cos(rot), sn = Math.sin(rot);
  const f = (x, y) => [mx + dx + (x - mx) * c - (y - my) * sn, my + dy + (x - mx) * sn + (y - my) * c];
  const t = f(P.tx, P.ty), b = f(P.bx, P.by); return { tx: t[0], ty: t[1], bx: b[0], by: b[1] };
}
// Ajuste rígido (largo fijo): trasladar y girar. Evita que el segmento "resbale" por el lapicero.
function fitRigid(g, P) {
  let best = segScore(g, P);
  for (const step of [6, 3, 1]) for (let it = 0; it < 8; it++) {
    let improved = false;
    for (const [dx, dy] of D8) { const Q = rigid(P, dx * step, dy * step, 0), sc = segScore(g, Q); if (sc > best + 0.01) { best = sc; P = Q; improved = true; } }
    for (const r of [-1, 1]) { const Q = rigid(P, 0, 0, r * step * 0.012), sc = segScore(g, Q); if (sc > best + 0.01) { best = sc; P = Q; improved = true; } }
    if (!improved) break;
  }
  return { P, score: best };
}
function fitPen(g, P, L0, lockTop) {
  let best = segScore(g, P);
  for (const step of [6, 3, 1]) {
    for (let it = 0; it < 6; it++) {
      let improved = false;
      for (const kind of (lockTop ? [1] : [0, 1, 2])) for (const [dx, dy] of D8) {
        const Q = { ...P };
        if (kind !== 1) { Q.tx += dx * step; Q.ty += dy * step; }
        if (kind !== 0) { Q.bx += dx * step; Q.by += dy * step; }
        const L = Math.hypot(Q.tx - Q.bx, Q.ty - Q.by);
        if (L < 0.7 * L0 || L > 1.3 * L0) continue;
        const sc = segScore(g, Q);
        if (sc > best + 0.01) { best = sc; P = Q; improved = true; }
      }
      if (!improved) break;
    }
  }
  return { P, score: best };
}
// Ajusta el extremo superior: avanza hacia fuera mientras siga habiendo cresta
function trimTop(g, P, mean) {
  const dx = P.tx - P.bx, dy = P.ty - P.by, L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L, nx = -uy, ny = ux, thr = 0.45 * mean;
  const r = s => ridge(g, P.tx + ux * s, P.ty + uy * s, nx, ny);
  let s = 0;
  if (r(0) < thr) { while (s > -5 && r(s) < thr) s -= 1; }
  else { let gap = 0; for (let k = 1; k <= 8; k++) { if (r(k) >= thr) { s = k; gap = 0; } else if (++gap > 2) break; } }
  return { ...P, tx: P.tx + ux * s, ty: P.ty + uy * s };
}
function penInit(g, x, y) {
  let best = null;
  for (let a = -35; a <= 35; a += 3) for (let L = 0.12 * SW; L <= 0.22 * SW; L += 6) {
    const th = a * Math.PI / 180, P = { tx: x, ty: y, bx: x + Math.sin(th) * -L * -1, by: y + Math.cos(th) * L };
    P.bx = x - Math.sin(th) * L; // a<0: el extremo inferior queda a la derecha
    const sc = segScore(g, P); if (!best || sc > best.score) best = { P, score: sc, L };
  }
  if (!best) return false;
  const f = fitPen(g, best.P, best.L, true), P = trimTop(g, f.P, f.score);
  trk.seg = { ...P }; trk.L0 = Math.hypot(P.tx - P.bx, P.ty - P.by); trk.s0 = f.score;
  trk.x = P.tx; trk.y = P.ty; trk.pen = { top: [P.tx, P.ty], other: [P.bx, P.by] };
  return true;
}
function trackPen(g) {
  const S = trk.seg; if (!S) return;
  const vx = trk.vx || 0, vy = trk.vy || 0;
  // 1) búsqueda global de desplazamiento alrededor de lo predicho
  PRED = { x: S.tx + vx, y: S.ty + vy };
  let bestT = null, bs = -1e9; const R = trk.miss ? 24 : 14;
  for (let dy = -R; dy <= R; dy += 4) for (let dx = -R; dx <= R; dx += 4) {
    const P = { tx: S.tx + vx + dx, ty: S.ty + vy + dy, bx: S.bx + vx + dx, by: S.by + vy + dy };
    const sc = segScore(g, P); if (sc > bs) { bs = sc; bestT = P; }
  }
  // 2) ajuste fino de los dos extremos
  const f = fitRigid(g, bestT); PRED = null;
  if (segScore(g, f.P) >= Math.max(5, 0.5 * trk.s0)) {
    const P = trimTop(g, f.P, f.score), ox = trk.x, oy = trk.y;
    trk.seg = P; trk.x = P.tx; trk.y = P.ty; trk.vx = 0.6 * (trk.x - ox); trk.vy = 0.6 * (trk.y - oy);
    trk.pen = { top: [P.tx, P.ty], other: [P.bx, P.by] }; trk.miss = 0; trk.lost = 0;
    trk.s0 = 0.95 * trk.s0 + 0.05 * f.score;
    trk.seg.tx = P.tx; trk.seg.ty = P.ty; trk.L0 = 0.9 * trk.L0 + 0.1 * Math.hypot(P.tx - P.bx, P.ty - P.by);
  } else {
    trk.miss = (trk.miss || 0) + 1; trk.vx *= 0.7; trk.vy *= 0.7;
    if (trk.miss > 12) { trk.lost++; trk.pen = null; }
  }
}

// ---------- bucle principal ----------
function loop() {
  requestAnimationFrame(loop);
  const ready = source && video.readyState >= 2 && video.videoWidth;
  sctx.fillStyle = '#000'; sctx.fillRect(0, 0, stage.width, stage.height);
  if (ready) {
    const f = fitRect(), mir = $('mirror').checked;
    sctx.save();
    if (mir) { sctx.translate(stage.width, 0); sctx.scale(-1, 1); }
    updateView();
    sctx.drawImage(video, view.x * video.videoWidth, view.y * video.videoHeight, view.w * video.videoWidth, view.h * video.videoHeight, mir ? stage.width - f.x - f.w : f.x, f.y, f.w, f.h);
    sctx.restore();

    const t = nowT();
    if (t !== lastFrameT || source === 'camera') {
      lastFrameT = t;
      if (!(source === 'file' && seeking)) {
        wk.drawImage(video, 0, 0, SW, sh);
        const auto = $('mode').value === 'auto';
        if (auto) autoTrack();
        if (trk.on) {
          if (!auto) trackPen(gray(wk.getImageData(0, 0, SW, sh)));
          if (trk.lost === 0) {
            if (source === 'file') points = points.filter(p => p.t < t);
            points.push({ t, x: trk.x / SW, y: trk.y / sh, brk: trk.wasLost });
            trk.wasLost = false;
          } else trk.wasLost = true;
          setChip();
        }
        fpsCount++;
      }
    }
    if (lastHand && $('mode').value === 'auto') drawHand(f, mir);
    if (trk.on && trk.pen && $('mode').value === 'pen') drawPen(f, mir);
    if (trk.on) drawCrosshair(f, mir);
    if (source === 'file' && video.duration && !seeking) $('seek').value = video.currentTime / video.duration * 1000;
  }
  const n = performance.now();
  if (n - fpsT > 1000) { fps = fpsCount * 1000 / (n - fpsT); fpsCount = 0; fpsT = n; $('mFps').textContent = (source ? Math.round(fps) : '--') + ' FPS'; }
  drawTrace(); drawWriting();
}
function drawHand(f, mir) {
  sctx.save(); sctx.fillStyle = 'rgba(56,217,196,.55)';
  for (const p of lastHand) { const [x, y] = toS(f, mir, p.x * SW, p.y * sh); sctx.beginPath(); sctx.arc(x, y, 3, 0, 7); sctx.fill(); }
  sctx.restore();
}
function drawPen(f, mir) {
  const p = x => toS(f, mir, x[0], x[1]), A = p(trk.pen.top), B = p(trk.pen.other);
  sctx.save(); sctx.strokeStyle = 'rgba(56,217,196,.9)'; sctx.lineWidth = Math.max(2, stage.width / 400); sctx.lineCap = 'round';
  sctx.beginPath(); sctx.moveTo(A[0], A[1]); sctx.lineTo(B[0], B[1]); sctx.stroke(); sctx.restore();
}
function drawCrosshair(f, mir) {
  const [cx, cy] = toS(f, mir, trk.x, trk.y), lost = trk.lost > 8, col = lost ? '#ff6b5e' : '#38d9c4';
  const s = stage.width / 800 + 0.6;
  sctx.save(); sctx.strokeStyle = col; sctx.lineWidth = 1.5 * s;
  if (lost) sctx.setLineDash([4 * s, 4 * s]);
  sctx.beginPath(); sctx.arc(cx, cy, 15 * s, 0, 7); sctx.stroke();
  sctx.beginPath(); sctx.moveTo(cx - 22 * s, cy); sctx.lineTo(cx + 22 * s, cy); sctx.moveTo(cx, cy - 22 * s); sctx.lineTo(cx, cy + 22 * s); sctx.stroke();
  sctx.setLineDash([]); sctx.fillStyle = '#2b5fd9'; sctx.strokeStyle = '#fff';
  sctx.beginPath(); sctx.arc(cx, cy, 6 * s, 0, 7); sctx.fill(); sctx.stroke();
  sctx.restore();
}

// ---------- panel Motion trace (últimos 2 s) ----------
function bbox(pts) {
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
  for (const p of pts) { a = Math.min(a, p.x); b = Math.min(b, p.y); c = Math.max(c, p.x); d = Math.max(d, p.y); }
  return { x0: a, y0: b, x1: c, y1: d };
}
function fitter(bb, w, h, pad, aspect, maxZoomFrac) {
  const bw = Math.max(bb.x1 - bb.x0, 0.02), bh = Math.max(bb.y1 - bb.y0, 0.02);
  const s = Math.min((w - 2 * pad) / (bw * aspect), (h - 2 * pad) / bh);
  const sx = s * aspect, sy = s;
  const ox = (w - bw * sx) / 2 - bb.x0 * sx, oy = (h - bh * sy) / 2 - bb.y0 * sy;
  return (p) => [p.x * sx + ox, p.y * sy + oy];
}
function drawTrace() {
  const c = tctx, w = traceC.width, h = traceC.height; c.clearRect(0, 0, w, h);
  c.fillStyle = '#d5dcea';
  for (let x = 20; x < w; x += 40) for (let y = 20; y < h; y += 40) c.fillRect(x, y, 2, 2);
  const t = nowT(), recent = points.filter(p => p.t > t - 2 && p.t <= t + 0.001);
  if (!recent.length) return;
  const asp = (video.videoWidth || 16) / (video.videoHeight || 9);
  // zoom automático sobre el movimiento reciente, con un mínimo para que no vibre
  const bb = bbox(recent), cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2, m = 0.06;
  const B = { x0: Math.min(bb.x0, cx - m), x1: Math.max(bb.x1, cx + m), y0: Math.min(bb.y0, cy - m), y1: Math.max(bb.y1, cy + m) };
  const map = fitter(B, w, h, 40 * (w / 700 + .5), asp);
  c.lineCap = c.lineJoin = 'round'; const lw = Math.max(2.5, w / 220);
  for (let i = 1; i < recent.length; i++) {
    if (recent[i].brk) continue;
    const a = map(recent[i - 1]), b = map(recent[i]), age = 1 - (t - recent[i].t) / 2;
    c.strokeStyle = `rgba(43,95,217,${0.15 + 0.85 * Math.max(0, age)})`; c.lineWidth = lw;
    c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.stroke();
  }
  const [px, py] = map(recent[recent.length - 1]);
  c.fillStyle = '#38d9c4'; c.strokeStyle = '#0b1626'; c.lineWidth = lw * 0.9;
  c.beginPath(); c.arc(px, py, lw * 2.6, 0, 7); c.fill(); c.stroke();
}

// ---------- panel Estimated writing (trayectoria completa) ----------
function smooth(pts) {
  return pts.map((p, i) => {
    if (p.brk || i === 0 || i === pts.length - 1 || pts[i + 1].brk) return p;
    const a = pts[i - 1], b = pts[i + 1];
    return { ...p, x: (a.x + p.x * 2 + b.x) / 4, y: (a.y + p.y * 2 + b.y) / 4 };
  });
}
function drawWriting() {
  const c = wctx, w = writeC.width, h = writeC.height; c.clearRect(0, 0, w, h);
  if (points.length < 2) { c.fillStyle = '#5d7090'; c.font = `${Math.round(h / 7)}px Segoe UI`; c.fillText('La trayectoria estimada aparecerá aquí…', 12, h / 2); return; }
  const pts = smooth(points), asp = (video.videoWidth || 16) / (video.videoHeight || 9);
  const map = fitter(bbox(pts), w, h, 14, asp);
  c.strokeStyle = '#38d9c4'; c.lineWidth = Math.max(2, h / 40); c.lineCap = c.lineJoin = 'round';
  c.beginPath();
  pts.forEach((p, i) => { const [x, y] = map(p); (i === 0 || p.brk) ? c.moveTo(x, y) : c.lineTo(x, y); });
  c.stroke();
  const [ex, ey] = map(pts[pts.length - 1]); c.fillStyle = '#fff'; c.beginPath(); c.arc(ex, ey, c.lineWidth * 1.3, 0, 7); c.fill();
}

// ---------- exportar ----------
function download(name, href) { const a = document.createElement('a'); a.href = href; a.download = name; a.click(); }
$('png').onclick = () => {
  if (points.length < 2) return toast('Todavía no hay trayectoria que exportar.');
  const c = document.createElement('canvas'); c.width = 1200; c.height = 500; const x = c.getContext('2d');
  x.fillStyle = '#0b1626'; x.fillRect(0, 0, c.width, c.height);
  const pts = smooth(points), map = fitter(bbox(pts), c.width, c.height, 40, (video.videoWidth || 16) / (video.videoHeight || 9));
  x.strokeStyle = '#38d9c4'; x.lineWidth = 5; x.lineCap = x.lineJoin = 'round'; x.beginPath();
  pts.forEach((p, i) => { const [a, b] = map(p); (i === 0 || p.brk) ? x.moveTo(a, b) : x.lineTo(a, b); }); x.stroke();
  download('escritura.png', c.toDataURL('image/png'));
};
$('csv').onclick = () => {
  if (!points.length) return toast('Todavía no hay puntos que exportar.');
  const rows = ['t_seg,x,y,inicio_trazo', ...points.map(p => `${p.t.toFixed(3)},${p.x.toFixed(5)},${p.y.toFixed(5)},${p.brk ? 1 : 0}`)];
  download('trayectoria.csv', URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' })));
};

loop();
