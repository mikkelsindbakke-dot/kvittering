import { defaultName, fmtDateLong, fmtKr, parseAmount, confirmText, newRemote, parseRemote, seal, unseal, verifyIdToken, jwtClaims } from './lib.js';
import { qrcode } from './qrcode.mjs';

const RELAY = 'https://kvittering-relay.mikkelsindbakke.workers.dev'; // relay/worker.js
// shortcut: Iduras testmiljø (MitID-testbrugere). Skift til produktionsdomænet, når der er CVR og aftale.
const IDP = { issuer: 'https://kvittering.test.idura.broker', clientId: 'urn:my:application:identifier:67377' };

const $ = id => document.getElementById(id);
const say = text => { $('status').textContent = text; }; // læses op af VoiceOver/TalkBack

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
    tx.onerror = tx.onabort = () => rej(tx.error ?? new Error('Lageret er fuldt eller utilgængeligt'));
  });
}
const allReceipts = () => store('readonly', s => s.getAll());
const getReceipt = id => store('readonly', s => s.get(id));
const addReceipt = r => store('readwrite', s => s.add(r)); // add, ikke put: en gemt kvittering overskrives aldrig
const completeReceipt = r => store('readwrite', s => s.put(r)); // kun når en ventende kvittering får sælgers underskrift
const deleteReceipt = id => store('readwrite', s => s.delete(id));

navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
$('install-hint').hidden = standalone || !/iPhone|iPad/.test(navigator.userAgent);

// ---------- Billeder ----------
const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
const dataUrl = b => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = () => rej(f.error); f.readAsDataURL(b); });
const toBlob = (c, type, q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Billedet kunne ikke laves')), type, q));

// Gør billedet mindre før det gemmes (et telefonfoto er 3-5 MB).
async function shrink(blob, max, q = 0.85) {
  const img = await loadImg(URL.createObjectURL(blob));
  URL.revokeObjectURL(img.src);
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return toBlob(c, 'image/jpeg', q);
}

const urls = [];
const objUrl = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };

// ---------- Underskriftsfelt ----------
const sig = $('sig');
const sctx = sig.getContext('2d');
let hasInk = false, drawing = false, ink = 0, last = null;

function setupSig(keep) {
  const dpr = devicePixelRatio || 1;
  const w = sig.clientWidth, h = sig.clientHeight;
  if (!w) return; // skjult: sættes op, når den vises
  let old = null;
  if (keep && sig.width) { old = document.createElement('canvas'); old.width = sig.width; old.height = sig.height; old.getContext('2d').drawImage(sig, 0, 0); }
  sig.width = w * dpr; sig.height = h * dpr;
  if (old) sctx.drawImage(old, 0, 0, sig.width, sig.height);
  sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sctx.lineWidth = 2.5; sctx.lineCap = sctx.lineJoin = 'round'; sctx.strokeStyle = '#111';
}
function clearSig() { setupSig(false); hasInk = false; ink = 0; updateSave(); }
// Drejes telefonen, skaleres underskriften med i stedet for at forsvinde.
let sigW = 0;
new ResizeObserver(() => { if (sig.clientWidth && sig.clientWidth !== sigW) { setupSig(sigW > 0); sigW = sig.clientWidth; } }).observe(sig);

