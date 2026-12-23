// Guardar resultados: Fotos del celular (hoja de compartir), una carpeta del dispositivo (Chrome/Edge en compu) o un ZIP (todos).
// Siempre se copian los archivos originales tal cual (los de Drive se bajan en original); nunca se modifican.

import { Zip, ZipPassThrough } from '../vendor/fflate/fflate.mjs';

export const puedeGuardarEnCarpeta = () => 'showDirectoryPicker' in window;

// Las fotos de Drive se analizan reducidas: al guardar se baja la original (una vez: queda en `foto.bajada`).
const contenido = async (foto) => {
  if (!foto.original) return foto.archivo;
  foto.bajada ??= await foto.original();
  return foto.bajada;
};

const limpiar = (nombre) => nombre.replace(/[\\/:*?"<>|]/g, '').trim() || 'Sin nombre';

function nombresUnicos(fotos) {
  const usados = new Set();
  return fotos.map((f) => {
    let nombre = limpiar(f.nombre), n = 2;
    const punto = nombre.lastIndexOf('.');
    while (usados.has(nombre.toLowerCase())) {
      nombre = punto > 0 ? `${f.nombre.slice(0, punto)} (${n++})${f.nombre.slice(punto)}` : `${f.nombre} (${n++})`;
    }
    usados.add(nombre.toLowerCase());
    return nombre;
  });
}

export async function guardarEnCarpeta(carpetas) {
  let destino;
  try {
    destino = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch {
    return;  // la persona cancelo
  }
  for (const { carpeta, fotos } of carpetas) {
    const dir = carpeta ? await destino.getDirectoryHandle(limpiar(carpeta), { create: true }) : destino;
    const nombres = nombresUnicos(fotos);
    for (let i = 0; i < fotos.length; i++) {
      const archivo = await dir.getFileHandle(nombres[i], { create: true });
      const escritura = await archivo.createWritable();
      await escritura.write(await contenido(fotos[i]));
      await escritura.close();
    }
  }
}

// ZIP sin comprimir (las fotos JPG ya vienen comprimidas): rapido y liviano para el celular.
export async function descargarZip(carpetas, nombreZip) {
  const partes = [];
  const zip = new Zip((error, trozo) => { if (!error) partes.push(trozo); });
  for (const { carpeta, fotos } of carpetas) {
    const nombres = nombresUnicos(fotos);
    for (let i = 0; i < fotos.length; i++) {
      const entrada = new ZipPassThrough(carpeta ? `${limpiar(carpeta)}/${nombres[i]}` : nombres[i]);
      zip.add(entrada);
      entrada.push(new Uint8Array(await (await contenido(fotos[i])).arrayBuffer()), true);
    }
  }
  zip.end();
  const enlace = document.createElement('a');
  enlace.href = URL.createObjectURL(new Blob(partes, { type: 'application/zip' }));
  enlace.download = nombreZip;
  enlace.click();
  setTimeout(() => URL.revokeObjectURL(enlace.href), 60_000);
}

// ---------- Guardar en Fotos (iPhone y Android): hoja de compartir con los archivos ----------
// En el iPhone la hoja ofrece "Guardar N imágenes", que las pone directo en Fotos.
// Safari solo deja abrir la hoja justo después de un toque: por eso todo lo que hay que bajar
// (originales de Drive) se baja antes, con `prepararParaCompartir`, y la hoja se abre en el toque siguiente.

const TIPOS = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', gif: 'image/gif', bmp: 'image/bmp' };
export const POR_TANDA = 30;   // con cientos de fotos juntas la hoja de compartir puede fallar: van de a 30

export function puedeCompartirFotos() {
  if (!navigator.canShare || !navigator.share) return false;
  try {
    return navigator.canShare({ files: [new File([new Uint8Array([255, 216, 255])], 'prueba.jpg', { type: 'image/jpeg' })] });
  } catch { return false; }
}

export const faltaPreparar = (fotos) => fotos.some((f) => f.original && !f.bajada);

export async function prepararParaCompartir(fotos, alAvanzar = () => {}) {
  let n = 0;
  for (const f of fotos) {
    if (f.original && !f.bajada) await contenido(f);
    alAvanzar(++n, fotos.length);
  }
}

// Llamar directo desde el toque, sin esperar nada antes. Devuelve 'listo', 'cancelado' o 'error'.
export async function compartirFotos(fotos) {
  const nombres = nombresUnicos(fotos);
  const archivos = fotos.map((f, i) => {
    const datos = f.original ? f.bajada : f.archivo;
    const extension = nombres[i].split('.').pop().toLowerCase();
    return new File([datos], nombres[i], { type: datos.type || TIPOS[extension] || 'image/jpeg' });
  });
  try {
    await navigator.share({ files: archivos });
    return 'listo';
  } catch (error) {
    return error.name === 'AbortError' ? 'cancelado' : 'error';
  }
}
