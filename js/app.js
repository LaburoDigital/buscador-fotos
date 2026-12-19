// Pagina: une las fuentes de fotos, el motor (en un hilo aparte) y la interfaz.

import { desdeArchivos, desdeArrastre } from './fuentes/local.js';
import { driveConfigurado, precargarDrive, permisoVencido, pedirPermiso, elegirDeDrive } from './fuentes/drive.js';
import { similitudCoseno } from './motor/reconocedor.js';
import { esBuena } from './motor/calidad.js';
import { agrupar } from './agrupador.js';
import { guardarEnCarpeta, descargarZip, puedeGuardarEnCarpeta } from './guardar.js';

const MAX_REFERENCIAS = 5;
const PISO_POSIBLES = 0.36;   // debajo de esto (umbral de OpenCV para SFace) no es la misma persona

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const estado = {
  fotos: [],             // { id, nombre, ruta, archivo, listo, error, vista, ancho, alto, caras }
  referencias: [],       // { embedding, miniatura }
  confirmadas: new Set(),
  descartadas: new Set(),
  personas: [],
  porBajar: 0,           // fotos de Drive que todavia se estan bajando
  fallasDrive: 0,
};

// ---------- Motor: 1 o 2 hilos que analizan fotos ----------
// Plan B: si el hilo aparte no puede arrancar (p. ej. Safari sin OffscreenCanvas en hilos),
// el mismo motor corre en la pagina. Es mas lento y la pagina responde menos, pero anda.
class HiloLocal {
  constructor() {
    if (typeof OffscreenCanvas === 'undefined') {
      globalThis.OffscreenCanvas = class {
        constructor(w, h) {
          const lienzo = document.createElement('canvas');
          lienzo.width = w; lienzo.height = h;
          lienzo.convertToBlob = ({ type, quality } = {}) => new Promise((ok, mal) =>
            lienzo.toBlob((blob) => (blob ? ok(blob) : mal(new Error('lienzo'))), type, quality));
          return lienzo;
        }
      };
    }
    this.onmessage = null;
    this.modulo = import('./motor/trabajador.js');
  }
  postMessage(data) {
    this.modulo.then((m) => m.atender(data, (respuesta) => setTimeout(() => this.onmessage?.({ data: respuesta }))));
  }
  terminate() {}
}

class Motor {
  constructor() {
    // 2 hilos si hay 4 nucleos o mas (tambien en el celular: el iPhone tiene 6). Cada hilo carga los modelos (~40 MB).
    const pedidos = Number(new URLSearchParams(location.search).get('hilos'));   // solo para medir
    const cantidad = pedidos >= 1 && pedidos <= 4 ? pedidos : (navigator.hardwareConcurrency || 1) >= 4 ? 2 : 1;
    this.cola = [];
    this.esperando = new Map();
    this.contador = 0;
    this.hilos = [];
    this.listo = this.arrancar(cantidad);
  }

  async arrancar(cantidad) {
    const nuevoHilo = () => { try { return new Worker(new URL('./motor/trabajador.js', import.meta.url), { type: 'module' }); } catch { return null; } };
    let hilos = Array.from({ length: cantidad }, () => this.crearHilo(nuevoHilo() || new HiloLocal()));
    try {
      await Promise.all(hilos.map((h) => h.listo));
    } catch {
      for (const h of hilos) h.trabajador.terminate();
      hilos = [this.crearHilo(new HiloLocal())];
      this.planB = true;
      await hilos[0].listo;
    }
    this.hilos = hilos;
    this.siguiente();
  }

  crearHilo(trabajador) {
    const hilo = { trabajador, ocupado: false };
    hilo.listo = new Promise((ok, mal) => {
      trabajador.onmessage = ({ data }) => {
        if (data.tipo === 'listo') return ok();
        if (data.tipo === 'error' && data.id === undefined) return mal(new Error(data.motivo));
        const pendiente = this.esperando.get(data.id);
        this.esperando.delete(data.id);
        hilo.ocupado = false;
        data.tipo === 'resultado' ? pendiente.ok(data.resultado) : pendiente.mal(new Error(data.motivo));
        this.siguiente();
      };
      trabajador.onerror = (e) => mal(e instanceof Error ? e : new Error(e.message || 'hilo'));
    });
    hilo.listo.catch(() => {});
    trabajador.postMessage({ tipo: 'iniciar', base: new URL('./', location.href).href });
    return hilo;
  }