const pt = e => { const b = sig.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
sig.addEventListener('pointerdown', e => {
  drawing = true; sig.setPointerCapture(e.pointerId);
  last = pt(e);
  sctx.beginPath(); sctx.moveTo(...last); sctx.lineTo(last[0] + 0.1, last[1]); sctx.stroke();
});
sig.addEventListener('pointermove', e => {
  if (!drawing) return;
  sctx.beginPath(); sctx.moveTo(...last);
  for (const ev of e.getCoalescedEvents?.() ?? [e]) {
    const p = pt(ev);
    ink += Math.hypot(p[0] - last[0], p[1] - last[1]);
    sctx.lineTo(...p); last = p;
  }
  sctx.stroke(); // kun det nye stykke tegnes, så stregen ikke bliver tungere
  if (!hasInk && ink > 30) { hasInk = true; updateSave(); } // et enkelt tryk er ikke en underskrift
});
for (const t of ['pointerup', 'pointercancel']) sig.addEventListener(t, () => { drawing = false; });
$('sig-clear').onclick = clearSig;

// ---------- Ny kvittering ----------
let photoBlob = null, newDate = null, saving = false;
const CAMERA = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';

function resetNew() {
  photoBlob = null; newDate = new Date(); saving = false; remote = null;
  resetMitid(); closeQr();
  const box = $('photo-box');
  box.classList.remove('has');
  box.innerHTML = CAMERA + '<span>Tag billede af varen</span>';
  for (const id of ['amount', 'name', 'serial', 'seller-name', 'seller-addr']) $(id).value = '';
  for (const r of document.querySelectorAll('[name=pay]')) r.checked = false;
  const buyer = JSON.parse(localStorage.getItem('buyer') || '{}'); // huskes fra sidste kvittering
  $('buyer-name').value = buyer.name || ''; $('buyer-addr').value = buyer.address || '';
  $('buyer-box').open = !buyer.name;
  updateBuyerSum();
  $('new-date').textContent = fmtDateLong(newDate);
  updateConfirm();
  requestAnimationFrame(clearSig); // canvas har først en størrelse, når sektionen er synlig
}

function updateConfirm() {
  const a = parseAmount($('amount').value);
  const bad = Number.isNaN(a);
  $('amount-err').hidden = !bad;
  $('amount').setAttribute('aria-invalid', bad);
  $('confirm-text').textContent = confirmText(fields(bad ? null : a));
  updateSave();
}
const val = id => $(id).value.trim();
const fields = amount => ({ seller: val('seller-name'), buyer: val('buyer-name'), what: val('name'), amount });
function updateBuyerSum() { $('buyer-sum').textContent = val('buyer-name') || 'Skriv dit navn'; }
function missing() {
  if (signing?.deal.mode === 'mitid') return []; // sælger skal kun bekræfte med MitID
  const m = [];
  if (!photoBlob) m.push('billede');
  if (Number.isNaN(parseAmount($('amount').value))) m.push('gyldigt beløb');
  if (!val('buyer-name')) m.push('dit navn');
  if (!val('seller-name')) m.push('sælgers navn');
  if (!hasInk) m.push('underskrift');
  return m;
}
function updateSave() {
  const m = missing();
  for (const [btn, why] of [['save', 'save-why'], ['sign-send', 'sign-why']]) {
    $(btn).setAttribute('aria-disabled', m.length > 0 || saving);
    $(why).textContent = m.length ? 'Mangler: ' + m.join(', ') : '';
  }
}
// Forklar hvad der mangler og gå til det første, i stedet for at gøre ingenting.
function explain(m) {
  say('Mangler: ' + m.join(', '));
  if (m[0] === 'dit navn') $('buyer-box').open = true;
  const target = { billede: $('photo-box'), underskrift: sig, 'gyldigt beløb': $('amount'), 'dit navn': $('buyer-name'), 'sælgers navn': $('seller-name') }[m[0]];
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (target.tagName === 'INPUT') target.focus({ preventScroll: true });
}
for (const id of ['amount', 'name', 'buyer-name', 'seller-name']) $(id).addEventListener('input', updateConfirm);
$('buyer-name').addEventListener('input', updateBuyerSum);
// Enter hopper til næste felt, så tastaturet ikke skal lukkes undervejs.
const nextOf = { name: 'amount', amount: 'serial', 'buyer-name': 'buyer-addr', 'seller-name': 'seller-addr' };
for (const el of document.querySelectorAll('#v-new input[type=text]'))
  el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); nextOf[el.id] ? $(nextOf[el.id]).focus() : el.blur(); } });

$('photo-box').onclick = () => $('photo-input').click();
$('photo-input').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const box = $('photo-box');
  box.textContent = 'Behandler billede…';
  try {
    photoBlob = await shrink(file, 1600);
  } catch {
    photoBlob = null;
    box.innerHTML = CAMERA + '<span>Billedet kunne ikke læses. Prøv igen.</span>';
    updateSave();
    return;
  }
  const img = new Image(); img.src = URL.createObjectURL(photoBlob); img.alt = 'Billede af varen. Tryk for at tage et nyt';
  box.classList.add('has');
  box.replaceChildren(img);
  updateSave();
};

$('save').onclick = async () => {
  const m = missing();
  if (m.length) return explain(m);
  if (saving) return;
  saving = true; updateSave();
  try {
    const amount = parseAmount($('amount').value);
    const buyer = { name: val('buyer-name'), address: val('buyer-addr') };
    localStorage.setItem('buyer', JSON.stringify(buyer));
    await addReceipt({
      id: crypto.randomUUID(),
      name: val('name') || defaultName(newDate),
      what: val('name'),
      createdAt: newDate.toISOString(),
      amount,
      serial: val('serial'),
      payment: document.querySelector('[name=pay]:checked')?.value ?? '',
      buyer,
      seller: { name: val('seller-name'), address: val('seller-addr') },
      confirmText: confirmText(fields(amount)), // ordret som sælger så den
      photo: photoBlob,
      thumb: await shrink(photoBlob, 192, 0.8),
      signature: await toBlob(sig, 'image/png'),
      mitid: mitidRecord(mitidToken),
    });
  } catch (err) {
    saving = false; updateSave();
    alert('Kvitteringen kunne ikke gemmes: ' + err.message);
    return;
  }
  say('Kvittering gemt');
  await showSaved();
  goHome();
};

