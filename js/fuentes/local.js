// Fuente de fotos: archivos elegidos desde el dispositivo (carpeta, varias fotos o arrastrar).
//
// Toda fuente devuelve una lista de objetos { nombre, ruta, archivo } donde `archivo`
// es un Blob/File. Para sumar otra fuente (como drive.js), se escribe otro archivo en
// esta carpeta que devuelva lo mismo (ver docs/extender.md). El resto de la pagina no cambia.

const EXTENSIONES = /\.(jpe?g|png|webp|heic|heif|bmp|gif)$/i;

export function desdeArchivos(lista) {
  return [...lista]
    .filter((f) => f.type.startsWith('image/') || EXTENSIONES.test(f.name))
    .filter((f) => !f.name.startsWith('.'))
    .map((f) => ({ nombre: f.name, ruta: f.webkitRelativePath || f.name, archivo: f }));
}

// Arrastrar y soltar: soporta carpetas enteras (Chrome, Edge, Firefox, Safari).
export async function desdeArrastre(transferencia) {
  const entradas = [...transferencia.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entradas.length) return desdeArchivos(transferencia.files);
  const archivos = [];
  for (const entrada of entradas) await recorrer(entrada, '', archivos);
  return desdeArchivos(archivos);
}

async function recorrer(entrada, carpeta, archivos) {
  if (entrada.isFile) {
    const archivo = await new Promise((ok, mal) => entrada.file(ok, mal));
    Object.defineProperty(archivo, 'webkitRelativePath', { value: carpeta + archivo.name });
    archivos.push(archivo);
  } else if (entrada.isDirectory) {
    const lector = entrada.createReader();
    let tanda;
    do {
      tanda = await new Promise((ok, mal) => lector.readEntries(ok, mal));
      for (const hija of tanda) await recorrer(hija, `${carpeta}${entrada.name}/`, archivos);
    } while (tanda.length);
  }
}
