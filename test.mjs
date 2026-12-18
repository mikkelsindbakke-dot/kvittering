// Kør: node test.mjs
import assert from 'node:assert/strict';
import { defaultName, fmtDateLong, parseAmount, confirmText } from './lib.js';

const d = new Date(2026, 4, 5, 9, 7);
assert.equal(defaultName(d), 'Kvittering 05.05.26');
assert.equal(fmtDateLong(d), '05.05.2026 kl. 09:07');

assert.equal(parseAmount(''), null);
assert.equal(parseAmount('  '), null);
assert.equal(parseAmount('5000'), 5000);
assert.equal(parseAmount('5.000'), 5000);
assert.equal(parseAmount('5 000'), 5000);
assert.equal(parseAmount('5000,50'), 5000.5);
assert.equal(parseAmount('1.250.000 kr.'), 1250000);
assert.ok(Number.isNaN(parseAmount('abc')));
assert.ok(Number.isNaN(parseAmount('50.00')));   // tvetydigt: afvis hellere end gæt
assert.ok(Number.isNaN(parseAmount('-5')));

assert.equal(confirmText(5000), 'Jeg bekræfter at have solgt varen på billedet til køber for 5.000 kr.');
assert.equal(confirmText(null), 'Jeg bekræfter at have solgt varen på billedet til køber.');

console.log('ok');
