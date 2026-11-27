// Pixel Crowd — Copyright (c) 2026 Javier Julian Muñoz Navarrete
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0 (ver LICENSE.md)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const fs = require('fs');
const os = require('os');
const PORT = 3900 + Math.floor(Math.random() * 90);
const DIR_APORTES = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-aportes-'));
const DIR_ESTADISTICAS = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-estadisticas-'));
const DIR_AVISOS = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-avisos-'));
const BASE = `http://localhost:${PORT}`;
let proc;

// Eventos de prueba (test/fixtures/eventos): prueba-a y prueba-b usan el recinto demo; prueba-b tiene
// clave propia; prueba-vieja es pasada y oculta.
test.before(async () => {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: {
      ...process.env, PORT, CLAVE_ADMIN: 'secreto', GA4_ID: 'G-PRUEBA123', CLAVE_EVENTO_PRUEBA_B: 'clave-b', URL_PUBLICO: 'https://ejemplo.cl',
      EVENTOS_DIR: path.join(__dirname, 'fixtures', 'eventos'),
      RECINTOS_DIR: path.join(__dirname, '..', 'data', 'recintos'),
      DATA_APORTES: DIR_APORTES, DATA_AVISOS: DIR_AVISOS,
      // Sesiones de show rápidas para el test: más de 5 teléfonos, cierre tras 4 s bajo el umbral, muestra cada 1 s
      DATA_ESTADISTICAS: DIR_ESTADISTICAS, UMBRAL_SESION: '5', CIERRE_SESION_MS: '4000', MUESTRA_MS: '1000',
    },
  });
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => String(d).includes('Ctrl+C') && resolve());
    proc.on('exit', (c) => reject(new Error('el servidor terminó con código ' + c)));
  });
  // Sesión con la clave general para los tests que la necesitan (login está definido más abajo)
  SESION = (await (await login('secreto')).json()).sesion;
});
test.after(() => proc.kill());

const login = (clave, evento) => fetch(BASE + '/api/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clave, evento }),
});
let SESION = '';

const escena = (cuerpo, sesion = SESION, ev = 'prueba-a') => fetch(`${BASE}/api/e/${ev}/escena`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-sesion': sesion }, body: JSON.stringify(cuerpo),
});
const estadoDe = async (ev) => (await fetch(`${BASE}/api/e/${ev}/estado`)).json();
// El estado viaja compacto: capas = { id: capa }, cola = { zona: [id…] }
const colaDe = (estado, zona) => estado.cola[zona].map((id) => estado.capas[id]);
const capaDe = (estado, zona) => colaDe(estado, zona).at(-1);

// Abre un stream SSE y devuelve los eventos recibidos a medida que llegan.
function abrirSSE(query, ev = 'prueba-a') {
  const eventos = [];
  const req = http.get(`${BASE}/api/e/${ev}/events?${query}`, (res) => {
    let buf = '';
    res.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const bloque = buf.slice(0, i); buf = buf.slice(i + 2);
        const evento = /^event: (.+)$/m.exec(bloque), data = /^data: (.+)$/m.exec(bloque);
        if (evento && data) eventos.push({ evento: evento[1], datos: JSON.parse(data[1]) });
      }
    });
  });
  return { eventos, cerrar: () => req.destroy() };
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

test('sirve la lista de eventos, las páginas de cada evento y su recinto', async () => {
  for (const p of ['/', '/prueba-a', '/prueba-a/operador', '/prueba-a/simulador', '/prueba-a/conectar', '/show.js']) {
    assert.strictEqual((await fetch(BASE + p)).status, 200, p);
  }
  const recinto = await (await fetch(BASE + '/api/e/prueba-a/recinto')).json();
  assert.strictEqual(recinto.sectores.find((s) => s.id === 'G1').asientos.length, 12 * 85);
});

test('GA4: analitica.js sale con el ID configurado y las páginas del público lo cargan; el panel no', async () => {
  const js = await (await fetch(BASE + '/analitica.js')).text();
  assert.ok(js.includes("const ID = 'G-PRUEBA123'"));
  for (const p of ['/', '/prueba-a']) assert.ok((await (await fetch(BASE + p)).text()).includes('/analitica.js'), p);
  assert.ok(!(await (await fetch(BASE + '/prueba-a/operador')).text()).includes('/analitica.js'));
});

