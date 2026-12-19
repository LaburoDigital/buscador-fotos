// Reconocedor: red SFace (licencia Apache 2.0, OpenCV Zoo).
// Convierte una cara enderezada de 112x112 en 128 numeros (el "embedding").
// Con espejo: tambien se calcula con la cara espejada y se promedian (un poco mas preciso, el doble de trabajo).
// Se usa para la foto de la persona a buscar; las fotos del evento van sin espejo para que cargar sea rapido
// (medido: el parecido cambia menos de 0,03, lejos de los umbrales).

import { LADO } from './alineacion.js';

export async function embedding(ort, sesion, recorte, { espejo = true } = {}) {
  const normal = await correr(ort, sesion, recorte.data, false);
  if (!espejo) return normal;
  const espejada = await correr(ort, sesion, recorte.data, true);
  const suma = new Float32Array(normal.length);
  for (let i = 0; i < suma.length; i++) suma[i] = normal[i] + espejada[i];
  return normalizar(suma);
}

async function correr(ort, sesion, rgba, espejar) {
  // SFace espera RGB en planos (3 x 112 x 112), valores de 0 a 255.
  const plano = LADO * LADO, datos = new Float32Array(3 * plano);
  for (let y = 0; y < LADO; y++) {
    for (let x = 0; x < LADO; x++) {
      const origen = (y * LADO + (espejar ? LADO - 1 - x : x)) * 4, destino = y * LADO + x;
      datos[destino] = rgba[origen];
      datos[plano + destino] = rgba[origen + 1];
      datos[2 * plano + destino] = rgba[origen + 2];
    }
  }
  const salida = await sesion.run({ data: new ort.Tensor('float32', datos, [1, 3, LADO, LADO]) });
  return normalizar(Float32Array.from(salida.fc1.data));
}

export function normalizar(v) {
  let largo = 0;
  for (const x of v) largo += x * x;
  largo = Math.sqrt(largo) || 1;
  return v.map((x) => x / largo);
}

// 1 = identicas, ~0 = nada que ver (vectores ya normalizados).
export function similitudCoseno(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
