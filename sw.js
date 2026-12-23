/* Service worker del buscador: hace que la página abra sin conexión.
   Con cada cambio en los archivos de la lista, subí V (si no, los celulares siguen con la copia vieja).

   Convive con otras apps en laburodigital.github.io (Swole, pedido listo, jarvis-app). La caché
   es una sola para todo el dominio, así que:
   - Solo toca cajas que empiezan con "buscador-fotos-". Nunca borra las de otras apps.
   - Solo atiende pedidos de su propia carpeta (/buscador-fotos/). Google Drive y lo demás pasan de largo.
   - Si otra app le borra la caja (hoy Swole y jarvis-app borran todas las ajenas al actualizarse),
     se vuelve a armar sola con la próxima visita con conexión.
   - Los modelos (~50 MB) NO van acá: van en IndexedDB (js/motor/recursos.js), que esas apps no borran. */
const V = 1;
const PREFIJO = 'buscador-fotos-';
const CAJA = PREFIJO + 'v' + V;
const CARPETA = new URL('./', self.location).pathname;   // /buscador-fotos/

const ARCHIVOS = [
  './', 'index.html', 'manifest.webmanifest', 'css/estilos.css',
  'js/app.js', 'js/agrupador.js', 'js/guardar.js',
  'js/fuentes/local.js', 'js/fuentes/drive.js', 'js/fuentes/drive-config.js',
  'js/motor/trabajador.js', 'js/motor/recursos.js', 'js/motor/detector.js', 'js/motor/alineacion.js',
  'js/motor/reconocedor.js', 'js/motor/calidad.js',
  'vendor/ort/ort.wasm.min.mjs', 'vendor/ort/ort-wasm-simd-threaded.mjs', 'vendor/fflate/fflate.mjs',
  'fuentes-tipograficas/atkinson-hyperlegible-latin-400-normal.woff2',
  'fuentes-tipograficas/atkinson-hyperlegible-latin-700-normal.woff2',
  'fuentes-tipograficas/barlow-condensed-latin-600-normal.woff2',
  'fuentes-tipograficas/barlow-condensed-latin-700-normal.woff2',
  'iconos/icono.svg', 'iconos/apple-touch-icon.png', 'iconos/icono-192.png', 'iconos/icono-512.png',
];
// Pesados: se sirven directo de la red (los guarda recursos.js en IndexedDB).
const PESADOS = /\.(onnx|wasm)$/;

self.addEventListener('install', (e) => {
  // cache: 'reload' = directo de la red, sin la caché del navegador (Pages guarda 10 min):
  // así una versión nueva no se arma con archivos de la anterior.
  e.waitUntil(caches.open(CAJA).then((c) => c.addAll(ARCHIVOS.map((u) => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((cajas) => Promise.all(cajas.filter((k) => k.startsWith(PREFIJO) && k !== CAJA).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const pedido = e.request;
  if (pedido.method !== 'GET') return;
  const url = new URL(pedido.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(CARPETA) || PESADOS.test(url.pathname)) return;

  // La página y sus archivos: la copia de esta versión al instante; si falta (primera vez, o
  // si otra app borró la caja), se baja y se guarda de nuevo.
  const clave = pedido.mode === 'navigate' ? new URL('./', self.location).href : pedido;
  e.respondWith(caches.open(CAJA).then((caja) => caja.match(clave, { ignoreSearch: pedido.mode === 'navigate' }).then((guardada) =>
    guardada || fetch(pedido).then((respuesta) => {
      if (respuesta.ok && (pedido.mode !== 'navigate' || url.pathname === CARPETA || url.pathname.endsWith('/index.html'))) {
        caja.put(clave, respuesta.clone());
      }
      return respuesta;
    }))));
});