// Stort "Gemt"-flueben, der forsvinder af sig selv.
function showSaved(text = 'Kvittering gemt') {
  const el = $('saved');
  $('saved-text').textContent = text;
  el.hidden = false;
  navigator.vibrate?.(20);
  const ms = matchMedia('(prefers-reduced-motion: reduce)').matches ? 900 : 1300;
  return new Promise(res => setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => { el.hidden = true; el.classList.remove('out'); res(); }, 250);
  }, ms));
}

// ---------- Underskrift på afstand ----------
// Køber lægger handlen krypteret på relay-serveren og deler et link; nøglen står kun i linkets #-del.
// Køberens app henter selv underskriften, når den åbnes (et link ind i en hjemmeskærms-app virker ikke på iPhone).
const linkOf = rm => `${location.origin}${location.pathname}#u/${rm.id}.${rm.key}`;
const relay = (path, init) => fetch(RELAY + path, init);

// Del-arket skal åbnes direkte fra trykket (iOS), så det kaldes før noget andet ventes på.
async function shareLink(url, what) {
  const text = `Vil du bekræfte, at du har solgt ${what || 'varen'} til mig? Du skriver under med fingeren, det tager et minut.`;
  if (navigator.share) {
    try { await navigator.share({ title: 'Bekræft salg', text, url }); return true; }
    catch (err) { if (err.name === 'AbortError') return false; }
  }
  try { await navigator.clipboard.writeText(url); } catch { prompt('Kopiér linket og send det til sælger:', url); return true; }
  alert('Linket er kopieret. Send det til sælger på SMS, Messenger eller mail.');
  return true;
}

let remote = null; // genbruges, hvis afsendelsen fejler, så et allerede delt link kommer til at virke
$('remote-btn').onclick = async () => {
  const m = missing().filter(x => x !== 'sælgers navn' && x !== 'underskrift');
  if (m.length) return explain(m);
  if (saving) return;
  saving = true; updateSave();
  remote ??= newRemote();
  const rm = remote, base = dealBase(), { buyer } = base;
  const upload = (async () => {
    const box = await seal({ ...base, photo: await dataUrl(await shrink(photoBlob, 900, 0.8)) }, rm.key);
    const res = await relay('/d/' + rm.id, { method: 'PUT', body: box });
    if (!res.ok && res.status !== 409) throw new Error('serveren svarede ' + res.status); // 409: lagt op ved et tidligere forsøg
  })();
  upload.catch(() => {}); // fejlen håndteres nedenfor
  const shared = await shareLink(linkOf(rm), base.what);
  try { await upload; } catch (err) {
    saving = false; updateSave();
    alert(`Handlen kunne ikke sendes (${err.message}). Tjek internettet og tryk "Send et link" igen.` + (shared ? ' Linket, du allerede har sendt, virker, når det lykkes.' : ''));
    return;
  }
  if (!shared) { // fortrudt: ryd op, så en ændret handel får et nyt link
    relay('/d/' + rm.id, { method: 'DELETE' }).catch(() => {});
    remote = null; saving = false; updateSave();
    return;
  }
  try {
    localStorage.setItem('buyer', JSON.stringify(buyer));
    await addReceipt({
      id: crypto.randomUUID(), name: base.what || defaultName(newDate), ...base,
      seller: null, confirmText: '', photo: photoBlob, mitid: mitidRecord(mitidToken), thumb: await shrink(photoBlob, 192, 0.8), signature: null, remote: rm,
    });
  } catch (err) {
    saving = false; updateSave();
    alert('Kvitteringen kunne ikke gemmes: ' + err.message);
    return;
  }
  remote = null;
  say('Link sendt. Kvitteringen venter på sælgers underskrift.');
  await showSaved('Link sendt');
  goHome();
};

// Hent underskrifter til ventende kvitteringer. Returnerer antal nye.
let checking = null;
function checkPending() { return checking ??= doCheck().finally(() => { checking = null; }); }
async function doCheck() {
  let n = 0;
  for (const r of (await allReceipts()).filter(r => r.remote)) {
    const res = await relay('/r/' + r.remote.id).catch(() => null);
    if (!res?.ok) continue;
    try {
      const a = await unseal(await res.arrayBuffer(), r.remote.key);
      // Data fra sælgers telefon: tjek formen, før den gemmes.
      if (typeof a.seller?.name !== 'string' || !a.seller.name.trim() || typeof a.confirmText !== 'string' || !/^data:image\/png;base64,/.test(a.signature)) throw new Error('ugyldigt svar');
      const { remote: rm, ...rest } = r;
      let mitid = rest.mitid;
      if (a.mitid) {
        try { await checkMitid(a.mitid, rm.id); mitid = mitidRecord(a.mitid); }
        catch (err) { console.warn('MitID-beviset blev afvist', err); }
      }
      await completeReceipt({
        ...rest, mitid, seller: { name: a.seller.name.slice(0, 200), address: String(a.seller.address ?? '').slice(0, 300) },
        confirmText: a.confirmText.slice(0, 1000), signature: await (await fetch(a.signature)).blob(), signedAt: new Date(a.signedAt || Date.now()).toISOString(),
      });
      relay('/d/' + rm.id, { method: 'DELETE' }).catch(() => {});
      n++;
    } catch (err) { console.warn('Underskrift kunne ikke læses', err); }
  }
  if (n) { say(n === 1 ? 'Sælger har skrevet under' : `${n} sælgere har skrevet under`); navigator.vibrate?.(20); }
  return n;
}
async function refreshPending() {
  if (!(await checkPending())) return;
  const h = location.hash.slice(1);
  if (h === '') renderList();
  else if (h.startsWith('k/')) renderDetail(h.slice(2));
}
addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshPending(); });

