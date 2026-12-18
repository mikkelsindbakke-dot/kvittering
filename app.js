import { defaultName, fmtDateLong, fmtKr, parseAmount, confirmText } from './lib.js';

const $ = id => document.getElementById(id);

// ---------- Lagring (IndexedDB, kun på telefonen) ----------
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('kvittering', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('receipts', { keyPath: 'id' });
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function store(mode, fn) {
  const db = await dbp;
  return new Promise((res, rej) => {
    const tx = db.transaction('receipts', mode);
    const req = fn(tx.objectStore('receipts'));
    tx.oncomplete = () => res(req.result);
    tx.onerror = () => rej(tx.error);
  });
}
const allReceipts = () => store('readonly', s => s.getAll());
const getReceipt = id => store('readonly', s => s.get(id));
const putReceipt = r => store('readwrite', s => s.add(r)); // add, ikke put: en gemt kvittering overskrives aldrig
const deleteReceipt = id => store('readwrite', s => s.delete(id));

navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
$('install-hint').hidden = standalone || !/iPhone|iPad/.test(navigator.userAgent);

// ---------- Underskriftsfelt ----------
const sig = $('sig');
const sctx = sig.getContext('2d');
let hasInk = false, drawing = false;
function sizeSig() {
  const dpr = devicePixelRatio || 1;
  sig.width = sig.clientWidth * dpr;
  sig.height = sig.clientHeight * dpr;
  sctx.scale(dpr, dpr);
  sctx.lineWidth = 2.5; sctx.lineCap = sctx.lineJoin = 'round'; sctx.strokeStyle = '#111';
  hasInk = false; updateSave();
}
const pt = e => { const b = sig.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
sig.addEventListener('pointerdown', e => {
  drawing = true; sig.setPointerCapture(e.pointerId);
  const [x, y] = pt(e); sctx.beginPath(); sctx.moveTo(x, y); sctx.lineTo(x + 0.1, y); sctx.stroke();
  hasInk = true; updateSave();
});
sig.addEventListener('pointermove', e => {
  if (!drawing) return;
  for (const ev of e.getCoalescedEvents?.() ?? [e]) { const [x, y] = pt(ev); sctx.lineTo(x, y); }
  sctx.stroke();
});
for (const t of ['pointerup', 'pointercancel']) sig.addEventListener(t, () => { drawing = false; });
$('sig-clear').onclick = sizeSig;

// ---------- Ny kvittering ----------
let photoBlob = null, newDate = null;

function resetNew() {
  photoBlob = null; newDate = new Date();
  $('photo-box').textContent = 'Tag billede af varen';
  $('amount').value = ''; $('name').value = ''; $('amount-err').hidden = true;
  $('name').placeholder = defaultName(newDate);
  $('new-date').textContent = fmtDateLong(newDate);
  updateConfirm();
  requestAnimationFrame(sizeSig); // canvas har først en størrelse, når sektionen er synlig
}

function updateConfirm() {
  const a = parseAmount($('amount').value);
  $('amount-err').hidden = !Number.isNaN(a);
  $('confirm-text').textContent = confirmText(Number.isNaN(a) ? null : a);
  updateSave();
}
function updateSave() {
  $('save').disabled = !(photoBlob && hasInk && !Number.isNaN(parseAmount($('amount').value)));
}
$('amount').addEventListener('input', updateConfirm);

$('photo-input').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    photoBlob = await shrink(file, 1600);
  } catch {
    alert('Billedet kunne ikke læses. Prøv igen.');
    return;
  }
  const img = new Image(); img.src = URL.createObjectURL(photoBlob); img.alt = 'Billede af varen';
  $('photo-box').replaceChildren(img);
  updateSave();
};

// Gør billedet mindre før det gemmes (et telefonfoto er 3-5 MB).
async function shrink(file, max) {
  const img = await loadImg(URL.createObjectURL(file));
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  return toBlob(c, 'image/jpeg', 0.85);
}
const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
const toBlob = (c, type, q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('toBlob')), type, q));

$('save').onclick = async () => {
  $('save').disabled = true;
  const amount = parseAmount($('amount').value);
  const r = {
    id: crypto.randomUUID(),
    name: $('name').value.trim() || defaultName(newDate),
    createdAt: newDate.toISOString(),
    amount,
    confirmText: confirmText(amount), // ordret som sælger så den
    photo: photoBlob,
    signature: await toBlob(sig, 'image/png'),
  };
  try {
    await putReceipt(r);
  } catch (err) {
    alert('Kvitteringen kunne ikke gemmes: ' + err.message);
    updateSave();
    return;
  }
  location.replace('#k/' + r.id);
};

