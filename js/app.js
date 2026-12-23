// Pagina: une las fuentes de fotos, el motor (en un hilo aparte) y la interfaz.

import { desdeArchivos, desdeArrastre } from './fuentes/local.js';
import { driveConfigurado, precargarDrive, permisoVencido, pedirPermiso, elegirDeDrive } from './fuentes/drive.js';
import { similitudCoseno } from './motor/reconocedor.js';
import { esBuena } from './motor/calidad.js';
import { agrupar } from './agrupador.js';
import { guardarEnCarpeta, descargarZip, puedeGuardarEnCarpeta,
  puedeCompartirFotos, faltaPreparar, prepararParaCompartir, compartirFotos, POR_TANDA } from './guardar.js';
import { obtenerRecursos, yaBajados, MEGAS } from './motor/recursos.js';

const MAX_REFERENCIAS = 5;
const UMBRAL_SEGURAS = 0.48; // desde aca es la misma persona (antes era el control "Exigencia", por defecto 48)
const PISO_POSIBLES = 0.36;   // debajo de esto (umbral de OpenCV para SFace) no es la misma persona
const CARAS_A_LA_VISTA = 12;

const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const estado = {
  fotos: [],             // { id, nombre, ruta, archivo, listo, error, vista, ancho, alto, caras }
  referencias: [],       // { embedding, miniatura, propia } (propia: la agregó la persona con una foto suya)
  elegida: null,         // persona (de estado.personas) cuya cara se tocó en el paso 2
  confirmadas: new Set(),
  descartadas: new Set(),
  personas: [],          // grupos de caras: { caras, fotos, nombre }; se arman solos al terminar de analizar
  agrupadas: -1,         // cuántas fotos había la última vez que se agrupó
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
  constructor(alAvanzar) {
    this.alAvanzar = alAvanzar;
    // 2 hilos si hay 4 nucleos o mas (tambien en el celular: el iPhone tiene 6). Cada hilo carga los modelos (~40 MB).
    const pedidos = Number(new URLSearchParams(location.search).get('hilos'));   // solo para medir
    const cantidad = pedidos >= 1 && pedidos <= 4 ? pedidos : (navigator.hardwareConcurrency || 1) >= 4 ? 2 : 1;
    this.cola = [];
    this.esperando = new Map();
    this.contador = 0;
    this.hilos = [];
    this.cantidad = cantidad;
    this.listo = this.arrancar(cantidad);
  }

  async arrancar(cantidad) {
    this.faltaRed = false;
    let recursos;
    try {
      recursos = await obtenerRecursos(this.alAvanzar);
    } catch (error) {
      this.faltaRed = true;   // no se pudo bajar: la cola queda esperando a "Reintentar"
      throw error;
    }
    this.recursos = recursos;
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
    this.recursos = null;   // ya los tiene cada hilo
    this.siguiente();
  }

  reintentar(cantidad) {
    this.listo = this.arrancar(cantidad);
    return this.listo;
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
    trabajador.postMessage({ tipo: 'iniciar', recursos: this.recursos });   // cada hilo recibe su copia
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

// El motor arranca recién cuando hace falta (o al abrir, si los 50 MB ya están guardados):
// así abrir la página con datos móviles no baja nada.
const preparacion = { bytes: 0, total: 0, activa: false };
let motor = null;
let motorRoto = false;
function conMotor() {
  if (motor) return motor;
  motor = new Motor((bytes, total) => {
    Object.assign(preparacion, { bytes, total, activa: bytes < total });
    actualizarProgreso();
  });
  window.__motor = motor;
  vigilarMotor();
  return motor;
}
function vigilarMotor() {
  $('reintentar').hidden = true;
  motor.listo.then(() => {
    preparacion.activa = false;
    // el tiempo restante se mide desde que el motor quedó listo, no desde que empezó a bajar
    Object.assign(tanda, { inicio: performance.now(), yaListas: estado.fotos.filter((f) => f.listo).length });
    actualizar();
  }, () => {
    preparacion.activa = false;
    if (motor.faltaRed) {
      mostrarProgreso('No se pudo bajar el reconocimiento. Revisá la conexión y tocá Reintentar.', 0);
      $('reintentar').hidden = false;
      return;
    }
    motorRoto = true;
    mostrarProgreso('Este navegador no puede correr el reconocimiento. Actualizá el iPhone (iOS 16.4 o más nuevo) o probá con Chrome, Edge, Firefox o Safari actualizados.', 0);
    for (const tarea of motor.cola.splice(0)) tarea.mal(new Error('sin-motor'));
  });
}
$('reintentar').addEventListener('click', () => { motor.reintentar(motor.cantidad); vigilarMotor(); actualizarProgreso(); });

yaBajados().then((estan) => {
  if (estan) return conMotor();
  $('aviso-descarga').hidden = false;
  $('aviso-descarga').textContent = `La primera vez se bajan unos ${MEGAS} MB para reconocer caras (mejor con wifi). Después anda sin conexión.`;
});
// Empieza a bajar apenas la persona va a elegir fotos (mientras elige, ya baja).
for (const id of ['elegir-fotos', 'elegir-carpeta', 'elegir-referencia', 'boton-drive']) {
  $(id).addEventListener('click', () => conMotor());
}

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
  conMotor();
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
    conMotor().analizar(f.archivo).then((r) => {
      foto.vista = URL.createObjectURL(r.vista);
      foto.ancho = r.ancho; foto.alto = r.alto;
      foto.tiempos = r.tiempos;
      foto.caras = r.caras.map((c) => ({ ...c, foto: foto.id, miniatura: URL.createObjectURL(c.miniatura) }));
    }).catch((error) => { foto.error = error.message; })
      .finally(() => { foto.listo = true; actualizar(); });
  }
  if (!$('personas').hidden) mostrarVista('busqueda');   // fotos nuevas: las carpetas se vuelven a armar al terminar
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

const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

function actualizarProgreso() {
  if (preparacion.activa) {
    $('aviso-descarga').hidden = true;
    const mb = (b) => Math.round(b / 1e6);
    const fotos = estado.fotos.length ? ` Después analiza ${plural(estado.fotos.length, 'foto', 'fotos')}.` : '';
    mostrarProgreso(`Preparando el reconocimiento (solo la primera vez): ${mb(preparacion.bytes)} de ${mb(preparacion.total)} MB.${fotos}`,
      preparacion.bytes / preparacion.total);
    pantallaPrendida(true);
    return;
  }
  const total = estado.fotos.length + estado.porBajar;
  if (!total) return;
  const listas = estado.fotos.filter((f) => f.listo).length;
  pantallaPrendida(listas < total);
  const errores = estado.fotos.filter((f) => f.error === 'formato').length;
  const fallas = estado.fotos.filter((f) => f.error && f.error !== 'formato').length;
  const caras = estado.fotos.reduce((n, f) => n + f.caras.length, 0);
  let texto = listas < total
    ? `Analizando ${listas} de ${total} fotos. ${plural(caras, 'cara encontrada', 'caras encontradas')}.${faltan(listas, total)} Dejá esta pantalla abierta.`
    : `${plural(total, 'foto analizada', 'fotos analizadas')}, ${plural(caras, 'cara encontrada', 'caras encontradas')}.`;
  if (estado.porBajar) texto += ` Bajando de Drive: faltan ${estado.porBajar}.`;
  if (estado.fallasDrive) texto += ` ${estado.fallasDrive} de Drive no se pudieron bajar.`;
  if (errores) texto += ` ${errores} no se pudieron leer (por ejemplo HEIC fuera de Safari): convertilas a JPG.`;
  if (fallas) texto += ` ${fallas} no se pudieron analizar.`;
  if (!motorRoto && !motor?.faltaRed) mostrarProgreso(texto, listas / total);
  const sinCaras = listas === total && !estado.personas.length;
  $('boton-separar').disabled = listas < total || sinCaras;
  $('por-que-separar').textContent = listas < total ? `Se activa cuando termine de analizar (${listas} de ${total}).`
    : sinCaras ? 'No encontré caras claras en estas fotos.' : '';
}

// ---------- Paso 2: tocá tu cara (o agregá una foto tuya) ----------
// Al terminar de analizar se agrupan las caras por persona (agrupador.js). El paso 2 muestra una cara
// por persona; tocar una la elige: sus caras pasan a ser las referencias y sus fotos van a "Seguras".
// Las mismas personas son las carpetas de "Separar por personas".
function agruparSiHaceFalta() {
  const listas = estado.fotos.filter((f) => f.listo).length;
  if (listas < estado.fotos.length + estado.porBajar || listas === estado.agrupadas) return;
  estado.agrupadas = listas;
  const anterior = estado.elegida;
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
  // Si se sumaron fotos, la persona elegida sigue siendo la que comparte más caras con la de antes.
  if (anterior) {
    const antes = new Set(anterior.caras);
    const puntos = (p) => p.caras.filter((c) => antes.has(c)).length;
    const mejor = estado.personas.reduce((m, p) => (puntos(p) > (m ? puntos(m) : 0) ? p : m), null);
    estado.elegida = null;
    if (mejor) elegirPersona(mejor, { conservar: true });
  }
  dibujarPersonas();
}

let verTodasLasCaras = false;
function dibujarCaras() {
  const listas = estado.fotos.filter((f) => f.listo).length;
  const terminado = estado.fotos.length && listas === estado.fotos.length + estado.porBajar;
  const personas = estado.personas;
  $('nota-caras').textContent = !estado.fotos.length || !terminado
    ? 'Cuando termine de analizar, acá aparece una cara por persona. Tocá la tuya para ver tus fotos.'
    : personas.length ? 'Tocá tu cara (o la de la persona que buscás) para ver sus fotos.'
      : 'No encontré caras claras. Probá agregando una foto de la persona.';
  const visibles = verTodasLasCaras ? personas : personas.slice(0, CARAS_A_LA_VISTA);
  $('caras').replaceChildren(...(terminado ? visibles : []).map((p) => {
    const boton = document.createElement('button');
    boton.type = 'button';
    boton.className = 'cara';
    boton.setAttribute('aria-pressed', String(p === estado.elegida));
    const principal = mejorCara(p);
    const cuenta = plural(p.fotos.size, 'foto', 'fotos');
    boton.innerHTML = `<img src="${principal.miniatura}" alt=""><span class="cara__cuenta">${cuenta}</span>`;
    boton.setAttribute('aria-label', `Persona que aparece en ${cuenta}`);
    boton.addEventListener('click', () => elegirPersona(p));
    return boton;
  }));
  const resto = personas.length - CARAS_A_LA_VISTA;
  $('caras-mas').hidden = !terminado || resto <= 0;
  $('caras-mas').textContent = verTodasLasCaras ? 'Ver menos caras' : `Ver todas las caras (${personas.length})`;
}
$('caras-mas').addEventListener('click', () => { verTodasLasCaras = !verTodasLasCaras; dibujarCaras(); });

const mejorCara = (p) => p.caras.reduce((m, c) => (esBuena(c) && (!esBuena(m) || c.nitidez > m.nitidez) ? c : m), p.caras[0]);

// conservar: al reagrupar por fotos nuevas no se pierden las confirmaciones ni las fotos propias.
function elegirPersona(persona, { conservar = false } = {}) {
  if (persona === estado.elegida) return;
  const primera = !estado.elegida && !estado.referencias.length;
  if (!conservar) {
    estado.confirmadas.clear();
    estado.descartadas.clear();
    estado.referencias = [];
  } else {
    estado.referencias = estado.referencias.filter((r) => r.propia);
  }
  estado.elegida = persona;
  const buenas = persona.caras.filter(esBuena).sort((a, b) => b.nitidez - a.nitidez);
  for (const c of (buenas.length ? buenas : persona.caras).slice(0, MAX_REFERENCIAS)) {
    estado.referencias.push({ embedding: c.embedding, miniatura: c.miniatura, propia: false });
  }
  for (const id of persona.fotos) if (!estado.descartadas.has(id)) estado.confirmadas.add(id);
  ocultarDeshacer();
  actualizar();
  if (primera) llevarAResultados();
}

function llevarAResultados() {
  // En el celular los resultados quedan abajo: llevar la vista hasta ahi la primera vez.
  if (estado.fotos.length && matchMedia('(max-width: 899px)').matches) {
    requestAnimationFrame(() => $('resultados').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }
}

$('elegir-referencia').addEventListener('change', async (e) => {
  const archivo = e.target.files[0];
  e.target.value = '';
  if (!archivo) return;
  avisoReferencia('Buscando la cara en la foto...');
  try {
    const r = await conMotor().analizar(archivo, { urgente: true, espejo: true });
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

// propia: foto que agregó la persona (se ve y se puede quitar). Las otras salen de la cara tocada o de "Es esta persona".
function agregarReferencia(cara, { propia = true } = {}) {
  const primera = !estado.referencias.length;
  if (estado.referencias.length >= MAX_REFERENCIAS + 3) {
    const i = estado.referencias.findIndex((r) => !r.propia);
    estado.referencias.splice(i >= 0 ? i : 0, 1);
  }
  estado.referencias.push({ embedding: cara.embedding, miniatura: cara.miniatura, propia });
  actualizar();
  if (primera) llevarAResultados();
}

function dibujarReferencias() {
  const propias = estado.referencias.filter((r) => r.propia);
  $('referencias').replaceChildren(...propias.map((ref, i) => {
    const item = document.createElement('div');
    item.className = 'referencia';
    item.innerHTML = `<img src="${ref.miniatura}" alt="Foto agregada ${i + 1}">
      <button class="referencia__quitar" type="button" aria-label="Quitar la foto agregada ${i + 1}">Quitar</button>`;
    item.querySelector('button').addEventListener('click', () => {
      estado.referencias.splice(estado.referencias.indexOf(ref), 1);
      actualizar();
    });
    return item;
  }));
  $('boton-referencia').lastChild.textContent = propias.length
    ? ' Agregar otra foto de la persona' : ' Agregar una foto de la persona';
}

// ---------- Resultados de la busqueda ----------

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
  const seguras = [], posibles = [];
  for (const foto of estado.fotos) {
    if (!foto.listo || !foto.caras.length || estado.descartadas.has(foto.id)) continue;
    const p = puntaje(foto);
    const item = { foto, ...p };
    if (estado.confirmadas.has(foto.id) || p.similitud >= UMBRAL_SEGURAS) seguras.push(item);
    else if (p.similitud >= PISO_POSIBLES) posibles.push(item);
  }
  const orden = (a, b) => b.similitud - a.similitud;
  for (const s of seguras) s.segura = true;
  return { seguras: seguras.sort(orden), posibles: posibles.sort(orden) };
}

// En las seguras el parecido no se ve (confundía): queda solo para lector de pantalla. En las posibles sí se ve.
function tarjeta({ foto, similitud, cara, segura }) {
  const boton = document.createElement('button');
  boton.type = 'button';
  boton.className = 'foto';
  const pct = Math.max(0, Math.round(similitud * 100));
  const [x, y, w, h] = cara.caja;  // centrar el recorte de la miniatura en la cara encontrada
  const centro = `${((x + w / 2) / foto.ancho) * 100}% ${((y + h / 2) / foto.alto) * 100}%`;
  const parecido = `se parece ${pct} sobre 100`;
  boton.innerHTML = `<img src="${foto.vista}" alt="" loading="lazy" style="object-position:${centro}">
    ${segura ? '' : `<span class="foto__numero" aria-hidden="true">${pct}</span>`}`;
  boton.setAttribute('aria-label', `${foto.nombre}, ${parecido}`);
  if (!segura) boton.title = `${foto.nombre}: ${parecido}`;
  boton.addEventListener('click', () => abrirFoto(foto, cara, pct, segura));
  return boton;
}

let fotoAbierta = null;
function abrirFoto(foto, cara, pct, segura) {
  fotoAbierta = { foto, cara };
  const marco = $('foto-grande-marco');
  const [x, y, w, h] = cara.caja;
  marco.innerHTML = `<img src="${foto.vista}" alt="${esc(foto.nombre)}">
    <span class="foto-grande__cara" style="left:${(x / foto.ancho) * 100}%;top:${(y / foto.alto) * 100}%;
      width:${(w / foto.ancho) * 100}%;height:${(h / foto.alto) * 100}%"></span>`;
  $('foto-grande-texto').innerHTML = segura ? `${esc(foto.nombre)}<span class="solo-lector">. Se parece ${pct} sobre 100.</span>`
    : `${esc(foto.nombre)}. Se parece ${pct} sobre 100.`;
  $('dialogo-foto').showModal();
}
$('es-la-persona').addEventListener('click', () => {
  const { foto, cara } = fotoAbierta;
  estado.confirmadas.add(foto.id);
  estado.descartadas.delete(foto.id);
  if (esBuena(cara)) agregarReferencia(cara, { propia: false });   // aprende de tu confirmacion
  $('dialogo-foto').close();
  actualizar();
});
$('no-es').addEventListener('click', () => {
  const id = fotoAbierta.foto.id;
  const estabaConfirmada = estado.confirmadas.has(id);
  estado.descartadas.add(id);
  estado.confirmadas.delete(id);
  $('dialogo-foto').close();
  actualizar();
  avisarDeshacer(() => {
    estado.descartadas.delete(id);
    if (estabaConfirmada) estado.confirmadas.add(id);
    actualizar();
  });
});

// "No es": la foto sale de la lista, pero durante unos segundos se puede volver atras.
let deshacer = null, relojDeshacer = 0;
function avisarDeshacer(alDeshacer) {
  deshacer = alDeshacer;
  $('deshacer').hidden = false;
  clearTimeout(relojDeshacer);
  relojDeshacer = setTimeout(ocultarDeshacer, 8000);
}
function ocultarDeshacer() {
  clearTimeout(relojDeshacer);
  deshacer = null;
  $('deshacer').hidden = true;
}
$('deshacer-boton').addEventListener('click', () => { const d = deshacer; ocultarDeshacer(); d?.(); });

$('descargar-seguras').addEventListener('click', () => {
  const fotos = clasificar().seguras.map((s) => s.foto);
  if (faltaPermisoDrive(fotos)) return;
  descargarZip([{ carpeta: '', fotos }], 'fotos-encontradas.zip');
});

// Guardar en Fotos (celular): hoja de compartir del sistema, de a POR_TANDA fotos por toque.
// Si hay fotos de Drive, el primer toque baja las originales y el siguiente abre la hoja
// (Safari solo deja abrirla justo después de un toque, sin esperas en el medio).
const compartir = { clave: '', hechas: 0, preparando: false };
const usarCompartir = puedeCompartirFotos() && matchMedia('(pointer: coarse)').matches;
const enIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const fotosAGuardar = () => {
  const fotos = clasificar().seguras.map((s) => s.foto);
  const clave = fotos.map((f) => f.id).join(',');
  if (clave !== compartir.clave) Object.assign(compartir, { clave, hechas: 0 });
  return fotos;
};
function dibujarGuardar(fotos) {
  const boton = $('guardar-fotos');
  boton.hidden = !usarCompartir || !fotos.length;
  $('descargar-seguras').classList.toggle('boton--principal', boton.hidden);   // con "Guardar en Fotos", el ZIP pasa a segundo plano
  if (boton.hidden) return;
  const verbo = enIphone ? 'Guardar en Fotos' : 'Compartir o guardar';
  const quedan = fotos.slice(compartir.hechas);
  boton.disabled = compartir.preparando;
  if (compartir.preparando) return;
  if (!quedan.length) boton.textContent = `${verbo} de nuevo`;
  else if (faltaPreparar(quedan.slice(0, POR_TANDA))) boton.textContent = `Preparar ${plural(Math.min(quedan.length, POR_TANDA), 'foto', 'fotos')} de Drive`;
  else if (fotos.length <= POR_TANDA) boton.textContent = `${verbo} (${plural(fotos.length, 'foto', 'fotos')})`;
  else boton.textContent = `${verbo}: ${compartir.hechas + 1} a ${compartir.hechas + Math.min(quedan.length, POR_TANDA)} de ${fotos.length}`;
}
$('guardar-fotos').addEventListener('click', async () => {
  const fotos = fotosAGuardar();
  if (compartir.hechas >= fotos.length) compartir.hechas = 0;
  const lote = fotos.slice(compartir.hechas, compartir.hechas + POR_TANDA);
  const aviso = (t) => { $('aviso-guardar').textContent = t; };
  if (faltaPreparar(lote)) {
    if (faltaPermisoDrive(lote)) return;
    compartir.preparando = true;
    dibujarGuardar(fotos);
    try {
      await prepararParaCompartir(lote, (n, total) => aviso(`Bajando las originales de Drive: ${n} de ${total}.`));
      aviso('Listo. Tocá de nuevo para guardarlas.');
    } catch (error) {
      aviso(mensajeDrive(error));
    }
    compartir.preparando = false;
    dibujarGuardar(fotos);
    return;
  }
  const resultado = await compartirFotos(lote);
  if (resultado === 'listo') {
    compartir.hechas += lote.length;
    aviso(compartir.hechas < fotos.length ? `Van ${compartir.hechas} de ${fotos.length}. Tocá de nuevo para las siguientes.` : '');
  } else if (resultado === 'error') {
    aviso('No se pudo abrir la opción de guardar. Probá con "Descargar".');
  }
  dibujarGuardar(fotos);
});

// ---------- Separar por personas: las mismas personas del paso 2, como carpetas ----------
$('boton-separar').addEventListener('click', () => {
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
    const principal = mejorCara(p);
    const otras = p.caras.filter((c) => c !== principal).sort((a, b) => b.nitidez - a.nitidez);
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
    agruparSiHaceFalta();
    actualizarProgreso();
    dibujarCargadas();
    dibujarCaras();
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
    $('descargar-seguras').textContent = seguras.length ? `Descargar ${plural(seguras.length, 'foto', 'fotos')}` : 'Descargar fotos';
    dibujarGuardar(fotosAGuardar());
  });
}

function mostrarVista(nombre) {
  $('vacio').hidden = nombre !== 'vacio';
  $('busqueda').hidden = nombre !== 'busqueda';
  $('personas').hidden = nombre !== 'personas';
}

// Para pruebas automaticas
window.__estado = estado;

// Sin conexión: guarda la página (no los modelos, que van en IndexedDB). Solo en https o localhost.
if ('serviceWorker' in navigator && isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
