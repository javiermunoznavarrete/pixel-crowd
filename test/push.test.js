// Pixel Crowd — Copyright (c) 2026 Javier Julian Muñoz Navarrete
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0 (ver LICENSE.md)
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const push = require('../push');

// Un "teléfono" de prueba: su par de claves y su secreto, como los entrega pushManager.subscribe()
function telefono() {
  const ecdh = crypto.createECDH('prime256v1');
  const publica = ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: publica.toString('base64url'), auth: auth.toString('base64url') } } };
}

// Descifrado del lado del teléfono (RFC 8291), para comprobar el cifrado del servidor
function descifrar(cuerpo, t) {
  const sal = cuerpo.subarray(0, 16), largoId = cuerpo[20], asPublica = cuerpo.subarray(21, 21 + largoId);
  const datos = cuerpo.subarray(21 + largoId);
  const uaPublica = Buffer.from(t.sub.keys.p256dh, 'base64url'), auth = Buffer.from(t.sub.keys.auth, 'base64url');
  const compartido = t.ecdh.computeSecret(asPublica);
  const info = (s) => Buffer.from(s + '\0');
  const ikm = Buffer.from(crypto.hkdfSync('sha256', compartido, auth, Buffer.concat([info('WebPush: info'), uaPublica, asPublica]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, sal, info('Content-Encoding: aes128gcm'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, sal, info('Content-Encoding: nonce'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(datos.subarray(datos.length - 16));
  const plano = Buffer.concat([d.update(datos.subarray(0, datos.length - 16)), d.final()]);
  assert.strictEqual(plano[plano.length - 1], 2, 'delimitador de último registro');
  return plano.subarray(0, plano.length - 1).toString();
}

test('push: el mensaje cifrado solo lo abre el teléfono suscrito', () => {
  const t = telefono();
  const mensaje = JSON.stringify({ titulo: 'Pixel Crowd', texto: '¡Levanten los teléfonos! 🦊' });
  const cuerpo = push.cifrar(mensaje, t.sub);
  assert.strictEqual(cuerpo.readUInt32BE(16), 4096);
  assert.strictEqual(descifrar(cuerpo, t), mensaje);
  assert.throws(() => descifrar(cuerpo, telefono()), 'otro teléfono no puede abrirlo');
});

test('push: claves VAPID se crean una vez y la firma es válida', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-push-'));
  const c1 = push.cargarClaves(dir), c2 = push.cargarClaves(dir);
  assert.strictEqual(c1.publica, c2.publica, 'se reutilizan las mismas claves');
  assert.strictEqual(Buffer.from(c1.publica, 'base64url').length, 65);
  const cab = push.autorizacion('https://fcm.googleapis.com/fcm/send/abc', c1, 'mailto:contacto@pixelcrowd.cl');
  const [, jwt, k] = cab.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.strictEqual(k, c1.publica);
  const [h, p, firma] = jwt.split('.');
  const datos = JSON.parse(Buffer.from(p, 'base64url'));
  assert.strictEqual(datos.aud, 'https://fcm.googleapis.com');
  assert.strictEqual(datos.sub, 'mailto:contacto@pixelcrowd.cl');
  const pub = Buffer.from(c1.publica, 'base64url');
  const llave = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + p), { key: llave, dsaEncoding: 'ieee-p1363' }, Buffer.from(firma, 'base64url')));
});

test('push: solo se envía a los servicios de push conocidos', () => {
  assert.ok(push.endpointValido('https://fcm.googleapis.com/fcm/send/x'));
  assert.ok(push.endpointValido('https://web.push.apple.com/QGx'));
  assert.ok(push.endpointValido('https://updates.push.services.mozilla.com/wpush/v2/x'));
  assert.ok(push.endpointValido('https://db5p.notify.windows.com/w/?token=x'));
  assert.ok(!push.endpointValido('https://ejemplo.cl/robar'));
  assert.ok(!push.endpointValido('http://fcm.googleapis.com/x'));
  assert.ok(!push.endpointValido('https://fcm.googleapis.com.ejemplo.cl/x'));
  assert.ok(!push.endpointValido('no es una url'));
});