  analizar(archivo, { urgente = false, espejo = false } = {}) {
    return new Promise((ok, mal) => {
      const tarea = { id: this.contador++, archivo, espejo, ok, mal };
      urgente ? this.cola.unshift(tarea) : this.cola.push(tarea);
      this.siguiente();
    });
  }

  siguiente() {
    for (const hilo of this.hilos) {
      if (hilo.ocupado || !this.cola.length) continue;
      const tarea = this.cola.shift();
      hilo.ocupado = true;
      this.esperando.set(tarea.id, tarea);
      hilo.trabajador.postMessage({ tipo: 'analizar', id: tarea.id, archivo: tarea.archivo, espejo: tarea.espejo });
    }
  }
}

const motor = new Motor();
let motorRoto = false;
motor.listo.catch(() => {
  motorRoto = true;
  mostrarProgreso('Este navegador no puede correr el reconocimiento. Actualizá el iPhone (iOS 16.4 o más nuevo) o probá con Chrome, Edge, Firefox o Safari actualizados.', 0);
  for (const tarea of motor.cola.splice(0)) tarea.mal(new Error('sin-motor'));
});

// ---------- Paso 1: todas las fotos ----------
$('elegir-fotos').addEventListener('change', (e) => cargarFotos(desdeArchivos(e.target.files)));
$('elegir-carpeta').addEventListener('change', (e) => cargarFotos(desdeArchivos(e.target.files)));
if (!('webkitdirectory' in document.createElement('input')) || matchMedia('(pointer: coarse)').matches) {
  $('boton-carpeta').hidden = true;   // en celulares se eligen varias fotos de una
  $('texto-soltar').textContent = 'Elegí todas las fotos:';
}
// Google Drive: las librerias de Google se cargan al acercarse al boton, no antes.
const botonDrive = $('boton-drive');
botonDrive.hidden = !driveConfigurado();
for (const evento of ['pointerenter', 'focus', 'touchstart']) {
  botonDrive.addEventListener(evento, () => precargarDrive().catch(() => {}), { once: true, passive: true });
}
botonDrive.addEventListener('click', async () => {
  try {
    if (permisoVencido()) { await precargarDrive(); await pedirPermiso(); }
    await elegirDeDrive({
      avisar: (texto) => mostrarProgreso(texto, 0),
      alEmpezar: (n) => { estado.porBajar += n; actualizar(); },
      alLlegar: (foto) => { estado.porBajar--; cargarFotos([foto]); },
      alFallar: () => { estado.porBajar--; estado.fallasDrive++; actualizar(); },
    });
  } catch (error) {
    mostrarProgreso(mensajeDrive(error), 0);
  }
});

function mensajeDrive(error) {
  return {
    'sin-google': 'No se pudo conectar con Google. Revisá la conexión y probá de nuevo.',
    'ventana-bloqueada': 'El navegador bloqueó la ventana de Google. Tocá de nuevo el botón.',
    'sin-permiso': 'Sin permiso de Google Drive no se pueden traer las fotos.',
    'permiso-vencido': 'El permiso de Drive venció. Tocá de nuevo el botón.',
  }[error.message] || 'No se pudieron traer las fotos de Drive. Probá de nuevo.';
}

// Las fotos de Drive se guardan en original y para bajarlas hace falta el permiso vigente.
// Se pide desde el mismo clic (si no, el navegador bloquea la ventana) y se vuelve a tocar.
function faltaPermisoDrive(fotos) {
  if (!fotos.some((f) => f.original) || !permisoVencido()) return false;
  pedirPermiso()
    .then(() => mostrarProgreso('Listo, ya hay permiso de Drive. Tocá de nuevo para guardar.', 1))
    .catch((error) => mostrarProgreso(mensajeDrive(error), 0));
  return true;
}

const zona = $('zona-soltar');
zona.addEventListener('dragover', (e) => { e.preventDefault(); zona.classList.add('soltar--activa'); });
zona.addEventListener('dragleave', () => zona.classList.remove('soltar--activa'));
zona.addEventListener('drop', async (e) => {
  e.preventDefault();
  zona.classList.remove('soltar--activa');
  cargarFotos(await desdeArrastre(e.dataTransfer));
});