test('compresión: mapa y scripts con gzip y 304 si no cambiaron; el canal en vivo nunca se comprime', async () => {
  const gz = { 'Accept-Encoding': 'gzip' };
  const recinto = await fetch(BASE + '/api/e/prueba-a/recinto', { headers: gz });
  assert.strictEqual(recinto.headers.get('content-encoding'), 'gzip');
  const etag = recinto.headers.get('etag');
  assert.ok(etag);
  assert.ok((await recinto.json()).sectores.length > 0, 'se descomprime bien');
  assert.strictEqual((await fetch(BASE + '/api/e/prueba-a/recinto', { headers: { ...gz, 'If-None-Match': etag } })).status, 304);

  const show = await fetch(BASE + '/show.js', { headers: gz });
  assert.strictEqual(show.headers.get('content-encoding'), 'gzip');
  assert.strictEqual(show.headers.get('cache-control'), 'no-cache');
  assert.strictEqual((await fetch(BASE + '/show.js', { headers: { 'If-None-Match': show.headers.get('etag') } })).status, 304);
  assert.strictEqual((await fetch(BASE + '/show.js', { headers: { 'Accept-Encoding': 'identity' } })).headers.get('content-encoding'), null);

  // SSE: si se comprimiera, los mensajes quedarían retenidos en el compresor
  const sse = await new Promise((resolve) => http.get(`${BASE}/api/e/prueba-a/events?rol=publico&zona=G1`, { headers: gz }, (res) => { resolve(res.headers); res.destroy(); }));
  assert.strictEqual(sse['content-encoding'], undefined);
});

test('la lista pública muestra los eventos visibles ordenados por fecha, sin los ocultos', async () => {
  const lista = await (await fetch(BASE + '/api/eventos')).json();
  assert.deepStrictEqual(lista.map((e) => e.slug), ['prueba-a', 'prueba-b']);
  assert.strictEqual(lista[0].situacion, 'proximo');
  assert.strictEqual(lista[1].requiereClave, true);
  const vieja = await (await fetch(BASE + '/api/e/prueba-vieja/evento')).json();
  assert.strictEqual(vieja.situacion, 'terminado'); // oculto de la lista, pero su página sigue existiendo
});

test('el evento entrega sus presets y no expone claves', async () => {
  const ev = await (await fetch(BASE + '/api/e/prueba-a/evento')).json();
  assert.strictEqual(ev.titulo, 'Prueba A');
  assert.strictEqual(ev.presets.length, 1);
  const b = await (await fetch(BASE + '/api/e/prueba-b/evento')).text();
  assert.ok(!b.includes('clave-b'));
});

test('las direcciones antiguas redirigen al evento por defecto y los eventos inexistentes a la lista', async () => {
  const r = await fetch(BASE + '/simulador', { redirect: 'manual' });
  assert.strictEqual(r.status, 302);
  assert.strictEqual(r.headers.get('location'), '/prueba-a/simulador');
  const n = await fetch(BASE + '/no-existe', { redirect: 'manual' });
  assert.strictEqual(n.headers.get('location'), '/');
  assert.strictEqual((await fetch(BASE + '/api/e/no-existe/estado')).status, 404);
});

test('administración: /admin y /operador muestran el selector de eventos; con la clave general se ven también los ocultos', async () => {
  for (const ruta of ['/admin', '/operador']) {
    const html = await (await fetch(BASE + ruta, { redirect: 'manual' })).text();
    assert.ok(html.includes('Elige el evento'), ruta);
  }
  const publico = await (await fetch(BASE + '/api/eventos')).json();
  assert.ok(!publico.some((e) => e.slug === 'prueba-vieja'), 'sin sesión no aparecen los ocultos');
  const admin = await (await fetch(BASE + '/api/eventos', { headers: { 'x-sesion': SESION } })).json();
  const oculto = admin.find((e) => e.slug === 'prueba-vieja');
  assert.ok(oculto && oculto.oculto === true, 'con sesión general aparecen, marcados');
  // Una sesión de la clave general sirve en cualquier evento, sin volver a ingresar la clave
  for (const ev of ['prueba-a', 'prueba-b']) {
    const v = await (await fetch(`${BASE}/api/sesion?evento=${ev}`, { headers: { 'x-sesion': SESION } })).json();
    assert.strictEqual(v.valida, true, ev);
  }
  // La clave de un solo evento no ve los ocultos de la lista
  const soloB = (await (await login('clave-b', 'prueba-b')).json()).sesion;
  const conB = await (await fetch(BASE + '/api/eventos', { headers: { 'x-sesion': soloB } })).json();
  assert.ok(!conB.some((e) => e.slug === 'prueba-vieja'));
});

