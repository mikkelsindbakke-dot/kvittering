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