// Sælgers side: åbnet fra linket, typisk i Safari/Chrome på sælgers egen telefon.
let signing = null;
async function openSign(s) {
  const rm = parseRemote(s);
  if (!rm) return 'Linket er ufuldstændigt. Bed køber om at sende det igen.';
  let deal;
  try {
    const res = await relay('/d/' + rm.id);
    if (res.status === 404) return 'Linket er udløbet eller allerede brugt. Er det helt nyt, så prøv igen om et minut.';
    if (!res.ok) throw new Error();
    deal = await unseal(await res.arrayBuffer(), rm.key);
  } catch { return 'Handlen kunne ikke hentes. Tjek internettet og prøv igen.'; }
  // Data fra et link: tjek formen, så et lavet link ikke kan få sælgers telefon til at hente fremmede adresser.
  const str = v => v == null || typeof v === 'string';
  if (!/^data:image\/jpeg;base64,/.test(deal?.photo) || !(deal.amount == null || Number.isFinite(deal.amount))
      || ![deal.what, deal.serial, deal.payment, deal.buyer?.name, deal.buyer?.address].every(str))
    return 'Linket indeholder en ugyldig handel. Bed køber om at sende et nyt.';
  signing = { rm, deal };
  resetMitid();
  const qrMode = deal.mode === 'mitid';
  $('s-slot').hidden = qrMode;
  $('s-privacy').textContent = (qrMode ? 'Dit navn og din fødselsdato fra MitID' : 'Navn, adresse og underskrift') + ' sendes krypteret til køber. Serveren kan ikke læse dem og sletter dem senest efter 7 dage.';
  $('sign-send').textContent = qrMode ? 'Bekræft med MitID' : 'Underskriv og send';
  // Udfyld købers felter i den skjulte formular, så bekræftelsesteksten og tjekket genbruges.
  newDate = new Date(); saving = false;
  photoBlob = await (await fetch(deal.photo)).blob();
  $('name').value = deal.what || '';
  $('amount').value = deal.amount == null ? '' : deal.amount.toLocaleString('da-DK');
  $('serial').value = deal.serial || '';
  $('buyer-name').value = deal.buyer?.name || ''; $('buyer-addr').value = deal.buyer?.address || '';
  $('seller-name').value = ''; $('seller-addr').value = '';
  $('new-date').textContent = fmtDateLong(newDate);
  $('s-intro').textContent = qrMode ? `${deal.buyer?.name || 'Køber'} beder dig bekræfte med MitID, at det er dig, der sælger dette.`
    : `${deal.buyer?.name || 'Køber'} beder dig bekræfte, at du har solgt dette. Skriv dit navn og skriv under med fingeren.`;
  $('s-photo').src = objUrl(photoBlob);
  $('s-amount-row').hidden = deal.amount == null;
  $('s-amount').textContent = deal.amount == null ? '' : fmtKr(deal.amount);
  fillFacts($('s-facts'), [['Hvad', deal.what], ['Køber', deal.buyer?.name], ['Serienr.', deal.serial], ['Betalt med', deal.payment]].filter(([, v]) => v));
  updateConfirm();
  return null;
}
$('sign-send').onclick = async () => {
  const qrMode = signing?.deal.mode === 'mitid';
  if (qrMode && !mitidToken) return startMitid();
  const m = missing();
  if (m.length) return explain(m);
  if (saving || !signing) return;
  saving = true; updateSave();
  const { rm, deal } = signing;
  try {
    const box = await seal(qrMode ? { mitid: mitidToken } : {
      seller: { name: val('seller-name'), address: val('seller-addr') },
      confirmText: confirmText(fields(deal.amount)),
      signature: await dataUrl(await toBlob(sig, 'image/png')),
      signedAt: new Date().toISOString(),
      mitid: mitidToken ?? undefined,
    }, rm.key);
    const res = await relay('/r/' + rm.id, { method: 'PUT', body: box });
    if (res.status === 409) throw new Error('der er allerede skrevet under på denne handel');
    if (res.status === 404) throw new Error('linket er udløbet');
    if (!res.ok) throw new Error('serveren svarede ' + res.status);
  } catch (err) {
    saving = false; updateSave();
    alert('Underskriften kunne ikke sendes: ' + err.message);
    return;
  }
  say('Underskriften er sendt');
  await showSaved('Sendt');
  signing = null;
  showMsg('Tak!', qrMode ? `Du er bekræftet med MitID over for ${deal.buyer?.name || 'køber'}. Du kan lukke siden nu.`
    : `Underskriften er sendt til ${deal.buyer?.name || 'køber'}. Du kan lukke siden nu.`, true);
};

