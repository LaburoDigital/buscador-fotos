// Trabajador: corre todo el motor en un hilo aparte para que la pagina no se trabe.
// Recibe una foto y devuelve sus caras con embedding, medidas de calidad y miniaturas.
// Si el navegador no tiene OffscreenCanvas en los hilos (Safari anterior a iOS 16.4),
// app.js carga este mismo archivo en la pagina (plan B, ver HiloLocal) y usa `atender`.

import * as ort from '../../vendor/ort/ort.wasm.min.mjs';
import { detectar } from './detector.js';
import { recortar } from './alineacion.js';
import { embedding } from './reconocedor.js';
import { nitidez, desvioPerfil, distanciaOjos } from './calidad.js';

const LADO_BUSQUEDA = 1600;   // para ENCONTRAR caras alcanza con esto (mas rapido)
const LADO_ORIGINAL = 8192;   // las caras se recortan de la foto entera; solo se achica si es gigante (no gana tiempo: abrir igual la decodifica toda)
const TAM_MINIMO = 36;        // caras mas chicas (en la imagen de busqueda) se ignoran
const LADO_VISTA = 640;       // miniatura de la foto para mostrar en la pagina

let detector, reconocedor;

// `recursos` trae los modelos y el wasm ya bajados (recursos.js, en la pagina): el hilo no pide nada a internet.
async function iniciar(recursos) {
  if (typeof OffscreenCanvas === 'undefined') throw new Error('sin-offscreen');
  ort.env.logLevel = 'error';
  ort.env.wasm.wasmPaths = new URL('../../vendor/ort/', import.meta.url).href;
  ort.env.wasm.wasmBinary = recursos.wasm;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  const opciones = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 };
  detector = await ort.InferenceSession.create(new Uint8Array(recursos.detector), opciones);
  reconocedor = await ort.InferenceSession.create(new Uint8Array(recursos.reconocedor), opciones);
}

async function analizar(archivo, { espejo = false } = {}) {
  const t = { inicio: performance.now() }, marca = (k) => { t[k] = performance.now(); };
  let foto;
  try {
    foto = await createImageBitmap(archivo, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('formato');  // p. ej. HEIC en navegadores que no lo leen
  }
  marca('abrir');
  let original = foto;
  try {
    original = await achicar(foto, LADO_ORIGINAL);
    return await analizarAbierta(foto, original, t, marca, espejo);
  } finally {   // libera la foto abierta ya (con 2 hilos y fotos de 24 MP la memoria del celular importa)
    if (original !== foto) original.close();
    foto.close();
  }
}

async function analizarAbierta(foto, original, t, marca, espejo) {
  marca('achicar');
  const escala = Math.min(1, LADO_BUSQUEDA / Math.max(original.width, original.height));
  const w = Math.round(original.width * escala), h = Math.round(original.height * escala);
  const pw = Math.ceil(w / 32) * 32, ph = Math.ceil(h / 32) * 32;  // YuNet pide multiplos de 32

  const lienzo = new OffscreenCanvas(pw, ph);
  const ctx = lienzo.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, pw, ph);
  ctx.drawImage(original, 0, 0, w, h);
  const pixeles = aBGRPlanar(ctx.getImageData(0, 0, pw, ph));
  marca('preparar');
  const encontradas = await detectar(ort, detector, pixeles, pw, ph, w, h);
  marca('detectar');

  const caras = [];
  for (const c of encontradas) {
    if (Math.min(c.caja[2], c.caja[3]) < TAM_MINIMO) continue;
    const caja = c.caja.map((v) => v / escala);                  // a coordenadas de la original
    const puntos = c.puntos.map(([x, y]) => [x / escala, y / escala]);
    const recorte = recortar(original, puntos);
    caras.push({
      caja, puntos, confianza: c.confianza,
      embedding: await embedding(ort, reconocedor, recorte, { espejo }),
      nitidez: nitidez(recorte), desvio: desvioPerfil(puntos), ojos: distanciaOjos(puntos),
      miniatura: await miniaturaCara(original, caja),
    });
  }
  marca('caras');
  const vista = await miniaturaFoto(original);
  marca('vista');
  const tiempos = {}; let antes = t.inicio;
  for (const k of ['abrir', 'achicar', 'preparar', 'detectar', 'caras', 'vista']) { tiempos[k] = Math.round(t[k] - antes); antes = t[k]; }
  return { ancho: original.width, alto: original.height, vista, caras, tiempos, tamOriginal: [foto.width, foto.height] };
}

async function achicar(imagen, lado) {
  const escala = lado / Math.max(imagen.width, imagen.height);
  if (escala >= 1) return imagen;
  return createImageBitmap(imagen, {
    resizeWidth: Math.round(imagen.width * escala), resizeHeight: Math.round(imagen.height * escala),
    resizeQuality: 'high',
  });
}

function aBGRPlanar({ data, width, height }) {
  const plano = width * height, salida = new Float32Array(3 * plano);
  for (let i = 0; i < plano; i++) {
    salida[i] = data[i * 4 + 2];             // B
    salida[plano + i] = data[i * 4 + 1];     // G
    salida[2 * plano + i] = data[i * 4];     // R
  }
  return salida;
}

async function miniaturaCara(imagen, [x, y, w, h], lado = 160) {
  const m = 0.25 * Math.max(w, h);
  const l = Math.min(Math.max(w, h) + 2 * m, imagen.width, imagen.height);
  // el cuadrado se corre para no salirse de la foto (si no, quedan bordes negros)
  const cx = Math.min(Math.max(x + w / 2, l / 2), imagen.width - l / 2);
  const cy = Math.min(Math.max(y + h / 2, l / 2), imagen.height - l / 2);
  const lienzo = new OffscreenCanvas(lado, lado);
  const ctx = lienzo.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(imagen, cx - l / 2, cy - l / 2, l, l, 0, 0, lado, lado);
  return lienzo.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
}

async function miniaturaFoto(imagen) {
  const escala = Math.min(1, LADO_VISTA / Math.max(imagen.width, imagen.height));
  const w = Math.round(imagen.width * escala), h = Math.round(imagen.height * escala);
  const lienzo = new OffscreenCanvas(w, h);
  const ctx = lienzo.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(imagen, 0, 0, w, h);
  return lienzo.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
}

export async function atender(data, responder) {
  try {
    if (data.tipo === 'iniciar') {
      await iniciar(data.recursos);
      responder({ tipo: 'listo' });
    } else if (data.tipo === 'analizar') {
      const resultado = await analizar(data.archivo, { espejo: data.espejo });
      responder({ tipo: 'resultado', id: data.id, resultado });
    }
  } catch (error) {
    responder({ tipo: 'error', id: data.id, motivo: error.message });
  }
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => atender(data, (respuesta) => self.postMessage(respuesta));
}
