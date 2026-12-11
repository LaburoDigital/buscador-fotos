// Enderezar la cara: la gira, escala y mueve para que ojos, nariz y boca queden
// siempre en el mismo lugar de un cuadrado de 112 x 112 (lo que espera SFace).

// Posiciones "ideales" de ojo der, ojo izq, nariz, boca der, boca izq (las de OpenCV).
export const PLANTILLA = [
  [38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041],
];
export const LADO = 112;

// Transformacion de similitud (escala + giro + movimiento, sin deformar) que mejor
// lleva los 5 puntos de la foto a la plantilla, por minimos cuadrados.
// Devuelve [a, b, tx, ty]:  x' = a*x - b*y + tx ;  y' = b*x + a*y + ty
export function similitud(origen, destino = PLANTILLA) {
  const n = origen.length;
  let msx = 0, msy = 0, mdx = 0, mdy = 0;
  for (let i = 0; i < n; i++) {
    msx += origen[i][0] / n; msy += origen[i][1] / n; mdx += destino[i][0] / n; mdy += destino[i][1] / n;
  }
  let punto = 0, cruz = 0, norma = 0;
  for (let i = 0; i < n; i++) {
    const sx = origen[i][0] - msx, sy = origen[i][1] - msy;
    const dx = destino[i][0] - mdx, dy = destino[i][1] - mdy;
    punto += sx * dx + sy * dy;
    cruz += sx * dy - sy * dx;
    norma += sx * sx + sy * sy;
  }
  const a = punto / norma, b = cruz / norma;
  return [a, b, mdx - (a * msx - b * msy), mdy - (b * msx + a * msy)];
}

// Dibuja la cara enderezada en un lienzo de 112x112 a partir de la imagen original.
export function recortar(imagen, puntos) {
  const [a, b, tx, ty] = similitud(puntos);
  const lienzo = new OffscreenCanvas(LADO, LADO);
  const ctx = lienzo.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.setTransform(a, b, -b, a, tx, ty);
  ctx.drawImage(imagen, 0, 0);
  return ctx.getImageData(0, 0, LADO, LADO);
}