// ---------- MitID ----------
// Sælger bruger altid MitID på sin egen telefon: ved et link direkte, ved et møde via en QR-kode på købers telefon.
// Svaret (et id_token signeret af Idura) går krypteret via relay-serveren, og købers app tjekker det selv.
let mitidToken = null, jwksP = null;
const birth = b => typeof b === 'string' ? b.split('-').reverse().join('.') : '';
const mitidRecord = t => { if (!t) return undefined; const c = jwtClaims(t); return { token: t, name: c.name, birthdate: c.birthdate }; };
async function checkMitid(token, nonce) {
  jwksP ??= fetch(IDP.issuer + '/.well-known/jwks').then(r => r.ok ? r.json() : Promise.reject(new Error('nøgler kunne ikke hentes')));
  try { return await verifyIdToken(token, { issuer: IDP.issuer, audience: IDP.clientId, nonce, jwks: await jwksP }); }
  catch (err) { jwksP = null; throw err; }
}
function resetMitid() {
  mitidToken = null;
  $('seller-name').readOnly = false;
  $('mitid-ok').hidden = true; $('mitid-btn').hidden = false;
}
function setMitid(token, claims) {
  mitidToken = token;
  $('seller-name').value = claims.name; $('seller-name').readOnly = true; // navnet kommer fra MitID
  $('mitid-ok').textContent = `✓ Bekræftet med MitID: ${claims.name}` + (claims.birthdate ? `, f. ${birth(claims.birthdate)}` : '');
  $('mitid-ok').hidden = false; $('mitid-btn').hidden = true;
  updateConfirm();
}
$('mitid-btn').onclick = () => signing ? startMitid() : startQr();

// Sælgers telefon: videre til MitID. Det udfyldte gemmes i fanen, så intet går tabt på vejen.
function startMitid() {
  const state = newRemote().id;
  sessionStorage.setItem('mitid', JSON.stringify({ state, hash: location.hash, name: val('seller-name'), addr: val('seller-addr'), sig: hasInk ? sig.toDataURL('image/png') : null }));
  const q = new URLSearchParams({
    client_id: IDP.clientId, redirect_uri: location.origin + location.pathname, response_type: 'id_token', response_mode: 'fragment',
    scope: 'openid', acr_values: 'urn:grn:authn:dk:mitid:substantial', nonce: signing.rm.id, state, ui_locales: 'da',
  });
  location.assign(`${IDP.issuer}/oauth2/authorize?${q}`);
}
// Tilbage fra MitID: #id_token=…&state=… (eller #error=…)
function mitidCallback(h) {
  const p = new URLSearchParams(h), d = JSON.parse(sessionStorage.getItem('mitid') || 'null');
  if (!d || !d.state || p.get('state') !== d.state) return false;
  Object.assign(d, { state: null, token: p.get('id_token'), error: p.get('error_description') || p.get('error') });
  sessionStorage.setItem('mitid', JSON.stringify(d));
  location.replace(d.hash); // siden bygges op igen, og restoreMitid fylder ud
  return true;
}
async function restoreMitid() {
  const d = JSON.parse(sessionStorage.getItem('mitid') || 'null');
  if (!d || d.state || d.hash !== location.hash) return;
  sessionStorage.removeItem('mitid');
  $('seller-name').value = d.name || ''; $('seller-addr').value = d.addr || '';
  if (d.sig) { sctx.drawImage(await loadImg(d.sig), 0, 0, sig.clientWidth, sig.clientHeight); hasInk = true; }
  updateConfirm();
  if (!d.token) { alert('MitID blev ikke gennemført' + (d.error ? ': ' + d.error : '.')); return; }
  setMitid(d.token, jwtClaims(d.token));
  if (signing?.deal.mode === 'mitid') $('sign-send').click(); // QR: send svaret med det samme
}