function cargarFotos(nuevas) {
  if (!nuevas.length) return;
  const yaEstan = new Set(estado.fotos.map((f) => f.ruta + f.archivo.size));
  const agregar = nuevas.filter((f) => !yaEstan.has(f.ruta + f.archivo.size));
  if (estado.fotos.every((f) => f.listo)) Object.assign(tanda, { inicio: performance.now(), yaListas: estado.fotos.length });
  for (const f of agregar) {
    const foto = { ...f, id: estado.fotos.length, listo: false, error: null, caras: [] };
    estado.fotos.push(foto);
    motor.analizar(f.archivo).then((r) => {
      foto.vista = URL.createObjectURL(r.vista);
      foto.ancho = r.ancho; foto.alto = r.alto;
      foto.tiempos = r.tiempos;
      foto.caras = r.caras.map((c) => ({ ...c, foto: foto.id, miniatura: URL.createObjectURL(c.miniatura) }));
    }).catch((error) => { foto.error = error.message; })
      .finally(() => { foto.listo = true; actualizar(); });
  }
  estado.personas = [];
  $('personas').hidden = true;   // fotos nuevas: hay que volver a separar
  actualizarProgreso();          // ya mismo (con el plan B la pagina queda ocupada analizando)
  dibujarCargadas();
  actualizar();
}

const MINIATURAS_A_LA_VISTA = 12;
let verTodasLasFotos = false;
function dibujarCargadas() {
  const fotos = estado.fotos;
  $('cargadas').hidden = !fotos.length;
  const visibles = verTodasLasFotos ? fotos : fotos.slice(0, MINIATURAS_A_LA_VISTA);
  $('cargadas-grilla').replaceChildren(...visibles.map((f) => {
    const item = document.createElement('div');
    item.className = 'cargada' + (f.error ? ' cargada--error' : f.listo ? '' : ' cargada--esperando');
    item.title = f.error ? `${f.nombre}: no se pudo leer` : f.nombre;
    if (f.vista) item.innerHTML = `<img src="${f.vista}" alt="">`;
    else if (f.error) item.textContent = 'Sin leer';
    if (f.listo && !f.error) {
      const n = document.createElement('span');
      n.className = 'cargada__caras';
      n.textContent = f.caras.length === 1 ? '1 cara' : `${f.caras.length} caras`;
      item.append(n);
    }
    return item;
  }));
  const resto = fotos.length - visibles.length;
  $('cargadas-mas').hidden = resto <= 0 && !verTodasLasFotos;
  $('cargadas-mas').textContent = verTodasLasFotos ? 'Ver menos' : `Ver las ${fotos.length} fotos`;
}
$('cargadas-mas').addEventListener('click', () => { verTodasLasFotos = !verTodasLasFotos; dibujarCargadas(); });

function mostrarProgreso(texto, fraccion) {
  $('progreso').hidden = false;
  $('progreso-texto').textContent = texto;
  $('progreso-relleno').style.width = `${Math.round(fraccion * 100)}%`;
}

// Mientras analiza, la pantalla no se apaga: con el celular bloqueado Safari frena el analisis.
let bloqueoPantalla = null;
function pantallaPrendida(prender) {
  if (prender && !bloqueoPantalla && navigator.wakeLock && document.visibilityState === 'visible') {
    bloqueoPantalla = navigator.wakeLock.request('screen')
      .then((b) => { b.addEventListener('release', () => { bloqueoPantalla = null; }); return b; })
      .catch(() => { bloqueoPantalla = null; });
  } else if (!prender && bloqueoPantalla) {
    bloqueoPantalla.then((b) => b?.release());
    bloqueoPantalla = null;
  }
}
document.addEventListener('visibilitychange', () => actualizar());   // al volver a la pagina se vuelve a pedir

