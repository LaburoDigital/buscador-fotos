// Calidad de cada cara: una cara borrosa, chica o de perfil da un embedding malo.
// Mismas medidas que la version de Python (calidad.py).

export const NITIDEZ_MINIMA = 60;
export const DESVIO_MAXIMO = 0.45;
export const OJOS_MINIMO = 24;

// Varianza del Laplaciano sobre el recorte de 112x112 en grises (como cv2.Laplacian).
export function nitidez({ data, width, height }) {
  const gris = new Float32Array(width * height);
  for (let i = 0; i < gris.length; i++) {
    gris[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }
  const v = (x, y) => gris[reflejar(y, height) * width + reflejar(x, width)];
  let suma = 0, suma2 = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const lap = v(x - 1, y) + v(x + 1, y) + v(x, y - 1) + v(x, y + 1) - 4 * v(x, y);
      suma += lap; suma2 += lap * lap;
    }
  }
  const n = width * height;
  return suma2 / n - (suma / n) ** 2;
}

function reflejar(i, n) { return i < 0 ? -i : i >= n ? 2 * n - i - 2 : i; }

// Que tan de costado esta la cara: corrimiento de la nariz respecto al centro de los ojos.
export function desvioPerfil(puntos) {
  const [a, b, nariz] = puntos;
  const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (dist < 1e-6) return 1;
  const dx = (b[0] - a[0]) / dist, dy = (b[1] - a[1]) / dist;
  const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
  return Math.abs((nariz[0] - cx) * dx + (nariz[1] - cy) * dy) / dist;
}

export function distanciaOjos(puntos) {
  return Math.hypot(puntos[1][0] - puntos[0][0], puntos[1][1] - puntos[0][1]);
}

export function esBuena({ nitidez: n, desvio, ojos }) {
  return n >= NITIDEZ_MINIMA && desvio <= DESVIO_MAXIMO && ojos >= OJOS_MINIMO;
}
