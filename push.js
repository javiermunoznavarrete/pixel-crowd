// Pixel Crowd — Copyright (c) 2026 Javier Julian Muñoz Navarrete
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0 (ver LICENSE.md)
// Notificaciones push (Web Push) sin dependencias: avisos del operador que llegan al teléfono aunque la página esté
// cerrada ("en 10 minutos empieza, abre el link"). Implementa lo justo del estándar con el crypto de Node:
// - VAPID (RFC 8292): el servidor firma cada envío con su par de claves, que se genera una vez y se guarda.
// - Cifrado del mensaje (RFC 8291, aes128gcm): solo el teléfono suscrito puede leerlo; el servicio de push no.
// Los envíos solo van a los servicios de push de los navegadores conocidos (Google, Mozilla, Apple, Microsoft).
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');

const b64u = (b) => Buffer.from(b).toString('base64url');
const desdeB64u = (s) => Buffer.from(String(s), 'base64url');

// Servicios de push admitidos (el endpoint lo entrega el navegador; se filtra para no hacer pedidos a cualquier sitio)
const SERVICIOS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /\.notify\.windows\.com$/];
function endpointValido(endpoint) {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && SERVICIOS.some((r) => r.test(u.hostname));
  } catch { return false; }
}

// Claves VAPID: se crean la primera vez y quedan en el directorio de datos (en Railway, el volumen)
function cargarClaves(dir) {
  const archivo = path.join(dir, 'vapid.json');
  try {
    const jwk = JSON.parse(fs.readFileSync(archivo, 'utf8'));
    return claves(jwk);
  } catch {}
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(archivo, JSON.stringify(jwk), { mode: 0o600 });
  return claves(jwk);
}
function claves(jwk) {
  const privada = crypto.createPrivateKey({ key: jwk, format: 'jwk' });
  const publica = Buffer.concat([Buffer.from([4]), desdeB64u(jwk.x), desdeB64u(jwk.y)]); // punto sin comprimir, 65 bytes
  return { privada, publica: b64u(publica) };
}

// Cabecera Authorization de VAPID para un endpoint: JWT ES256 con el origen del servicio, vencimiento y contacto
function autorizacion(endpoint, c, contacto) {
  const enc = (o) => b64u(JSON.stringify(o));
  const datos = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contacto });
  const firma = crypto.sign('sha256', Buffer.from(datos), { key: c.privada, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${datos}.${b64u(firma)}, k=${c.publica}`;
}

// Cifra el mensaje para una suscripción (RFC 8291 / RFC 8188, un solo registro)
function cifrar(texto, sub) {
  const uaPublica = desdeB64u(sub.keys.p256dh), auth = desdeB64u(sub.keys.auth);
  const ecdh = crypto.createECDH('prime256v1');
  const asPublica = ecdh.generateKeys();
  const compartido = ecdh.computeSecret(uaPublica);
  const sal = crypto.randomBytes(16);
  const info = (s) => Buffer.from(s + '\0');
  const ikm = Buffer.from(crypto.hkdfSync('sha256', compartido, auth, Buffer.concat([info('WebPush: info'), uaPublica, asPublica]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, sal, info('Content-Encoding: aes128gcm'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, sal, info('Content-Encoding: nonce'), 12));
  const cifrador = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const cuerpo = Buffer.concat([cifrador.update(Buffer.concat([Buffer.from(texto), Buffer.from([2])])), cifrador.final(), cifrador.getAuthTag()]);
  const cabecera = Buffer.alloc(21);
  sal.copy(cabecera, 0);
  cabecera.writeUInt32BE(4096, 16);
  cabecera[20] = asPublica.length;
  return Buffer.concat([cabecera, asPublica, cuerpo]);
}

// Envía un aviso a una suscripción. Resuelve con el código HTTP del servicio (201 = recibido; 404/410 = ya no existe)
function enviar(sub, mensaje, c, contacto, { agente } = {}) {
  return new Promise((ok) => {
    let cuerpo;
    try { cuerpo = cifrar(JSON.stringify(mensaje), sub); } catch { return ok(0); }
    const req = https.request(sub.endpoint, {
      method: 'POST', agent: agente, timeout: 10000,
      headers: {
        'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', 'Content-Length': cuerpo.length,
        TTL: '3600', Urgency: 'high', Authorization: autorizacion(sub.endpoint, c, contacto),
      },
    }, (res) => { res.resume(); ok(res.statusCode); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => ok(0));
    req.end(cuerpo);
  });
}

module.exports = { endpointValido, cargarClaves, cifrar, enviar, autorizacion };
