// Guardar resultados: una carpeta del dispositivo (Chrome/Edge en compu) o un ZIP (todos).
// Siempre se copian los archivos originales tal cual (los de Drive se bajan en original); nunca se modifican.

import { Zip, ZipPassThrough } from '../vendor/fflate/fflate.mjs';

export const puedeGuardarEnCarpeta = () => 'showDirectoryPicker' in window;

// Las fotos de Drive se analizan reducidas: al guardar se baja la original.
const contenido = (foto) => (foto.original ? foto.original() : foto.archivo);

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
