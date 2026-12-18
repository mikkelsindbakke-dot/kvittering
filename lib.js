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

export const confirmText = amount =>
  amount == null
    ? 'Jeg bekræfter at have solgt varen på billedet til køber.'
    : `Jeg bekræfter at have solgt varen på billedet til køber for ${fmtKr(amount)}`; // "kr." afslutter sætningen
