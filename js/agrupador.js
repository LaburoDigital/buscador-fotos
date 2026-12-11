// Agrupar caras por persona. Misma idea que la version de Python (agrupador.py):
// 1. DBSCAN con las caras buenas (dos caras de la misma foto nunca son la misma persona).
// 2. Las caras sueltas se suman a un grupo si se parecen a su PROMEDIO.
// 3. Las caras buenas que siguen sueltas forman su propio grupo (persona que aparece una vez).

import { similitudCoseno, normalizar } from './motor/reconocedor.js';

const RUIDO = -1, SIN_VISITAR = -2;

export function agrupar(caras, { similitud = 0.5, adjuntarDesde = 0.55, esBuena }) {
  const n = caras.length;
  const grupos = new Array(n).fill(RUIDO);
  const buenas = caras.map((_, i) => i).filter((i) => esBuena(caras[i]));
  const vecinas = buenas.map((i) =>
    buenas.filter((j) => similitudCoseno(caras[i].embedding, caras[j].embedding) >= similitud));

  // 1. DBSCAN sobre las caras buenas
  const estado = new Map(buenas.map((i) => [i, SIN_VISITAR]));
  const vecinasDe = new Map(buenas.map((i, k) => [i, vecinas[k]]));
  let actual = 0;
  for (const i of buenas) {
    if (estado.get(i) !== SIN_VISITAR) continue;
    if (vecinasDe.get(i).length < 2) { estado.set(i, RUIDO); continue; }
    estado.set(i, actual);
    const fotos = new Set([caras[i].foto]);
    const cola = [...vecinasDe.get(i)];
    while (cola.length) {
      const j = cola.shift();
      const e = estado.get(j);
      if (e !== SIN_VISITAR && e !== RUIDO) continue;
      if (fotos.has(caras[j].foto)) continue;            // regla "misma foto"
      estado.set(j, actual);
      fotos.add(caras[j].foto);
      if (e === SIN_VISITAR && vecinasDe.get(j).length >= 2) cola.push(...vecinasDe.get(j));
    }
    actual++;
  }
  for (const [i, e] of estado) grupos[i] = e === SIN_VISITAR ? RUIDO : e;

  // 2. Sumar sueltas al grupo con promedio mas parecido
  adjuntar(caras, grupos, adjuntarDesde);

  // 3. Caras buenas que siguen solas: cada una es una persona
  for (const i of buenas) if (grupos[i] === RUIDO) grupos[i] = actual++;
  return grupos;
}

function adjuntar(caras, grupos, umbral) {
  const numeros = [...new Set(grupos.filter((g) => g !== RUIDO))];
  const promedios = new Map(), fotos = new Map();
  for (const g of numeros) {
    const miembros = caras.filter((_, i) => grupos[i] === g);
    const suma = new Float32Array(miembros[0].embedding.length);
    for (const m of miembros) m.embedding.forEach((v, k) => { suma[k] += v; });
    promedios.set(g, normalizar(suma));
    fotos.set(g, new Set(miembros.map((m) => m.foto)));
  }
  caras.forEach((cara, i) => {
    if (grupos[i] !== RUIDO) return;
    const candidatos = numeros
      .map((g) => [g, similitudCoseno(promedios.get(g), cara.embedding)])
      .filter(([g, s]) => s >= umbral && !fotos.get(g).has(cara.foto))
      .sort((a, b) => b[1] - a[1]);
    if (candidatos.length) {
      grupos[i] = candidatos[0][0];
      fotos.get(candidatos[0][0]).add(cara.foto);
    }
  });
}