test('dos operadores: cada uno entra por /admin con la clave de su show y solo controla ese show', async () => {
  // Sin indicar evento (como en /admin), la clave del show B entra y queda limitada a B
  const r = await login('clave-b');
  assert.strictEqual(r.status, 200);
  const { sesion, alcance } = await r.json();
  assert.strictEqual(alcance, 'prueba-b');
  const enB = await (await fetch(`${BASE}/api/sesion?evento=prueba-b`, { headers: { 'x-sesion': sesion } })).json();
  assert.deepStrictEqual([enB.valida, enB.alcance], [true, 'prueba-b']);
  const enA = await (await fetch(`${BASE}/api/sesion?evento=prueba-a`, { headers: { 'x-sesion': sesion } })).json();
  assert.strictEqual(enA.valida, false);
  // Puede mandar escenas a su show, no al otro
  assert.strictEqual((await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'solido' } }] }, sesion, 'prueba-b')).status, 200);
  assert.strictEqual((await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'solido' } }] }, sesion, 'prueba-a')).status, 401);
  // Y no puede expulsar a los demás operadores (solo la clave general)
  assert.strictEqual((await fetch(BASE + '/api/sesiones/cerrar-otras', { method: 'POST', headers: { 'x-sesion': sesion } })).status, 401);
  // La clave general sigue sirviendo para los dos
  const general = await (await fetch(`${BASE}/api/sesion?evento=prueba-a`, { headers: { 'x-sesion': SESION } })).json();
  assert.deepStrictEqual([general.valida, general.alcance], [true, '*']);
});

test('SEO: cada show sale con su título, descripción, canonical, Open Graph y datos estructurados en el HTML', async () => {
  const r = await fetch(BASE + '/prueba-a');
  const html = await r.text();
  const titulo = /<title>([^<]*)<\/title>/.exec(html)[1];
  assert.ok(titulo.includes('Pixel Crowd') && !/^Pixel Crowd$/.test(titulo), titulo);
  assert.ok(html.includes('<link rel="canonical" href="https://ejemplo.cl/prueba-a">'));
  assert.ok(/<meta property="og:image" content="https:\/\/ejemplo\.cl\/og\/[a-z0-9-]+\.png">/.test(html));
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(html.includes('rel="manifest"') && html.includes('rel="icon"'));
  const ld = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.ok(ld['@graph'].some((n) => n['@type'] === 'WebPage') && ld['@graph'].some((n) => n['@type'] === 'WebApplication'));
  // Sin marcado de evento: Google lo mostraría como la página oficial del concierto
  assert.ok(!/"@type":"(MusicEvent|Event)"/.test(JSON.stringify(ld)));
  assert.ok(!html.includes('noindex'));
  assert.strictEqual(r.headers.get('x-robots-tag'), null);
});

test('SEO: la portada trae los enlaces a los shows en el HTML (sin JavaScript) y el sitemap solo los visibles', async () => {
  const html = await (await fetch(BASE + '/')).text();
  assert.ok(html.includes('href="/prueba-a"') && html.includes('href="/prueba-b"'));
  assert.ok(!html.includes('href="/prueba-vieja"'), 'los ocultos no se enlazan');
  assert.ok(html.includes('Preguntas frecuentes'));
  const xml = await (await fetch(BASE + '/sitemap.xml')).text();
  assert.ok(xml.includes('<loc>https://ejemplo.cl/</loc>') && xml.includes('<loc>https://ejemplo.cl/prueba-a</loc>'));
  assert.ok(!xml.includes('prueba-vieja'));
  assert.ok(xml.includes('<loc>https://ejemplo.cl/legal</loc>'));
});

test('Aviso legal: /legal responde con su propio título, está enlazado y explica cómo pedir un retiro', async () => {
  const r = await fetch(BASE + '/legal');
  assert.strictEqual(r.status, 200);
  const html = await r.text();
  assert.ok(html.includes('<title>Aviso legal, marcas y privacidad | Pixel Crowd</title>'));
  assert.ok(html.includes('<link rel="canonical" href="https://ejemplo.cl/legal">'));
  assert.ok(html.includes('Solicitudes de retiro') && html.includes('sin cifrado'));
  assert.ok(!html.includes('noindex'));
  assert.ok((await (await fetch(BASE + '/')).text()).includes('href="/legal"'));
});

