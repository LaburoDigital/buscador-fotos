// Archivos pesados del reconocimiento (~50 MB): se bajan una sola vez, con progreso, y quedan en IndexedDB.
// No van en la caché del service worker a propósito: en laburodigital.github.io conviven otras apps
// (Swole, jarvis-app) cuyo service worker borra todas las cachés que no son suyas al actualizarse.
// IndexedDB no la tocan, así que el modelo no se vuelve a bajar cada vez que se actualiza Swole.

const BASE = new URL('../../', import.meta.url);
// Los tamaños van fijos: Pages puede mandar el wasm comprimido y entonces Content-Length no sirve para el progreso.
const ARCHIVOS = [
  { clave: 'detector', ruta: 'modelos/face_detection_yunet_2026may.onnx', bytes: 229_738 },
  { clave: 'reconocedor', ruta: 'modelos/face_recognition_sface_2021dec.onnx', bytes: 38_688_787 },
  { clave: 'wasm', ruta: 'vendor/ort/ort-wasm-simd-threaded.wasm', bytes: 11_246_032 },   // onnxruntime-web 1.20.1
];
const TOTAL = ARCHIVOS.reduce((n, a) => n + a.bytes, 0);
export const MEGAS = Math.round(TOTAL / 1e6);   // 50

// Nombres con prefijo propio: la base es del dominio entero (compartido con las otras apps).
const BASE_DATOS = 'buscador-fotos', ALMACEN = 'archivos';
const claveGuardada = (a) => `${a.ruta}#${a.bytes}`;   // si cambia el archivo, cambia la clave

function abrirBase() {
  return new Promise((ok, mal) => {
    if (!globalThis.indexedDB) return mal(new Error('sin-indexeddb'));
    const pedido = indexedDB.open(BASE_DATOS, 1);
    pedido.onupgradeneeded = () => pedido.result.createObjectStore(ALMACEN);
    pedido.onsuccess = () => ok(pedido.result);
    pedido.onerror = () => mal(pedido.error);
  });
}

function operar(base, modo, hacer) {
  return new Promise((ok, mal) => {
    const tx = base.transaction(ALMACEN, modo);
    const pedido = hacer(tx.objectStore(ALMACEN));
    tx.oncomplete = () => ok(pedido.result);
    tx.onerror = tx.onabort = () => mal(tx.error);
  });
}

let base = null;
const conBase = async () => (base ??= abrirBase().catch(() => null));   // sin IndexedDB (modo privado viejo): se baja siempre

// true si ya están los tres archivos: la página arranca el motor sin pedir nada a internet.
export async function yaBajados() {
  const b = await conBase();
  if (!b) return false;
  try {
    const claves = await operar(b, 'readonly', (a) => a.getAllKeys());
    return ARCHIVOS.every((a) => claves.includes(claveGuardada(a)));
  } catch { return false; }
}

// Devuelve { detector, reconocedor, wasm } como ArrayBuffer. alAvanzar(bytes, total) mientras baja.
export async function obtenerRecursos(alAvanzar = () => {}) {
  const b = await conBase();
  const listos = {};
  let bajados = 0;
  for (const a of ARCHIVOS) {
    let datos = null;
    if (b) { try { datos = await operar(b, 'readonly', (al) => al.get(claveGuardada(a))); } catch { /* se baja */ } }
    if (!datos) {
      const antes = bajados;
      datos = await bajar(new URL(a.ruta, BASE), (n) => alAvanzar(antes + Math.min(n, a.bytes), TOTAL));
      if (b) {
        try {
          // Se borran las versiones viejas del mismo archivo antes de guardar la nueva.
          const viejas = (await operar(b, 'readonly', (al) => al.getAllKeys())).filter((k) => k.startsWith(`${a.ruta}#`));
          for (const k of viejas) await operar(b, 'readwrite', (al) => al.delete(k));
          await operar(b, 'readwrite', (al) => al.put(datos, claveGuardada(a)));
        } catch { /* sin lugar: anda igual, la próxima vez se vuelve a bajar */ }
      }
    }
    bajados += a.bytes;
    alAvanzar(bajados, TOTAL);
    listos[a.clave] = datos;
  }
  navigator.storage?.persist?.().catch(() => {});   // pide que el navegador no lo borre si falta lugar
  return listos;
}

async function bajar(url, alAvanzar) {
  const respuesta = await fetch(url);
  if (!respuesta.ok) throw new Error('sin-red');
  if (!respuesta.body?.getReader) return respuesta.arrayBuffer();
  const lector = respuesta.body.getReader();
  const partes = [];
  let n = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    partes.push(value);
    n += value.length;
    alAvanzar(n);
  }
  const todo = new Uint8Array(n);
  let pos = 0;
  for (const p of partes) { todo.set(p, pos); pos += p.length; }
  return todo.buffer;
}
