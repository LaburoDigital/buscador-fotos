// Prueba de punta a punta en navegadores reales (Playwright). No se publica: es para la compu.
//
//   FOTOS=C:/ruta/a/fotos  node prueba.mjs
//
// FOTOS: carpeta con fotos de un evento donde alguien aparece en 2 o más fotos.
// PW: ruta a la librería playwright si no está instalada en el proyecto
//     (con el CLI global: "$(npm root -g)/@playwright/cli/node_modules/playwright").
// SALIDA: carpeta para capturas (por defecto ./prueba-salida, no se sube).
//
// Imita laburodigital.github.io: sirve el buscador en /buscador-fotos/ y una Swole falsa en /swole/
// cuyo service worker borra las cachés ajenas igual que el de Swole real (19/12).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium, webkit, devices } = require(process.env.PW || 'playwright');
const RAIZ = path.dirname(fileURLToPath(import.meta.url));
const FOTOS = process.env.FOTOS;
const SALIDA = process.env.SALIDA || path.join(RAIZ, 'prueba-salida');
if (!FOTOS) { console.error('Falta FOTOS=carpeta con fotos'); process.exit(1); }
fs.mkdirSync(SALIDA, { recursive: true });
const fotos = fs.readdirSync(FOTOS).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).map((f) => path.join(FOTOS, f));