// Købers telefon: vis en QR-kode, som sælger scanner, og vent på svaret.
let qr = null;
function dealBase() {
  return { what: val('name'), amount: parseAmount($('amount').value), serial: val('serial'), payment: document.querySelector('[name=pay]:checked')?.value ?? '',
           buyer: { name: val('buyer-name'), address: val('buyer-addr') }, createdAt: newDate.toISOString() };
}
async function startQr() {
  const m = missing().filter(x => x !== 'sælgers navn' && x !== 'underskrift');
  if (m.length) return explain(m);
  const rm = newRemote();
  qr = { rm };
  $('qr-code').replaceChildren(); $('qr-status').textContent = 'Gør klar…'; $('qr').hidden = false;
  $('qr-cancel').focus();
  try {
    const box = await seal({ ...dealBase(), mode: 'mitid', photo: await dataUrl(await shrink(photoBlob, 600, 0.75)) }, rm.key);
    const res = await relay('/d/' + rm.id, { method: 'PUT', body: box });
    if (!res.ok) throw new Error('serveren svarede ' + res.status);
  } catch (err) { if (qr?.rm === rm) { closeQr(); alert('MitID kunne ikke startes: ' + err.message); } return; }
  if (qr?.rm !== rm) return; // annulleret imens
  const code = qrcode(0, 'M'); code.addData(linkOf(rm)); code.make();
  $('qr-code').innerHTML = code.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  $('qr-code').firstElementChild?.setAttribute('aria-label', 'QR-kode til sælger');
  $('qr-status').textContent = 'Venter på sælger…';
  while (qr?.rm === rm) {
    await new Promise(r => setTimeout(r, 2500));
    if (qr?.rm !== rm) return;
    const res = await relay('/r/' + rm.id).catch(() => null);
    if (!res?.ok) continue;
    try {
      const { mitid } = await unseal(await res.arrayBuffer(), rm.key);
      setMitid(mitid, await checkMitid(mitid, rm.id));
      closeQr();
      say('Sælger er bekræftet med MitID'); navigator.vibrate?.(20);
    } catch (err) {
      closeQr();
      alert('MitID-beviset kunne ikke godkendes (' + err.message + '). Prøv igen.');
    }
    return;
  }
}
function closeQr() {
  if (qr) relay('/d/' + qr.rm.id, { method: 'DELETE' }).catch(() => {});
  qr = null; $('qr').hidden = true;
}
$('qr-cancel').onclick = closeQr;

// ---------- Oversigt ----------
let listScroll = 0;
async function renderList() {
  const items = (await allReceipts()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  $('empty').hidden = items.length > 0;
  $('count').textContent = items.length ? `${items.length} stk.` : '';
  $('list').replaceChildren(...items.map(r => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.className = 'card-link'; a.href = '#k/' + r.id;
    a.innerHTML = '<img alt="" loading="lazy" decoding="async"><span class="t"><b></b><span class="label num"></span></span><span class="amt num"></span>';
    a.querySelector('img').src = objUrl(r.thumb ?? r.photo); // ældre kvitteringer har ingen thumb
    a.querySelector('b').textContent = r.name;
    const lab = a.querySelector('.label');
    lab.textContent = r.remote ? 'Venter på underskrift' : fmtDateLong(new Date(r.createdAt));
    lab.classList.toggle('wait', !!r.remote);
    a.querySelector('.amt').textContent = r.amount == null ? '' : fmtKr(r.amount);
    li.append(a);
    return li;
  }));
}

// ---------- Én kvittering ----------
async function renderDetail(id) {
  const r = await getReceipt(id);
  if (!r) return false;
  $('d-name').textContent = r.name;
  $('d-photo').src = objUrl(r.photo);
  const pending = !!r.remote;
  $('d-sig-box').hidden = $('d-confirm').hidden = pending;
  $('d-badge').toggleAttribute('hidden', pending); // SVG har ingen .hidden-egenskab
  $('d-wait').hidden = !pending;
  if (pending) {
    const old = Date.now() - new Date(r.createdAt) > 7 * 864e5;
    $('d-wait').textContent = old ? 'Linket til sælger er udløbet efter 7 dage. Slet kvitteringen og lav en ny.'
      : 'Venter på sælgers underskrift. Den kommer automatisk, når sælger har skrevet under.';
  } else $('d-sig').src = objUrl(r.signature);
  $('d-date').textContent = fmtDateLong(new Date(r.createdAt));
  $('d-amount-row').hidden = r.amount == null;
  $('d-amount').textContent = r.amount == null ? '' : fmtKr(r.amount);
  $('d-confirm').textContent = r.confirmText;
  fillFacts($('d-facts'), facts(r));
  $('d-delete').onclick = async () => {
    if (!confirm(`Slet "${r.name}"? Det kan ikke fortrydes.`)) return;
    try { await deleteReceipt(r.id); } catch (err) { alert('Kunne ikke slette: ' + err.message); return; }
    if (r.remote) relay('/d/' + r.remote.id, { method: 'DELETE' }).catch(() => {});
    say('Kvittering slettet');
    goHome();
  };

  const btn = $('d-share');
  if (pending) {
    btn.setAttribute('aria-disabled', 'false'); btn.textContent = 'Send linket igen';
    btn.onclick = () => shareLink(linkOf(r.remote), r.what);
    return true;
  }
  // Billedet laves på forhånd: iOS kræver, at navigator.share kaldes direkte fra trykket.
  let file = null;
  btn.setAttribute('aria-disabled', 'true'); btn.textContent = 'Forbereder…';
  shareFile(r).then(f => { file = f; btn.setAttribute('aria-disabled', 'false'); btn.textContent = 'Del kvittering'; },
                    () => { btn.textContent = 'Kan ikke dele'; });
  btn.onclick = async () => {
    if (!file) return;
    try {
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: r.name });
      else { const a = document.createElement('a'); a.href = objUrl(file); a.download = file.name; a.click(); }
    } catch (err) {
      if (err.name !== 'AbortError') alert('Kunne ikke dele: ' + err.message);
    }
  };
  return true;
}