// Tiempo que falta: lo que se tardo desde que arranco la tanda, repartido entre las fotos ya listas
// (con 2 hilos terminan de a pares, asi que no sirve medir entre una y la siguiente).
const tanda = { inicio: 0, yaListas: 0 };
function faltan(listas, total) {
  const hechas = listas - tanda.yaListas;
  if (hechas < 2) return '';
  const porFoto = (performance.now() - tanda.inicio) / hechas;
  const segundos = Math.round((porFoto * (total - listas)) / 1000);
  if (segundos < 10) return ' Ya casi.';
  if (segundos < 60) return ` Faltan unos ${Math.ceil(segundos / 10) * 10} segundos.`;
  return ` Faltan unos ${Math.round(segundos / 60)} min.`;
}

function actualizarProgreso() {
  const total = estado.fotos.length + estado.porBajar;
  if (!total) return;
  const listas = estado.fotos.filter((f) => f.listo).length;
  pantallaPrendida(listas < total);
  const errores = estado.fotos.filter((f) => f.error === 'formato').length;
  const fallas = estado.fotos.filter((f) => f.error && f.error !== 'formato').length;
  const caras = estado.fotos.reduce((n, f) => n + f.caras.length, 0);
  let texto = listas < total
    ? `Analizando ${listas} de ${total} fotos. ${caras} caras encontradas.${faltan(listas, total)} Dejá esta pantalla abierta.`
    : `${total} fotos analizadas, ${caras} caras encontradas.`;
  if (estado.porBajar) texto += ` Bajando de Drive: faltan ${estado.porBajar}.`;
  if (estado.fallasDrive) texto += ` ${estado.fallasDrive} de Drive no se pudieron bajar.`;
  if (errores) texto += ` ${errores} no se pudieron leer (por ejemplo HEIC fuera de Safari): convertilas a JPG.`;
  if (fallas) texto += ` ${fallas} no se pudieron analizar.`;
  if (!motorRoto) mostrarProgreso(texto, listas / total);
  $('boton-separar').disabled = listas < total || caras === 0;
  $('por-que-separar').textContent = listas < total ? `Se activa cuando termine de analizar (${listas} de ${total}).`
    : caras === 0 ? 'No encontré caras claras en estas fotos.' : '';
}

// ---------- Paso 2: persona a buscar ----------
$('elegir-referencia').addEventListener('change', async (e) => {
  const archivo = e.target.files[0];
  e.target.value = '';
  if (!archivo) return;
  avisoReferencia('Buscando la cara en la foto...');
  try {
    const r = await motor.analizar(archivo, { urgente: true, espejo: true });
    const caras = r.caras.map((c) => ({ ...c, miniatura: URL.createObjectURL(c.miniatura) }));
    if (!caras.length) return avisoReferencia('No encontré ninguna cara clara en esa foto. Probá con una más cerca y de frente.');
    avisoReferencia('');
    if (caras.length === 1) return agregarReferencia(caras[0]);
    elegirCara(caras);
  } catch (error) {
    avisoReferencia(error.message === 'formato'
      ? 'No pude abrir esa foto. Si es HEIC, mandala como JPG.' : 'No pude analizar esa foto.');
  }
});

function avisoReferencia(texto) {
  $('aviso-referencia').hidden = !texto;
  $('aviso-referencia').textContent = texto;
}

function elegirCara(caras) {
  const contenedor = $('caras-elegir');
  contenedor.replaceChildren(...caras.map((c) => {
    const boton = document.createElement('button');
    boton.className = 'cara-boton';
    boton.innerHTML = `<img src="${c.miniatura}" alt="Cara para elegir">`;
    boton.addEventListener('click', () => { $('dialogo-caras').close(); agregarReferencia(c); });
    return boton;
  }));
  $('dialogo-caras').showModal();
}

