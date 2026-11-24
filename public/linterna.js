// Pixel Crowd — Copyright (c) 2026 Javier Julian Muñoz Navarrete
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0 (ver LICENSE.md)
// Modo linterna (beta): enciende la linterna del teléfono en los momentos que el operador marca (baladas, olas).
// El navegador solo deja tocar la linterna a través de la cámara trasera, así que se abre la cámara sin mostrar
// ni guardar ni enviar imágenes: la pista de video no se conecta a nada. Es opcional y lo activa cada persona.
//
// Cuidados: los cambios se espacian (nunca parpadea rápido), se apaga sola tras unos minutos encendida (calor y
// batería) o si la página pasa a segundo plano, y se suelta la cámara cuando no se usa.
(function () {
  'use strict';

  const ESPACIO_MS = 400; // mínimo entre cambios: la linterna tarda en responder y no debe parpadear
  const MAX_ENCENDIDA_MS = 6 * 60 * 1000; // apagado de seguridad tras 6 min seguidos
  const SOLTAR_MS = 45 * 1000; // sin pedidos de linterna por este tiempo, se suelta la cámara

  const api = {
    estado: 'inactiva', // inactiva | activando | lista | ocupada | sin-soporte | denegada
    encendida: false,
    disponible: () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    activar, poner, soltar, alCambio: () => {},
  };
  let pista = null, deseo = false, ultimoCambio = 0, encendidaDesde = 0, ultimoPedido = 0, cambiando = false, permitida = false;

  function cambiar(estado) { api.estado = estado; api.alCambio(api); }

  async function abrirCamara() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 320 }, height: { ideal: 240 } },
    });
    const p = stream.getVideoTracks()[0];
    // Otra app tomó la cámara (p. ej. para grabar en pantalla dividida): la linterna queda en pausa y no se vuelve a
    // pedir la cámara sola, para no cortar esa grabación. Se reactiva solo con el botón.
    const perdida = () => { if (pista === p) { pista = null; deseo = false; api.encendida = false; try { p.stop(); } catch (e) {} cambiar('ocupada'); } };
    p.addEventListener('ended', perdida);
    p.addEventListener('mute', perdida);
    return p;
  }

  // Debe llamarse dentro de un toque (lo exige el permiso de cámara). Devuelve true si la linterna responde.
  async function activar() {
    if (!api.disponible()) { cambiar('sin-soporte'); return false; }
    cambiar('activando');
    try {
      pista = pista || await abrirCamara();
    } catch (e) {
      const n = e && e.name;
      cambiar(n === 'NotAllowedError' || n === 'SecurityError' ? 'denegada' : n === 'NotReadableError' || n === 'AbortError' ? 'ocupada' : 'sin-soporte');
      return false;
    }
    // Algunos navegadores (iPhone) no anuncian la capacidad pero igual responden: se prueba encenderla un instante
    const caps = pista.getCapabilities ? pista.getCapabilities() : {};
    try {
      if (caps.torch === false) throw new Error('sin linterna');
      await pista.applyConstraints({ advanced: [{ torch: true }] });
      await new Promise((ok) => setTimeout(ok, 300));
      await pista.applyConstraints({ advanced: [{ torch: false }] });
    } catch (e) {
      soltar();
      cambiar('sin-soporte');
      return false;
    }
    permitida = true;
    api.encendida = false;
    ultimoCambio = Date.now();
    cambiar('lista');
    return true;
  }

  // Pide encender o apagar; se llama seguido (varias veces por segundo) y aplica solo los cambios, espaciados
  function poner(encender) {
    if (api.estado !== 'lista') return;
    if (encender) ultimoPedido = Date.now();
    deseo = !!encender;
    aplicar();
  }

  async function aplicar() {
    if (cambiando) return;
    const ahora = Date.now();
    if (deseo && api.encendida && ahora - encendidaDesde > MAX_ENCENDIDA_MS) deseo = false; // apagado de seguridad
    if (deseo === api.encendida) return;
    if (ahora - ultimoCambio < ESPACIO_MS) { setTimeout(aplicar, ESPACIO_MS - (ahora - ultimoCambio)); return; }
    cambiando = true;
    try {
      // La cámara se soltó por inactividad: se vuelve a abrir sin preguntar (el permiso ya se dio). Si otra app la
      // está usando, no se insiste: queda en pausa
      if (!pista && deseo && permitida) {
        try { pista = await abrirCamara(); } catch (e) { deseo = false; cambiar('ocupada'); }
      }
      if (pista) {
        await pista.applyConstraints({ advanced: [{ torch: deseo }] });
        api.encendida = deseo;
        if (deseo) encendidaDesde = Date.now();
      }
    } catch (e) {
      api.encendida = false;
    } finally {
      ultimoCambio = Date.now();
      cambiando = false;
      api.alCambio(api);
    }
    if (deseo !== api.encendida) aplicar();
  }

  function soltar() {
    if (pista) { try { pista.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {}); } catch (e) {} try { pista.stop(); } catch (e) {} }
    pista = null;
    api.encendida = false;
  }

  // Sin pedidos por un rato: se apaga y se suelta la cámara (ahorra batería y quita el aviso de cámara en uso)
  setInterval(() => {
    if (pista && !deseo && !api.encendida && Date.now() - ultimoPedido > SOLTAR_MS) soltar();
    if (api.encendida) aplicar(); // revisa el apagado de seguridad
  }, 5000);
  // En segundo plano no se puede controlar: se apaga
  document.addEventListener('visibilitychange', () => { if (document.hidden) { deseo = false; soltar(); } });

  window.Linterna = api;
})();
