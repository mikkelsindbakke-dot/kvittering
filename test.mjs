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

assert.equal(confirmText(), 'Jeg bekræfter at have solgt varen på billedet til køber.');
assert.equal(confirmText({ amount: 5000 }), 'Jeg bekræfter at have solgt varen på billedet til køber for 5.000 kr., og at beløbet er modtaget.');
assert.equal(confirmText({ seller: ' Ole Hansen ', buyer: 'Mikkel', what: 'Pokémon booster box', amount: 5000 }),
  'Jeg, Ole Hansen, bekræfter at have solgt Pokémon booster box til Mikkel for 5.000 kr., og at beløbet er modtaget.');

console.log('ok');

// Underskrift på afstand
import { newRemote, parseRemote, seal, unseal } from './lib.js';
{
  const r = newRemote();
  assert.match(r.id, /^[\w-]{22}$/); assert.match(r.key, /^[\w-]{43}$/);
  assert.deepEqual(parseRemote(`${r.id}.${r.key}`), r);
  assert.equal(parseRemote('kort.nøgle'), null);
  const data = { what: 'Pokémon booster box', amount: 5000, photo: 'data:image/jpeg;base64,' + 'A'.repeat(200000) };
  const box = await seal(data, r.key);
  assert.deepEqual(await unseal(box.buffer, r.key), data);
  await assert.rejects(unseal(box.buffer, newRemote().key)); // forkert nøgle kan ikke åbne
  const tampered = box.slice(); tampered[20] ^= 1;
  await assert.rejects(unseal(tampered.buffer, r.key)); // ændrede data opdages
}
console.log('remote ok');

// MitID-token
import { verifyIdToken, jwtClaims } from './lib.js';
{
  const enc = o => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwks = { keys: [{ ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1' }] };
  const make = async (claims, key = privateKey) => {
    const hp = enc({ alg: 'RS256', kid: 'k1' }) + '.' + enc(claims);
    return hp + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(hp))).toString('base64url');
  };
  const opts = { issuer: 'https://x.test.idura.broker', audience: 'urn:app', nonce: 'handel1', jwks };
  const good = { iss: opts.issuer, aud: 'urn:app', nonce: 'handel1', identityscheme: 'dkmitid', name: 'Søren Ærø', birthdate: '1980-04-03' };
  assert.equal((await verifyIdToken(await make(good), opts)).name, 'Søren Ærø');
  assert.equal(jwtClaims(await make(good)).birthdate, '1980-04-03');
  await assert.rejects(verifyIdToken(await make({ ...good, nonce: 'anden' }), opts), /anden handel/);
  await assert.rejects(verifyIdToken(await make({ ...good, aud: 'urn:andet' }), opts), /modtager/);
  await assert.rejects(verifyIdToken(await make({ ...good, iss: 'https://ond' }), opts), /udsteder/);
  const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  await assert.rejects(verifyIdToken(await make(good, other.privateKey), opts), /falsk/);
  const t = (await make(good)).split('.'); t[1] = enc({ ...good, name: 'Snyder' });
  await assert.rejects(verifyIdToken(t.join('.'), opts), /falsk/);
}
console.log('mitid ok');