test('Avisos: solo en eventos con notificaciones; valida la suscripción, se da de baja y enviar exige sesión', async () => {
  const api = (ev, accion, opciones) => fetch(`${BASE}/api/e/${ev}/${accion}`, opciones);
  const post = (ev, accion, cuerpo, cab = {}) => api(ev, accion, { method: 'POST', headers: { 'Content-Type': 'application/json', ...cab }, body: JSON.stringify(cuerpo) });
  assert.strictEqual((await api('prueba-b', 'avisos-clave')).status, 404, 'un evento sin avisos no los expone');
  const { clave } = await (await api('prueba-a', 'avisos-clave')).json();
  assert.strictEqual(Buffer.from(clave, 'base64url').length, 65);
  assert.ok(fs.existsSync(path.join(DIR_AVISOS, 'vapid.json')), 'las claves quedan guardadas');
  const keys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') };
  assert.strictEqual((await post('prueba-a', 'avisos', { endpoint: 'https://ejemplo.cl/robar', keys })).status, 400, 'servicio de push desconocido');
  assert.strictEqual((await post('prueba-a', 'avisos', { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { ...keys, auth: 'corta' } })).status, 400);
  assert.strictEqual((await post('prueba-a', 'avisos', { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys })).status, 200);
  assert.strictEqual((await api('prueba-a', 'avisos')).status, 401, 'contar exige sesión');
  assert.strictEqual((await (await api('prueba-a', 'avisos', { headers: { 'x-sesion': SESION } })).json()).suscritos, 1);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(DIR_AVISOS, 'prueba-a.json'), 'utf8')).length, 1, 'se guarda en disco');
  assert.strictEqual((await post('prueba-a', 'avisos', { baja: true, endpoint: 'https://fcm.googleapis.com/fcm/send/x' })).status, 200);
  assert.strictEqual((await (await api('prueba-a', 'avisos', { headers: { 'x-sesion': SESION } })).json()).suscritos, 0);
  assert.strictEqual((await post('prueba-a', 'avisos-enviar', { texto: 'hola' })).status, 401, 'enviar exige sesión');
  assert.strictEqual((await post('prueba-a', 'avisos-enviar', { texto: '' }, { 'x-sesion': SESION })).status, 400);
  assert.deepStrictEqual(await (await post('prueba-a', 'avisos-enviar', { texto: 'hola' }, { 'x-sesion': SESION })).json(), { enviados: 0, entregados: 0, fallidos: 0, borrados: 0 });
  // El manifiesto del show abre la app en ese show (pantalla de inicio del iPhone)
  const m = await (await fetch(BASE + '/prueba-a/manifest.webmanifest')).json();
  assert.strictEqual(m.start_url, '/prueba-a');
  assert.ok((await (await fetch(BASE + '/prueba-a')).text()).includes('href="/prueba-a/manifest.webmanifest"'));
});

test('SEO: cada show trae su texto en el HTML y www redirige a la dirección principal', async () => {
  const html = await (await fetch(BASE + '/prueba-a')).text();
  assert.ok(html.includes('<div class="bloque sobre">'));
  assert.ok(html.includes('<h2>Prueba A en el Estadio Demo con Pixel Crowd</h2>'));
  assert.ok(html.includes('acción de fans, gratuita y no oficial'));
  assert.ok(html.includes('¿Necesito entrada?'));
  assert.ok(!html.includes('<!--sobre-show-->'), 'el marcador se reemplaza');
  // fetch no deja cambiar Host: se usa http.request
  const r = await new Promise((ok, falla) => require('http').get(BASE + '/prueba-a', { headers: { Host: 'www.ejemplo.cl' } }, (res) => { res.resume(); ok(res); }).on('error', falla));
  assert.strictEqual(r.statusCode, 301);
  assert.strictEqual(r.headers.location, 'https://ejemplo.cl/prueba-a');
});

test('SEO: paneles, admin, API y shows ocultos no se indexan', async () => {
  for (const ruta of ['/admin', '/prueba-a/operador', '/prueba-a/simulador', '/prueba-a/conectar', '/prueba-vieja']) {
    const r = await fetch(BASE + ruta);
    assert.ok((r.headers.get('x-robots-tag') || '').includes('noindex'), ruta);
    assert.ok((await r.text()).includes('noindex'), ruta);
  }
  assert.ok((await fetch(BASE + '/api/eventos')).headers.get('x-robots-tag').includes('noindex'));
});

test('SEO: robots.txt, llms.txt, manifest e íconos', async () => {
  const tipos = { '/robots.txt': 'text/plain', '/llms.txt': 'text/plain', '/manifest.webmanifest': 'application/manifest+json',
    '/favicon.ico': 'image/x-icon', '/favicon.svg': 'image/svg+xml', '/apple-touch-icon.png': 'image/png', '/og/pixel-crowd.png': 'image/png' };
  for (const [ruta, tipo] of Object.entries(tipos)) {
    const r = await fetch(BASE + ruta);
    assert.strictEqual(r.status, 200, ruta);
    assert.ok(r.headers.get('content-type').startsWith(tipo), ruta);
  }
  assert.ok((await (await fetch(BASE + '/robots.txt')).text()).includes('Sitemap: https://pixelcrowd.cl/sitemap.xml'));
  // Imágenes con un día de caché; HTML y scripts siempre se revalidan
  for (const ruta of ['/og/pixel-crowd.png', '/favicon.svg', '/favicon.ico', '/apple-touch-icon.png']) {
    assert.ok((await fetch(BASE + ruta)).headers.get('cache-control').includes('max-age=86400'), ruta);
  }
  for (const ruta of ['/show.js', '/prueba-a']) assert.strictEqual((await fetch(BASE + ruta)).headers.get('cache-control'), 'no-cache', ruta);
  const manifest = await (await fetch(BASE + '/manifest.webmanifest')).json();
  assert.strictEqual(manifest.name, 'Pixel Crowd');
});