// Oplysningerne på kvitteringen, i den rækkefølge de vises. Ældre kvitteringer har ikke alle felter.
function facts(r) {
  const party = p => p?.name ? p.name + (p.address ? ', ' + p.address : '') : '';
  const signed = r.signedAt ? fmtDateLong(new Date(r.signedAt)) + ', på afstand' : '';
  const mitid = r.mitid ? `✓ ${r.mitid.name}` + (r.mitid.birthdate ? `, f. ${birth(r.mitid.birthdate)}` : '') : '';
  return [['Sælger', party(r.seller)], ['MitID', mitid], ['Køber', party(r.buyer)], ['Serienr.', r.serial], ['Betalt med', r.payment], ['Underskrevet', signed]]
    .filter(([, v]) => v);
}
function fillFacts(dl, rows) {
  dl.replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = k; dd.textContent = v; return [dt, dd];
  }));
}

// Samler kvitteringen til ét billede i samme stil som skærmen, så det kan sendes på SMS/mail.
async function shareFile(r) {
  const W = 1080, M = 48, P = 64, CW = W - 2 * M, IW = W - 2 * M - 2 * P;
  const photo = await loadImg(objUrl(r.photo));
  const signature = await loadImg(objUrl(r.signature));
  const ph = Math.round(IW * 3 / 4);
  const sh = Math.round(signature.naturalHeight * IW / signature.naturalWidth);
  const c = document.createElement('canvas');
  const x = c.getContext('2d');
  const font = (size, weight = 400) => `${weight} ${size}px -apple-system, system-ui, "Segoe UI", Roboto, sans-serif`;
  x.font = font(34);
  const lines = wrap(x, r.confirmText, IW);
  const LW = 210; // labelkolonne
  const factRows = facts(r).map(([k, v]) => [k, wrap(x, v, IW - LW)]);
  const factsH = factRows.length ? 32 + factRows.reduce((h, [, ls]) => h + ls.length * 44 + 12, 0) : 0;
  const hasAmt = r.amount != null;
  const cardH = P + 150 + 30 + 60 + 40 + 40 + 40 + ph + (hasAmt ? 32 + 110 : 0) + factsH + 40 + lines.length * 48 + 20 + sh + 16 + 40 + P;
  c.width = W; c.height = cardH + 2 * M;

  x.fillStyle = '#EFF1EE'; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = '#fff'; rrect(x, M, M, CW, cardH, 48); x.fill();
  x.textBaseline = 'top'; x.textAlign = 'center';
  let y = M + P;
  // flueben
  x.fillStyle = '#E3F1DA'; x.beginPath(); x.arc(W / 2, y + 75, 75, 0, 7); x.fill();
  x.fillStyle = '#4E9A2F'; x.beginPath(); x.arc(W / 2, y + 75, 54, 0, 7); x.fill();
  x.strokeStyle = '#fff'; x.lineWidth = 12; x.lineCap = x.lineJoin = 'round';
  x.beginPath(); x.moveTo(W / 2 - 24, y + 76); x.lineTo(W / 2 - 7, y + 93); x.lineTo(W / 2 + 27, y + 58); x.stroke();
  y += 150 + 30;
  x.fillStyle = '#1A1D1B'; x.font = font(48, 700); x.fillText(r.name, W / 2, y, IW); y += 60;
  x.fillStyle = '#62665F'; x.font = font(32); x.fillText(fmtDateLong(new Date(r.createdAt)), W / 2, y); y += 40 + 40;
  // riv-af-linje
  x.strokeStyle = '#DCE0DA'; x.lineWidth = 3; x.setLineDash([16, 12]);
  x.beginPath(); x.moveTo(M + P, y); x.lineTo(W - M - P, y); x.stroke(); x.setLineDash([]);
  x.fillStyle = '#EFF1EE';
  for (const cx of [M, W - M]) { x.beginPath(); x.arc(cx, y, 22, 0, 7); x.fill(); }
  y += 40;
  x.save(); rrect(x, M + P, y, IW, ph, 32); x.clip();
  const k = Math.max(IW / photo.naturalWidth, ph / photo.naturalHeight); // "cover"
  x.drawImage(photo, M + P + (IW - photo.naturalWidth * k) / 2, y + (ph - photo.naturalHeight * k) / 2, photo.naturalWidth * k, photo.naturalHeight * k);
  x.restore(); y += ph;
  x.textAlign = 'left';
  if (hasAmt) {
    y += 32;
    x.fillStyle = '#F4F6F3'; rrect(x, M + P, y, IW, 110, 28); x.fill();
    x.fillStyle = '#62665F'; x.font = font(30, 500); x.textBaseline = 'middle'; x.fillText('Beløb', M + P + 32, y + 55);
    x.fillStyle = '#1A1D1B'; x.font = font(52, 700); x.textAlign = 'right'; x.fillText(fmtKr(r.amount), W - M - P - 32, y + 55);
    x.textAlign = 'left'; x.textBaseline = 'top'; y += 110;
  }
  if (factRows.length) {
    y += 32;
    for (const [k, ls] of factRows) {
      x.fillStyle = '#62665F'; x.font = font(28, 500); x.fillText(k, M + P, y + 4);
      x.fillStyle = '#1A1D1B'; x.font = font(34);
      for (const l of ls) { x.fillText(l, M + P + LW, y); y += 44; }
      y += 12;
    }
  }
  y += 40;
  x.fillStyle = '#1A1D1B'; x.font = font(34);
  for (const l of lines) { x.fillText(l, M + P, y); y += 48; }
  y += 20;
  x.drawImage(signature, M + P, y, IW, sh); y += sh;
  x.fillRect(M + P, y, IW, 2); y += 16;
  x.fillStyle = '#62665F'; x.font = font(28, 500); x.fillText('Sælgers underskrift', M + P, y);

  return new File([await toBlob(c, 'image/jpeg', 0.9)], r.name.replace(/[^\p{L}\p{N} .-]/gu, '') + '.jpg', { type: 'image/jpeg' });
}
function rrect(x, l, t, w, h, rad) { x.beginPath(); x.roundRect ? x.roundRect(l, t, w, h, rad) : x.rect(l, t, w, h); }
function wrap(ctx, text, max) {
  const out = []; let line = '';
  for (const w of text.split(' ')) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > max && line) { out.push(line); line = w; } else line = t;
  }
  return out.concat(line);
}