function agregarReferencia(cara) {
  const primera = !estado.referencias.length;
  if (estado.referencias.length >= MAX_REFERENCIAS) estado.referencias.shift();
  estado.referencias.push({ embedding: cara.embedding, miniatura: cara.miniatura });
  actualizar();
  // En el celular los resultados quedan abajo: llevar la vista hasta ahi la primera vez.
  if (primera && estado.fotos.length && matchMedia('(max-width: 899px)').matches) {
    requestAnimationFrame(() => $('resultados').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
}

function dibujarReferencias() {
  $('referencias').replaceChildren(...estado.referencias.map((ref, i) => {
    const item = document.createElement('div');
    item.className = 'referencia';
    item.innerHTML = `<img src="${ref.miniatura}" alt="Foto de referencia ${i + 1}">
      <button class="referencia__quitar" aria-label="Quitar esta foto">Quitar</button>`;
    item.querySelector('button').addEventListener('click', () => { estado.referencias.splice(i, 1); actualizar(); });
    return item;
  }));
  $('boton-referencia').lastChild.textContent = estado.referencias.length
    ? ' Agregar otra foto de la persona' : ' Agregar foto de la persona';
}

// ---------- Resultados de la busqueda ----------
const exigencia = $('exigencia');
exigencia.addEventListener('input', () => { $('exigencia-valor').textContent = exigencia.value; actualizar(); });

function puntaje(foto) {
  let mejor = { similitud: -1, cara: null };
  for (const cara of foto.caras) {
    for (const ref of estado.referencias) {
      const s = similitudCoseno(cara.embedding, ref.embedding);
      if (s > mejor.similitud) mejor = { similitud: s, cara };
    }
  }
  return mejor;
}

function clasificar() {
  const umbral = exigencia.value / 100;
  const seguras = [], posibles = [];
  for (const foto of estado.fotos) {
    if (!foto.listo || !foto.caras.length || estado.descartadas.has(foto.id)) continue;
    const p = puntaje(foto);
    const item = { foto, ...p };
    if (estado.confirmadas.has(foto.id) || p.similitud >= umbral) seguras.push(item);
    else if (p.similitud >= PISO_POSIBLES) posibles.push(item);
  }
  const orden = (a, b) => b.similitud - a.similitud;
  return { seguras: seguras.sort(orden), posibles: posibles.sort(orden) };
}

function tarjeta({ foto, similitud, cara }) {
  const boton = document.createElement('button');
  boton.className = 'foto';
  const pct = Math.max(0, Math.round(similitud * 100));
  const [x, y, w, h] = cara.caja;  // centrar el recorte de la miniatura en la cara encontrada
  const centro = `${((x + w / 2) / foto.ancho) * 100}% ${((y + h / 2) / foto.alto) * 100}%`;
  boton.innerHTML = `<img src="${foto.vista}" alt="${esc(foto.nombre)}" loading="lazy" style="object-position:${centro}">
    <span class="foto__numero${estado.confirmadas.has(foto.id) ? ' foto__numero--confirmada' : ''}">${pct}</span>`;
  boton.title = `${foto.nombre}: se parece ${pct}%`;
  boton.addEventListener('click', () => abrirFoto(foto, cara, pct));
  return boton;
}

let fotoAbierta = null;
function abrirFoto(foto, cara, pct) {
  fotoAbierta = { foto, cara };
  const marco = $('foto-grande-marco');
  const [x, y, w, h] = cara.caja;
  marco.innerHTML = `<img src="${foto.vista}" alt="${esc(foto.nombre)}">
    <span class="foto-grande__cara" style="left:${(x / foto.ancho) * 100}%;top:${(y / foto.alto) * 100}%;
      width:${(w / foto.ancho) * 100}%;height:${(h / foto.alto) * 100}%"></span>`;
  $('foto-grande-texto').textContent = `${foto.nombre}. Se parece ${pct} sobre 100.`;
  $('dialogo-foto').showModal();
}
$('es-la-persona').addEventListener('click', () => {
  const { foto, cara } = fotoAbierta;
  estado.confirmadas.add(foto.id);
  estado.descartadas.delete(foto.id);
  if (esBuena(cara)) agregarReferencia(cara);   // aprende de tu confirmacion
  $('dialogo-foto').close();
  actualizar();
});
$('no-es').addEventListener('click', () => {
  estado.descartadas.add(fotoAbierta.foto.id);
  estado.confirmadas.delete(fotoAbierta.foto.id);
  $('dialogo-foto').close();
  actualizar();
});

$('descargar-seguras').addEventListener('click', () => {
  const fotos = clasificar().seguras.map((s) => s.foto);
  if (faltaPermisoDrive(fotos)) return;
  descargarZip([{ carpeta: '', fotos }], 'fotos-encontradas.zip');
});

// ---------- Paso 3: separar por personas ----------
$('boton-separar').addEventListener('click', () => {
  const caras = estado.fotos.flatMap((f) => f.caras);
  const grupos = agrupar(caras, { esBuena });
  const porGrupo = new Map();
  caras.forEach((cara, i) => {
    if (grupos[i] < 0) return;
    if (!porGrupo.has(grupos[i])) porGrupo.set(grupos[i], { caras: [], fotos: new Set() });
    porGrupo.get(grupos[i]).caras.push(cara);
    porGrupo.get(grupos[i]).fotos.add(cara.foto);
  });
  estado.personas = [...porGrupo.values()]
    .sort((a, b) => b.fotos.size - a.fotos.size)
    .map((p, i) => ({ ...p, nombre: `Persona ${String(i + 1).padStart(2, '0')}` }));
  mostrarVista('personas');
  dibujarPersonas();
  if (matchMedia('(max-width: 899px)').matches) {
    requestAnimationFrame(() => $('personas').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
});
$('volver-busqueda').addEventListener('click', () => { mostrarVista('busqueda'); actualizar(); });

function dibujarPersonas() {
  $('cuenta-personas').textContent = `(${estado.personas.length})`;
  $('lista-personas').replaceChildren(...estado.personas.map((p, i) => {
    const fila = document.createElement('div');
    fila.className = 'persona';
    const [principal, ...otras] = [...p.caras].sort((a, b) => b.nitidez - a.nitidez);
    fila.innerHTML = `<img class="persona__cara" src="${principal.miniatura}" alt="">
      <div class="persona__otras">${otras.slice(0, 4).map((c) => `<img src="${c.miniatura}" alt="">`).join('')}</div>
      <input class="persona__nombre" aria-label="Nombre de la carpeta ${i + 1}">
      <span class="persona__cuenta">${p.fotos.size} ${p.fotos.size === 1 ? 'foto' : 'fotos'}</span>`;
    const nombre = fila.querySelector('input');
    nombre.value = p.nombre;
    nombre.addEventListener('input', (e) => { p.nombre = e.target.value; });
    return fila;
  }));
}

function carpetasDePersonas() {
  return estado.personas.map((p) => ({
    carpeta: p.nombre.trim() || 'Sin nombre',
    fotos: [...p.fotos].map((id) => estado.fotos[id]),
  }));
}
const fotosDePersonas = () => estado.personas.flatMap((p) => [...p.fotos].map((id) => estado.fotos[id]));
$('descargar-zip').addEventListener('click', () => {
  if (!faltaPermisoDrive(fotosDePersonas())) descargarZip(carpetasDePersonas(), 'fotos-por-persona.zip');
});
$('guardar-carpeta').hidden = !puedeGuardarEnCarpeta();
$('guardar-carpeta').addEventListener('click', () => {
  if (!faltaPermisoDrive(fotosDePersonas())) guardarEnCarpeta(carpetasDePersonas());
});

// ---------- Dibujo general ----------
let pendiente = false;
function actualizar() {
  if (pendiente) return;
  pendiente = true;
  requestAnimationFrame(() => {
    pendiente = false;
    actualizarProgreso();
    dibujarCargadas();
    dibujarReferencias();
    const hayBusqueda = estado.fotos.length && estado.referencias.length;
    if (!$('personas').hidden) return;
    mostrarVista(hayBusqueda ? 'busqueda' : 'vacio');
    if (!hayBusqueda) return;
    const { seguras, posibles } = clasificar();
    $('grilla-seguras').replaceChildren(...seguras.map(tarjeta));
    $('grilla-posibles').replaceChildren(...posibles.map(tarjeta));
    $('cuenta-seguras').textContent = `(${seguras.length})`;
    $('cuenta-posibles').textContent = `(${posibles.length})`;
    $('descargar-seguras').disabled = !seguras.length;
    $('descargar-seguras').textContent = seguras.length ? `Descargar ${seguras.length} fotos` : 'Descargar fotos';
  });
}

function mostrarVista(nombre) {
  $('vacio').hidden = nombre !== 'vacio';
  $('busqueda').hidden = nombre !== 'busqueda';
  $('personas').hidden = nombre !== 'personas';
}

// Para pruebas automaticas
window.__estado = estado;
window.__motor = motor;