test('no sirve archivos fuera de public/', async () => {
  const r = await fetch(BASE + '/..%2fserver.js');
  assert.notStrictEqual(r.status, 200);
});

test('rechaza escenas sin sesión o con una sesión inventada', async () => {
  assert.strictEqual((await escena({ asignaciones: [] }, '')).status, 401);
  assert.strictEqual((await escena({ asignaciones: [] }, 'inventada')).status, 401);
});

test('login: clave incorrecta 401, correcta entrega sesión válida; cerrar sesión la invalida', async () => {
  assert.strictEqual((await login('Concierto2025')).status, 401);
  const r = await login('secreto');
  assert.strictEqual(r.status, 200);
  const { sesion, alcance } = await r.json();
  assert.match(sesion, /^[0-9a-f]{48}$/);
  assert.strictEqual(alcance, '*');
  const estado = async () => (await fetch(BASE + '/api/sesion?evento=prueba-a', { headers: { 'x-sesion': sesion } })).json();
  assert.deepStrictEqual(await estado(), { requiereClave: true, valida: true, alcance: '*' });
  await fetch(BASE + '/api/logout', { method: 'POST', headers: { 'x-sesion': sesion } });
  assert.strictEqual((await estado()).valida, false);
});

test('la clave de un evento solo sirve para ese evento; la general sirve para todos', async () => {
  assert.strictEqual((await login('clave-b', 'prueba-a')).status, 401); // la clave de B no abre A
  const r = await login('clave-b', 'prueba-b');
  const { sesion, alcance } = await r.json();
  assert.strictEqual(alcance, 'prueba-b');
  assert.strictEqual((await escena({ asignaciones: [] }, sesion, 'prueba-b')).status, 200);
  assert.strictEqual((await escena({ asignaciones: [] }, sesion, 'prueba-a')).status, 401);
  assert.strictEqual((await escena({ asignaciones: [] }, SESION, 'prueba-b')).status, 200);
});

test('el panel y el simulador no reciben datos sin sesión', async () => {
  for (const rol of ['operador', 'simulador']) {
    const r = await fetch(BASE + '/api/e/prueba-a/events?rol=' + rol);
    assert.strictEqual(r.status, 401, rol);
  }
});

test('una escena llega por SSE solo a las zonas indicadas, programada en el futuro', async () => {
  const sse = abrirSSE('rol=publico&zona=G1');
  await esperar(200);
  const antes = Date.now();
  const r = await escena({ asignaciones: [{ zonas: ['G1'], capa: { efecto: 'ola', color: '#00FF00', angulo: 0 } }], adelantoMs: 500 });
  assert.strictEqual(r.status, 200);
  await esperar(200);
  sse.cerrar();
  const ultimo = sse.eventos.filter((e) => e.evento === 'estado').at(-1).datos;
  assert.strictEqual(capaDe(ultimo, 'G1').efecto, 'ola');
  assert.strictEqual(capaDe(ultimo, 'G1').color, '#00ff00');
  assert.ok(capaDe(ultimo, 'G1').inicio >= antes + 450);
  assert.notStrictEqual(capaDe(ultimo, 'G2').efecto, 'ola');
});

test('dos eventos no se mezclan: escenas, teléfonos y conteos van por separado', async () => {
  const telA = abrirSSE('rol=publico&zona=G3', 'prueba-a');
  const telB = abrirSSE('rol=publico&zona=G3', 'prueba-b');
  await esperar(200);
  await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'solido', color: '#123456' } }] }, SESION, 'prueba-b');
  await esperar(200);
  // El teléfono de A no recibió la escena de B
  assert.ok(!telA.eventos.some((e) => e.evento === 'estado' && capaDe(e.datos, 'G3').color === '#123456'));
  assert.ok(telB.eventos.some((e) => e.evento === 'estado' && capaDe(e.datos, 'G3').color === '#123456'));
  assert.notStrictEqual(capaDe((await estadoDe('prueba-a')), 'G3').color, '#123456');
  // El operador de B cuenta solo los teléfonos de B
  const telB2 = abrirSSE('rol=publico&zona=G1', 'prueba-b');
  await esperar(200); // que el teléfono termine de conectarse antes de que el panel pida su primer conteo
  const opB = abrirSSE('rol=operador&sesion=' + SESION, 'prueba-b');
  await esperar(300);
  const stats = opB.eventos.filter((e) => e.evento === 'stats').at(-1).datos;
  telA.cerrar(); telB.cerrar(); telB2.cerrar(); opB.cerrar();
  assert.strictEqual(stats.publico, 2);
});