// ---------- Oversigt ----------
const urls = [];
const objUrl = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };

async function renderList() {
  const items = (await allReceipts()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  $('empty').hidden = items.length > 0;
  $('list').replaceChildren(...items.map(r => {
    const li = document.createElement('li');
    li.innerHTML = `<a href="#k/${r.id}"><img alt=""><span><b></b><span class="muted"></span></span></a>`;
    li.querySelector('img').src = objUrl(r.photo);
    li.querySelector('b').textContent = r.name;
    li.querySelector('.muted').textContent = fmtDateLong(new Date(r.createdAt)) + (r.amount == null ? '' : ' · ' + fmtKr(r.amount));
    return li;
  }));
}

// ---------- Én kvittering ----------
async function renderDetail(id) {
  const r = await getReceipt(id);
  if (!r) { location.replace('#'); return; }
  $('d-name').textContent = r.name;
  $('d-photo').src = objUrl(r.photo);
  $('d-sig').src = objUrl(r.signature);
  $('d-date').textContent = fmtDateLong(new Date(r.createdAt));
  $('d-amount-row').hidden = r.amount == null;
  $('d-amount').textContent = r.amount == null ? '' : fmtKr(r.amount);
  $('d-confirm').textContent = r.confirmText;
  $('d-delete').onclick = async () => {
    if (!confirm(`Slet "${r.name}"? Det kan ikke fortrydes.`)) return;
    await deleteReceipt(r.id);
    location.replace('#');
  };
  // Billedet laves på forhånd: iOS kræver, at navigator.share kaldes direkte fra trykket.
  const filePromise = shareFile(r);
  let file = null;
  filePromise.then(f => { file = f; });
  $('d-share').onclick = async () => {
    try {
      const f = file ?? await filePromise;
      if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f], title: r.name });
      else { const a = document.createElement('a'); a.href = objUrl(f); a.download = f.name; a.click(); }
    } catch (err) {
      if (err.name !== 'AbortError') alert('Kunne ikke dele: ' + err.message);
    }
  };
}

// Samler kvitteringen til ét billede, der kan sendes på SMS/mail.
async function shareFile(r) {
  const W = 1080, P = 60;
  const photo = await loadImg(objUrl(r.photo));
  const signature = await loadImg(objUrl(r.signature));
  const ph = Math.round(photo.naturalHeight * (W - 2 * P) / photo.naturalWidth);
  const sh = Math.round(signature.naturalHeight * (W - 2 * P) / signature.naturalWidth);
  const c = document.createElement('canvas');
  const x = c.getContext('2d');
  const font = (size, weight = 400) => `${weight} ${size}px -apple-system, system-ui, sans-serif`;
  x.font = font(34);
  const lines = wrap(x, r.confirmText, W - 2 * P);
  c.width = W;
  c.height = P + 60 + 20 + ph + 40 + 44 * 2 + 30 + lines.length * 46 + 20 + sh + 50 + P;

  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = '#111'; x.textBaseline = 'top';
  let y = P;
  x.font = font(52, 700); x.fillText(r.name, P, y); y += 80;
  x.drawImage(photo, P, y, W - 2 * P, ph); y += ph + 40;
  x.font = font(34);
  x.fillText('Dato: ' + fmtDateLong(new Date(r.createdAt)), P, y); y += 44;
  if (r.amount != null) x.fillText('Beløb: ' + fmtKr(r.amount), P, y);
  y += 44 + 30;
  for (const l of lines) { x.fillText(l, P, y); y += 46; }
  y += 20;
  x.drawImage(signature, P, y, W - 2 * P, sh); y += sh;
  x.fillRect(P, y, W - 2 * P, 3); y += 14;
  x.font = font(28); x.fillStyle = '#666'; x.fillText('Sælgers underskrift', P, y);

  return new File([await toBlob(c, 'image/jpeg', 0.9)], r.name.replace(/[^\wæøåÆØÅ .-]/g, '') + '.jpg', { type: 'image/jpeg' });
}
function wrap(ctx, text, max) {
  const out = []; let line = '';
  for (const w of text.split(' ')) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > max && line) { out.push(line); line = w; } else line = t;
  }
  return out.concat(line);
}

// ---------- Navigation ----------
async function route() {
  urls.splice(0).forEach(URL.revokeObjectURL);
  const h = location.hash.slice(1);
  $('v-list').hidden = h !== '';
  $('v-new').hidden = h !== 'ny';
  $('v-detail').hidden = !h.startsWith('k/');
  scrollTo(0, 0);
  if (h === 'ny') resetNew();
  else if (h.startsWith('k/')) await renderDetail(h.slice(2));
  else await renderList();
}
addEventListener('hashchange', route);
route();