// ---------- Navigation ----------
// Tilbage til forsiden uden at efterlade en ekstra historik-post (Androids tilbage-knap / iOS-swipe).
let cameFromList = false;
function goHome() { if (cameFromList) history.back(); else location.replace('#'); }
$('new-btn').onclick = () => { location.hash = 'ny'; };
for (const b of document.querySelectorAll('[data-home]')) b.onclick = goHome;

const TITLES = { list: 'Kvitteringer', new: 'Ny kvittering', sign: 'Bekræft salg' };
const VIEWS = ['list', 'new', 'detail', 'sign', 'msg'];
function show(view) {
  for (const v of VIEWS) $('v-' + v).hidden = v !== view;
  // Underskriftskortet bruges både af køber (ny kvittering) og sælger (link).
  if (view === 'sign') $('s-slot').append($('sign-card'));
  else if (view === 'new') $('v-new').querySelector('.bar').before($('sign-card'));
}
function showMsg(title, text, ok) {
  $('m-title').textContent = title; $('m-text').textContent = text; $('m-badge').toggleAttribute('hidden', !ok);
  show('msg'); document.title = title; scrollTo(0, 0);
  $('m-title').focus({ preventScroll: true });
}
let prevHash = location.hash.slice(1), firstRoute = true;
async function route() {
  const h = location.hash.slice(1);
  if (/(^|&)(id_token|error|state)=/.test(h)) { if (!mitidCallback(h)) { firstRoute = false; showMsg('MitID blev afbrudt', 'Åbn linket fra køber igen og prøv på ny.', false); } return; }
  closeQr();
  if (prevHash === '') listScroll = scrollY;
  cameFromList = prevHash === '' && h !== '';
  prevHash = h;
  urls.splice(0).forEach(URL.revokeObjectURL);

  let view = 'list';
  if (h === 'ny') { view = 'new'; }
  else if (h.startsWith('k/')) { view = 'detail'; if (!(await renderDetail(h.slice(2)))) { location.replace('#'); return; } }
  else if (h.startsWith('u/')) { view = 'sign'; const err = await openSign(h.slice(2)); if (err) { firstRoute = false; return showMsg('Linket virker ikke', err, false); } }
  else { await renderList(); refreshPending(); }

  // Vis først, når indholdet er sat, så gammelt indhold ikke blinker.
  show(view);
  if (view === 'new') resetNew();
  if (view === 'sign') requestAnimationFrame(() => { clearSig(); restoreMitid(); });
  document.title = TITLES[view] ?? $('d-name').textContent;
  scrollTo(0, view === 'list' ? listScroll : 0);
  if (!firstRoute) $('v-' + view).querySelector('h1').focus({ preventScroll: true }); // skærmlæser starter ved overskriften
  firstRoute = false;
}
addEventListener('hashchange', route);
route();