test('sanea parámetros peligrosos o inválidos', async () => {
  await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'hackeo', color: 'red', hz: 40 } }] });
  await escena({ asignaciones: [{ zonas: ['CANCHA'], capa: { efecto: 'estrobo', hz: 40 } }] });
  const estado = await estadoDe('prueba-a');
  assert.strictEqual(capaDe(estado, 'G2').efecto, 'solido');
  assert.strictEqual(capaDe(estado, 'G2').color, '#ffffff');
  assert.strictEqual(capaDe(estado, 'CANCHA').hz, 3);
});

test('el operador recibe la ocupación real: asiento declarado y subzona de cancha', async () => {
  const recinto = await (await fetch(BASE + '/api/e/prueba-a/recinto')).json();
  // Índice global del asiento G2 fila C asiento 40 (mismo orden que el servidor)
  let idx = 0, buscado = -1;
  for (const s of recinto.sectores) if (s.tipo === 'numerada') for (const [f, a] of s.asientos) {
    if (s.id === 'G2' && f === 'C' && a === '40') buscado = idx;
    idx++;
  }
  const tel1 = abrirSSE('rol=publico&zona=G2&fila=C&asiento=40');
  const tel2 = abrirSSE('rol=publico&zona=CANCHA&profundidad=adelante&lado=izq');
  const tel3 = abrirSSE('rol=publico&zona=G1&fila=Z&asiento=999'); // asiento inexistente: no cuenta
  await esperar(300);
  const op = abrirSSE('rol=operador&sesion=' + SESION);
  await esperar(300);
  tel1.cerrar(); tel2.cerrar(); tel3.cerrar(); op.cerrar();
  const o = op.eventos.filter((e) => e.evento === 'ocupacion').at(-1).datos;
  const bits = Buffer.from(o.asientos, 'base64');
  const encendidos = [];
  for (let i = 0; i < o.totalAsientos; i++) if (bits[i >> 3] & (1 << (i & 7))) encendidos.push(i);
  assert.deepStrictEqual(encendidos, [buscado]);
  assert.strictEqual(o.generales.CANCHA['adelante-izq'], 1);
});

test('el QR de cada evento apunta a su propia dirección', async () => {
  const { urls } = await (await fetch(BASE + '/api/e/prueba-b/red')).json();
  assert.deepStrictEqual(urls, ['https://ejemplo.cl/prueba-b']);
});

const aporte = (cuerpo, ev = 'prueba-a') => fetch(`${BASE}/api/e/${ev}/aporte`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
});

test('aportes de número de silla: se validan, se guardan por recinto sin repetir y solo el admin los ve', async () => {
  const base = { zona: 'CANCHA', profundidad: 'medio', lado: 'izq', dispositivo: 'telefono-de-prueba-1' };
  assert.strictEqual((await aporte({ ...base, silla: '23', fila: 'c' })).status, 200);
  assert.strictEqual((await aporte({ ...base, silla: '23', fila: 'C' })).status, 200); // repetido: no suma
  assert.strictEqual((await aporte({ ...base, silla: '41', dispositivo: 'telefono-de-prueba-2' })).status, 200);
  // Inválidos
  assert.strictEqual((await aporte({ ...base, silla: 'veinte' })).status, 400);
  assert.strictEqual((await aporte({ ...base, silla: '0' })).status, 400);
  assert.strictEqual((await aporte({ ...base, silla: '5', fila: 'muy-larga' })).status, 400);
  assert.strictEqual((await aporte({ ...base, zona: 'G1', silla: '5' })).status, 400); // sector numerado: no aplica
  assert.strictEqual((await aporte({ ...base, silla: '5', dispositivo: '' })).status, 400);

  // Resumen y CSV requieren sesión
  assert.strictEqual((await fetch(`${BASE}/api/e/prueba-a/aportes`)).status, 401);
  const resumen = await (await fetch(`${BASE}/api/e/prueba-a/aportes`, { headers: { 'x-sesion': SESION } })).json();
  assert.strictEqual(resumen.total, 2);
  const z = resumen.porZona.CANCHA;
  assert.deepStrictEqual([z.n, z.min, z.max, z.telefonos], [2, 23, 41, 2]);
  assert.deepStrictEqual(z.subzonas['medio-izq'].filas, ['C']);
  const csv = await (await fetch(`${BASE}/api/e/prueba-a/aportes?formato=csv`, { headers: { 'x-sesion': SESION } })).text();
  assert.strictEqual(csv.trim().split('\n').length, 3);
  assert.ok(!csv.includes('telefono-de-prueba')); // el identificador se guarda como huella, no tal cual

  // Persistencia: el archivo del recinto tiene las líneas aceptadas
  const lineas = fs.readFileSync(path.join(DIR_APORTES, 'demo.jsonl'), 'utf8').trim().split('\n');
  assert.strictEqual(lineas.length, 3); // se registran los 3 envíos válidos; el resumen deduplica
  // Otro evento en el mismo recinto ve los mismos aportes (el mapa se arma por recinto)
  const resumenB = await (await fetch(`${BASE}/api/e/prueba-b/aportes`, { headers: { 'x-sesion': SESION } })).json();
  assert.strictEqual(resumenB.total, 2);
});

