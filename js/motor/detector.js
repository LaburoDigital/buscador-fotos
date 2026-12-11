// Detector de caras: red YuNet (licencia MIT, OpenCV Zoo).
// Misma logica que cv2.FaceDetectorYN, verificada contra OpenCV (diferencia < 0,0001 px).

const PASOS = [8, 16, 32];

// pixeles: Float32Array BGR en planos (3 x alto x ancho), con alto y ancho multiplos de 32.
export async function detectar(ort, sesion, pixeles, ancho, alto, anchoReal, altoReal,
                               { umbral = 0.8, nms = 0.3 } = {}) {
  const entrada = new ort.Tensor('float32', pixeles, [1, 3, alto, ancho]);
  const salida = await sesion.run({ input: entrada });
  const candidatas = [];

  for (const paso of PASOS) {
    const columnas = ancho / paso;
    const cls = salida[`cls_${paso}`].data, obj = salida[`obj_${paso}`].data;
    const caja = salida[`bbox_${paso}`].data, pts = salida[`kps_${paso}`].data;
    for (let i = 0; i < cls.length; i++) {
      // confianza = raiz de (es una cara) x (hay un objeto aca)
      const conf = Math.sqrt(limitar(cls[i]) * limitar(obj[i]));
      if (conf < umbral) continue;
      const fila = Math.floor(i / columnas), col = i % columnas;
      const cx = (col + caja[i * 4]) * paso, cy = (fila + caja[i * 4 + 1]) * paso;
      const w = Math.exp(caja[i * 4 + 2]) * paso, h = Math.exp(caja[i * 4 + 3]) * paso;
      const puntos = [];
      for (let n = 0; n < 5; n++) {
        puntos.push([(pts[i * 10 + 2 * n] + col) * paso, (pts[i * 10 + 2 * n + 1] + fila) * paso]);
      }
      candidatas.push({ caja: [cx - w / 2, cy - h / 2, w, h], puntos, confianza: conf });
    }
  }
  // Las caras pegadas al borde del relleno (zona negra agregada) no existen.
  return suprimirDuplicadas(candidatas, nms)
    .filter((c) => c.caja[0] < anchoReal && c.caja[1] < altoReal);
}

function limitar(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

// NMS: si dos detecciones se superponen mucho, son la misma cara; queda la mas segura.
function suprimirDuplicadas(candidatas, umbralSuperposicion) {
  candidatas.sort((a, b) => b.confianza - a.confianza);
  const elegidas = [];
  for (const c of candidatas) {
    if (elegidas.every((e) => superposicion(e.caja, c.caja) <= umbralSuperposicion)) elegidas.push(c);
  }
  return elegidas;
}

function superposicion([ax, ay, aw, ah], [bx, by, bw, bh]) {
  const x1 = Math.max(ax, bx), y1 = Math.max(ay, by);
  const x2 = Math.min(ax + aw, bx + bw), y2 = Math.min(ay + ah, by + bh);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (aw * ah + bw * bh - inter || 1);
}
