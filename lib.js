// Ren logik uden DOM, så den kan testes med node (test.mjs).

const pad = n => String(n).padStart(2, '0');

export const fmtDateShort = d => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}`;
export const fmtDateLong = d => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} kl. ${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const defaultName = d => `Kvittering ${fmtDateShort(d)}`;
export const fmtKr = n => `${n.toLocaleString('da-DK', { maximumFractionDigits: 2 })} kr.`;

// "5.000", "5000", "5 000", "5000,50" -> tal. Tom -> null. Ugyldig -> NaN.
export function parseAmount(str) {
  const s = str.trim().replace(/\s/g, '').replace(/kr\.?$/i, '');
  if (s === '') return null;
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+(,\d{1,2})?$/.test(s)) return NaN;
  return Number(s.replace(/\./g, '').replace(',', '.'));
}

// Sælgers erklæring. Indeholder det, forsikringsselskaber beder om: navne, hvad der er købt, pris.
export function confirmText({ seller = '', buyer = '', what = '', amount = null } = {}) {
  const s = seller.trim(), b = buyer.trim(), w = what.trim();
  return `Jeg${s ? `, ${s},` : ''} bekræfter at have solgt ${w || 'varen på billedet'} til ${b || 'køber'}` +
    (amount == null ? '.' : ` for ${fmtKr(amount)}, og at beløbet er modtaget.`);
}

// ---------- Underskrift på afstand: kryptering i telefonen (AES-GCM) ----------
const b64u = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const rand = n => crypto.getRandomValues(new Uint8Array(n));
const aes = (key, use) => crypto.subtle.importKey('raw', unb64u(key), 'AES-GCM', false, [use]);

// id (22 tegn) kender serveren; key (43 tegn) står kun i linkets #-del.
export const newRemote = () => ({ id: b64u(rand(16)), key: b64u(rand(32)) });
export const parseRemote = s => { const m = /^([\w-]{22})\.([\w-]{43})$/.exec(s); return m && { id: m[1], key: m[2] }; };

export async function seal(obj, key) {
  const iv = rand(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aes(key, 'encrypt'), new TextEncoder().encode(JSON.stringify(obj)));
  const out = new Uint8Array(12 + ct.byteLength); out.set(iv); out.set(new Uint8Array(ct), 12);
  return out;
}
export async function unseal(buf, key) {
  const b = new Uint8Array(buf);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12) }, await aes(key, 'decrypt'), b.slice(12));
  return JSON.parse(new TextDecoder().decode(pt));
}