// ---------- Servidor: el dominio con dos apps ----------
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const SWOLE = {
  '/swole/': '<!doctype html><title>Swole falsa</title><script>navigator.serviceWorker.register("sw.js")</script>',
  '/swole/sw.js': `const VERSION = 'swole-v' + (new URL(location).searchParams.get('v') || 1); const IMG = 'swole-img-1';
    self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.put('./', new Response('swole'))).then(() => self.skipWaiting())));
    self.addEventListener('activate', e => e.waitUntil(caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== IMG).map(k => caches.delete(k)))).then(() => self.clients.claim())));`,
};
const pedidos = [];
const servidor = http.createServer((req, res) => {
  const ruta = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  pedidos.push(ruta);
  if (SWOLE[ruta]) { res.writeHead(200, { 'content-type': ruta.endsWith('.js') ? 'text/javascript' : 'text/html' }); return res.end(SWOLE[ruta]); }
  if (!ruta.startsWith('/buscador-fotos/')) { res.writeHead(404); return res.end(); }
  let archivo = path.join(RAIZ, ruta.slice('/buscador-fotos/'.length));
  if (archivo.endsWith(path.sep) || ruta.endsWith('/')) archivo = path.join(archivo, 'index.html');
  fs.readFile(archivo, (error, datos) => {
    if (error) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TIPOS[path.extname(archivo)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(datos);
  });
});
await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
// "localhost" y no 127.0.0.1: es contexto seguro, así se registra el service worker
const ORIGEN = `http://localhost:${servidor.address().port}`;
const URL_APP = `${ORIGEN}/buscador-fotos/`;

// ---------- Utilidades ----------
const resultados = [];
const chequear = (nombre, ok, detalle = '') => { resultados.push({ nombre, ok, detalle }); console.log(`${ok ? 'OK  ' : 'FALLA'} ${nombre}${detalle ? ` (${detalle})` : ''}`); };
const esperarAnalisis = (p, timeout = 240_000) => p.waitForFunction(() => {
  const e = window.__estado; return e && e.fotos.length && e.fotos.every((f) => f.listo) && !e.porBajar;
}, null, { timeout, polling: 500 });
// Simula la hoja de compartir del celular (Playwright no la tiene): guarda lo que se le pasa.
const hojaFalsa = () => {
  window.__compartidos = [];
  navigator.canShare = (d) => Boolean(d?.files?.length);
  navigator.share = async (d) => { window.__compartidos.push(d.files.map((f) => `${f.name}|${f.type}|${f.size}`)); };
};

async function flujoCompleto(p, nombre, { celular = false, etiqueta = /./ } = {}) {
  const sinPublicar = await p.locator('#exigencia').count();
  chequear(`${nombre}: sin control de Exigencia`, sinPublicar === 0);
  await p.locator('#aviso-descarga').waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  const aviso = await p.locator('#aviso-descarga').textContent();
  chequear(`${nombre}: avisa los MB antes de bajar`, /\d+ MB/.test(aviso || ''), aviso?.trim());

  const textos = new Set();
  const espia = setInterval(() => p.locator('#progreso-texto').textContent().then((t) => t && textos.add(t)).catch(() => {}), 150);
  await p.locator('#elegir-fotos').setInputFiles(fotos);
  await esperarAnalisis(p);
  clearInterval(espia);
  const preparando = [...textos].filter((t) => t.startsWith('Preparando el reconocimiento'));
  chequear(`${nombre}: muestra progreso de la descarga`, preparando.some((t) => /: [1-9]\d* de \d+ MB/.test(t)),
    `${preparando.length} textos distintos, p. ej. "${preparando[Math.floor(preparando.length / 2)]}"`);
  await p.screenshot({ path: path.join(SALIDA, `${nombre}-1-analizado.png`), fullPage: true });

  const caras = p.locator('#caras .cara');
  const nCaras = await caras.count();
  chequear(`${nombre}: muestra caras para tocar`, nCaras > 0, `${nCaras} caras`);
  // La persona que más aparece (primera, ordenadas por cantidad de fotos)
  const cuenta = await caras.first().locator('.cara__cuenta').textContent();
  await caras.first().click();
  await p.waitForTimeout(400);
  const seguras = await p.locator('#grilla-seguras .foto').count();
  chequear(`${nombre}: tocar una cara muestra sus fotos`, seguras >= parseInt(cuenta, 10), `${cuenta} en la cara, ${seguras} seguras`);
  chequear(`${nombre}: sin números visibles en las seguras`, (await p.locator('#grilla-seguras .foto__numero').count()) === 0);
  const lector = await p.locator('#grilla-seguras .foto').first().getAttribute('aria-label');
  chequear(`${nombre}: el parecido queda para lector de pantalla`, /se parece \d+ sobre 100/.test(lector || ''), lector);
  await p.screenshot({ path: path.join(SALIDA, `${nombre}-2-persona.png`), fullPage: true });

  // No es + Deshacer
  await p.locator('#grilla-seguras .foto').first().click();
  await p.locator('#no-es').click();
  await p.waitForTimeout(200);
  chequear(`${nombre}: "No es" saca la foto`, (await p.locator('#grilla-seguras .foto').count()) === seguras - 1);
  chequear(`${nombre}: aparece Deshacer`, await p.locator('#deshacer').isVisible());
  await p.screenshot({ path: path.join(SALIDA, `${nombre}-3-deshacer.png`) });
  await p.locator('#deshacer-boton').click();
  await p.waitForTimeout(200);
  chequear(`${nombre}: Deshacer la devuelve`, (await p.locator('#grilla-seguras .foto').count()) === seguras);

  if (celular) {
    const boton = p.locator('#guardar-fotos');
    const texto = await boton.textContent();
    chequear(`${nombre}: botón para guardar en el celular`, await boton.isVisible() && etiqueta.test(texto), texto);
    await boton.click();
    await p.waitForTimeout(300);
    const compartidos = await p.evaluate(() => window.__compartidos);
    chequear(`${nombre}: comparte las fotos seguras como archivos de imagen`,
      compartidos.length === 1 && compartidos[0].length === seguras && compartidos[0].every((f) => /\|image\/\w+\|\d+$/.test(f)),
      JSON.stringify(compartidos[0]?.slice(0, 2)));
  } else {
    chequear(`${nombre}: en la compu no aparece "Guardar en Fotos"`, !(await p.locator('#guardar-fotos').isVisible()));
  }

  // Elegir otra persona cambia la lista
  if (nCaras > 1) {
    await caras.nth(1).click();
    await p.waitForTimeout(300);
    chequear(`${nombre}: tocar otra cara cambia la persona`, (await p.locator('#caras .cara[aria-pressed="true"]').count()) === 1);
  }
  // Separar por personas: mismas personas que las caras
  await p.locator('#boton-separar').click();
  const carpetas = await p.locator('#lista-personas .persona').count();
  const personas = await p.evaluate(() => window.__estado.personas.length);
  chequear(`${nombre}: separar arma una carpeta por persona del paso 2`, carpetas === personas && nCaras === Math.min(12, personas), `${carpetas} carpetas, ${personas} personas, ${nCaras} caras a la vista`);
  await p.screenshot({ path: path.join(SALIDA, `${nombre}-4-separar.png`), fullPage: true });
}

// ---------- 1. Compu (Chrome): flujo, service worker, sin conexión y convivencia con Swole ----------
{
  const navegador = await chromium.launch({ channel: process.env.CANAL || 'chrome' });
  const contexto = await navegador.newContext({ viewport: { width: 1366, height: 900 } });
  const errores = [];
  // Swole entra primero y deja sus cajas
  const swole = await contexto.newPage();
  await swole.goto(`${ORIGEN}/swole/`);
  await swole.waitForTimeout(1500);
  await swole.evaluate(() => caches.open('swole-img-1').then((c) => c.put('/swole/x', new Response('x'))));

  const p = await contexto.newPage();
  p.on('pageerror', (e) => errores.push(e.message));
  p.on('console', (m) => m.type() === 'error' && errores.push(m.text()));
  await p.goto(URL_APP);
  await flujoCompleto(p, 'compu');
  await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 20_000 }).catch(() => {});
  const cajas = await p.evaluate(() => caches.keys());
  chequear('compu: el service worker no borró las cajas de Swole', cajas.includes('swole-v1') && cajas.includes('swole-img-1'), cajas.join(', '));
  chequear('compu: la caja del buscador tiene prefijo propio', cajas.some((k) => k.startsWith('buscador-fotos-')), cajas.join(', '));
  chequear('compu: sin errores en la consola', !errores.length, errores.slice(0, 3).join(' | '));

  // Sin conexión: abre, y el motor arranca desde IndexedDB sin bajar nada
  await contexto.setOffline(true);
  const q = await contexto.newPage();
  await q.goto(URL_APP);
  chequear('sin conexión: la página abre', (await q.locator('h1').textContent())?.includes('Encontrá'));
  await q.waitForTimeout(500);
  chequear('sin conexión: no vuelve a avisar la descarga', await q.locator('#aviso-descarga').isHidden());
  await q.locator('#elegir-fotos').setInputFiles(fotos.slice(0, 3));
  await esperarAnalisis(q, 120_000).catch(() => {});
  const sinRed = await q.evaluate(() => window.__estado.fotos.map((f) => f.error || f.caras.length));
  chequear('sin conexión: analiza fotos', sinRed.every((x) => typeof x === 'number'), JSON.stringify(sinRed));
  await q.screenshot({ path: path.join(SALIDA, 'sin-conexion.png') });
  await contexto.setOffline(false);

  // Swole se actualiza: su service worker nuevo borra todas las cajas ajenas
  await swole.evaluate(() => navigator.serviceWorker.register('sw.js?v=2'));
  await swole.waitForTimeout(1500);
  const despues = await p.evaluate(() => caches.keys());
  const modelos = await p.evaluate(() => new Promise((ok) => {
    const r = indexedDB.open('buscador-fotos'); r.onsuccess = () => r.result.transaction('archivos').objectStore('archivos').getAllKeys().onsuccess = (e) => ok(e.target.result.length);
  }));
  chequear('Swole actualizada: los modelos siguen guardados (IndexedDB)', modelos === 3, `cajas: ${despues.join(', ') || 'ninguna'}; modelos: ${modelos}`);
  const antes = pedidos.length;
  const r = await contexto.newPage();
  await r.goto(URL_APP);
  await r.waitForTimeout(1500);
  const rearmada = await r.evaluate(() => caches.keys().then((k) => k.some((n) => n.startsWith('buscador-fotos-'))));
  chequear('Swole actualizada: la caja del buscador se vuelve a armar sola con conexión', rearmada);
  chequear('Swole actualizada: no vuelve a bajar los 50 MB', !pedidos.slice(antes).some((x) => /\.(onnx|wasm)$/.test(x)), pedidos.slice(antes).filter((x) => /\.(onnx|wasm)$/.test(x)).join(', '));
  await navegador.close();
}