// Al final: deja la IP bloqueada un minuto
test('secuencia: todos los pasos quedan en la cola con su hora; un cambio nuevo reemplaza lo que venía', async () => {
  const r = await (await escena({
    adelantoMs: 1000,
    pasos: [
      { enMs: 0, asignaciones: [{ zonas: 'todas', capa: { efecto: 'solido', color: '#ff0000' } }] },
      { enMs: 30000, asignaciones: [{ zonas: ['G1'], capa: { efecto: 'solido', color: '#00ff00' } }] },
      { enMs: 60000, asignaciones: [{ zonas: 'todas', capa: { efecto: 'solido', color: '#0000ff' } }] },
    ],
  })).json();
  assert.strictEqual(r.pasos, 3);
  assert.strictEqual(r.fin - r.inicio, 60000);
  let e = await estadoDe('prueba-a');
  assert.deepStrictEqual(colaDe(e, 'G1').slice(-3).map((c) => [c.color, c.inicio - r.inicio]), [['#ff0000', 0], ['#00ff00', 30000], ['#0000ff', 60000]]);
  assert.deepStrictEqual(colaDe(e, 'CANCHA').slice(-2).map((c) => c.color), ['#ff0000', '#0000ff']);

  // Un cambio nuevo en G1 borra lo programado después en G1, pero no en las otras zonas
  await escena({ asignaciones: [{ zonas: ['G1'], capa: { efecto: 'solido', color: '#ffffff' } }], adelantoMs: 0 });
  e = await estadoDe('prueba-a');
  assert.ok(!colaDe(e, 'G1').some((c) => c.color === '#0000ff'));
  assert.strictEqual(colaDe(e, 'G1').at(-1).color, '#ffffff');
  assert.strictEqual(colaDe(e, 'CANCHA').at(-1).color, '#0000ff');

  // Cortar secuencia: se va todo lo futuro y sigue lo que ya sonaba
  await escena({ cancelar: true });
  e = await estadoDe('prueba-a');
  for (const zona of Object.keys(e.cola)) assert.ok(colaDe(e, zona).every((c) => c.inicio <= Date.now() + 50), 'no quedan cambios futuros');
});

test('un reintento con el mismo id no aplica el cambio dos veces', async () => {
  const cuerpo = { id: 'envio-123', asignaciones: [{ zonas: 'todas', capa: { efecto: 'solido', color: '#123456' } }] };
  const a = await (await escena(cuerpo)).json();
  const b = await (await escena(cuerpo)).json();
  assert.strictEqual(b.repetido, true);
  assert.strictEqual(b.version, a.version);
  assert.strictEqual((await estadoDe('prueba-a')).version, a.version);
});

test('consultas a /estado: 304 si no cambió, hora del servidor en cada respuesta y cuentan en la ocupación', async () => {
  const q = 'zona=CANCHA&profundidad=adelante&lado=der&disp=telefono-de-prueba-1';
  const t0 = Date.now();
  const r1 = await fetch(`${BASE}/api/e/prueba-a/estado?${q}`);
  assert.strictEqual(r1.status, 200);
  const ahora = Number(r1.headers.get('x-ahora'));
  assert.ok(Math.abs(ahora - t0) < 2000, 'trae la hora del servidor');
  assert.ok(Number(r1.headers.get('x-consulta-ms')) >= 1000);
  const etag = r1.headers.get('etag');
  const r2 = await fetch(`${BASE}/api/e/prueba-a/estado?${q}`, { headers: { 'If-None-Match': etag } });
  assert.strictEqual(r2.status, 304);

  // El operador lo ve como teléfono conectado "con señal débil"
  const op = abrirSSE(`rol=operador&sesion=${SESION}`);
  await esperar(2300);
  const stats = op.eventos.filter((e) => e.evento === 'stats').at(-1).datos;
  const ocup = op.eventos.filter((e) => e.evento === 'ocupacion').at(-1).datos;
  op.cerrar();
  assert.ok(stats.porConsultas >= 1);
  assert.ok(stats.porZona.CANCHA >= 1);
  assert.ok(ocup.generales.CANCHA['adelante-der'] >= 1);

  // Tras un cambio, la misma consulta trae el estado nuevo
  await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'solido', color: '#abcdef' } }] });
  const r3 = await fetch(`${BASE}/api/e/prueba-a/estado?${q}`, { headers: { 'If-None-Match': etag } });
  assert.strictEqual(r3.status, 200);
  assert.strictEqual(capaDe(await r3.json(), 'CANCHA').color, '#abcdef');
});

test('estadísticas: una sesión empieza sobre el umbral, guarda el máximo y muestras, y se cierra al bajar', async () => {
  const ev = 'prueba-b';
  const telefonos = Array.from({ length: 7 }, (_, i) => abrirSSE(`rol=publico&zona=${i < 4 ? 'G1' : 'CANCHA'}&profundidad=medio&lado=centro`, ev));
  await esperar(4500); // 2 vueltas del servidor sobre el umbral
  let d = await (await fetch(`${BASE}/api/e/${ev}/estadisticas`, { headers: { 'x-sesion': SESION } })).json();
  assert.strictEqual(d.sesiones.length, 1);
  assert.strictEqual(d.sesiones[0].fin, null, 'sesión en curso');
  assert.strictEqual(d.sesiones[0].pico.total, 7);
  assert.strictEqual(d.sesiones[0].pico.porZona.G1, 4);
  assert.ok(d.sesiones[0].muestras.length >= 2);
  assert.ok(fs.existsSync(path.join(DIR_ESTADISTICAS, `${ev}.json`)), 'se guarda en disco');

  // Bajo el umbral 4 s seguidos: la sesión se cierra, con el máximo intacto
  telefonos.forEach((t) => t.cerrar());
  await esperar(7000);
  d = await (await fetch(`${BASE}/api/e/${ev}/estadisticas`, { headers: { 'x-sesion': SESION } })).json();
  assert.strictEqual(d.sesiones.length, 1);
  assert.ok(d.sesiones[0].fin > d.sesiones[0].inicio, 'sesión cerrada');
  assert.strictEqual(d.sesiones[0].pico.total, 7);
  const enDisco = JSON.parse(fs.readFileSync(path.join(DIR_ESTADISTICAS, `${ev}.json`), 'utf8'));
  assert.ok(enDisco.sesiones[0].fin);

  // CSV con una fila por muestra y una columna por zona; solo con sesión de operador
  const csv = await (await fetch(`${BASE}/api/e/${ev}/estadisticas?formato=csv`, { headers: { 'x-sesion': SESION } })).text();
  const [cabecera, primera] = csv.trim().split('\n');
  assert.ok(cabecera.startsWith('sesion,hora,total,senal_debil,') && cabecera.includes('G1'));
  assert.ok(/^1,\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d+,/.test(primera));
  assert.strictEqual((await fetch(`${BASE}/api/e/${ev}/estadisticas`)).status, 401);

  // Un evento con pocos teléfonos (un ensayo) no crea sesiones
  const a = await (await fetch(`${BASE}/api/e/prueba-a/estadisticas`, { headers: { 'x-sesion': SESION } })).json();
  assert.strictEqual(a.sesiones.length, 0);
});

test('bloquea la IP un minuto tras 5 claves incorrectas seguidas', async () => {
  for (let i = 0; i < 5; i++) await login('mala' + i);
  const r = await login('secreto'); // incluso con la clave correcta, mientras dure el bloqueo
  assert.strictEqual(r.status, 429);
});

test('Linterna: la capa conserva "fija" o "sigue", descarta otros valores, y la página puede usar la cámara', async () => {
  assert.strictEqual((await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'solido', color: '#3a2a10', linterna: 'fija' } }], adelantoMs: 0 })).status, 200);
  assert.strictEqual(capaDe(await estadoDe('prueba-a'), 'G1').linterna, 'fija');
  await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'ola', linterna: 'parpadeo' } }], adelantoMs: 0 });
  assert.strictEqual(capaDe(await estadoDe('prueba-a'), 'G1').linterna, undefined);
  await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'ola', separacion: 35 } }], adelantoMs: 0 });
  assert.strictEqual(capaDe(await estadoDe('prueba-a'), 'G1').separacion, 35);
  await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'ola', separacion: 1 } }], adelantoMs: 0 });
  assert.strictEqual(capaDe(await estadoDe('prueba-a'), 'G1').separacion, 25, 'mínimo 25 m entre franjas');
  await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'bandera', pais: 'zorro' } }], adelantoMs: 0 });
  assert.strictEqual(capaDe(await estadoDe('prueba-a'), 'G1').pais, 'zorro');
  await escena({ asignaciones: [{ zonas: 'todas', capa: { efecto: 'bandera', pais: 'marte' } }], adelantoMs: 0 });
  assert.strictEqual(capaDe(await estadoDe('prueba-a'), 'G1').pais, 'chile', 'un país desconocido vuelve a Chile');
  const r = await fetch(BASE + '/prueba-a');
  assert.match(r.headers.get('permissions-policy'), /camera=\(self\)/);
  assert.match(r.headers.get('permissions-policy'), /microphone=\(\)/);
});