// ---------- 2. Android (Chrome emulando un Pixel) ----------
{
  const navegador = await chromium.launch({ channel: process.env.CANAL || 'chrome' });
  const contexto = await navegador.newContext({ ...devices['Pixel 7'] });
  await contexto.addInitScript(hojaFalsa);
  const p = await contexto.newPage();
  await p.goto(URL_APP);
  await flujoCompleto(p, 'android', { celular: true, etiqueta: /^Compartir o guardar/ });
  await navegador.close();
}

// ---------- 3. iPhone (WebKit emulando un iPhone; en Windows corre el plan B, sin hilo aparte) ----------
{
  const navegador = await webkit.launch();
  const contexto = await navegador.newContext({ ...devices['iPhone 13'] });
  await contexto.addInitScript(hojaFalsa);
  const p = await contexto.newPage();
  await p.goto(URL_APP);
  await flujoCompleto(p, 'iphone', { celular: true, etiqueta: /^Guardar en Fotos/ });
  chequear('iphone: corre (plan B o hilo)', await p.evaluate(() => Boolean(window.__motor?.hilos.length)), `planB: ${await p.evaluate(() => window.__motor?.planB)}`);
  await navegador.close();
}

servidor.close();
const fallas = resultados.filter((r) => !r.ok);
console.log(`\n${resultados.length - fallas.length} de ${resultados.length} bien.`);
process.exit(fallas.length ? 1 : 0);
