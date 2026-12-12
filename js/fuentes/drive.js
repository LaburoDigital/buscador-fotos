// Fuente de fotos: Google Drive.
//
// La persona elige con el selector de Google una carpeta (con sus subcarpetas) o fotos sueltas,
// de su Drive o compartidas con ella. Para buscar se baja una version reducida (~2000 px);
// la original se baja recien al guardar, solo de las fotos que se guardan (`original()`).
// Las fotos van de Drive a este navegador: no pasan por ningun servidor nuestro.
// El permiso es drive.file: la pagina solo ve lo que la persona elige en el selector.
// Las librerias de Google se cargan solo cuando alguien va a usar este boton.

import { ID_CLIENTE, NUMERO_PROYECTO, CLAVE_API } from './drive-config.js';

const ALCANCE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3/files';
const CARPETA = 'application/vnd.google-apps.folder';
const IMAGENES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif', 'image/bmp'];
const LADO_REDUCIDO = 2000;
const A_LA_VEZ = 4;

let scripts = null;
let token = null, vence = 0;
let usarMiniaturas = true;   // si Drive no deja bajar la version reducida, se baja la original

export const driveConfigurado = () => Boolean(ID_CLIENTE && NUMERO_PROYECTO && CLAVE_API);

export function precargarDrive() {
  scripts ??= Promise.all([
    cargarScript('https://accounts.google.com/gsi/client'),
    cargarScript('https://apis.google.com/js/api.js')
      .then(() => new Promise((ok, mal) => window.gapi.load('picker', { callback: ok, onerror: mal }))),
  ]).catch((error) => { scripts = null; throw error; });
  return scripts;
}

function cargarScript(src) {
  return new Promise((ok, mal) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = ok;
    s.onerror = () => mal(new Error('sin-google'));
    document.head.append(s);
  });
}

// ---------- Permiso ----------
export const permisoVencido = () => !token || Date.now() > vence - 60_000;

// Llamar directo desde un clic: Google abre una ventana y el navegador solo la deja abrir ahi.
export function pedirPermiso() {
  return new Promise((ok, mal) => {
    const cliente = window.google.accounts.oauth2.initTokenClient({
      client_id: ID_CLIENTE,
      scope: ALCANCE,
      callback: (r) => {
        if (r.error) return mal(new Error('sin-permiso'));
        token = r.access_token;
        vence = Date.now() + Number(r.expires_in) * 1000;
        ok();
      },
      error_callback: (e) => mal(new Error(e.type === 'popup_failed_to_open' ? 'ventana-bloqueada' : 'sin-permiso')),
    });
    cliente.requestAccessToken(token ? { prompt: '' } : {});
  });
}

async function pedirADrive(url) {
  if (permisoVencido()) throw new Error('permiso-vencido');
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 401) throw new Error('permiso-vencido');
  if (!r.ok) throw new Error(`drive-${r.status}`);
  return r;
}

// ---------- Selector de Google ----------
function abrirSelector(carpetaInicial) {
  const P = window.google.picker;
  const tipos = [CARPETA, ...IMAGENES].join(',');
  const vista = () => new P.DocsView(P.ViewId.DOCS).setMimeTypes(tipos).setSelectFolderEnabled(true);
  const constructor = new P.PickerBuilder()
    .setOAuthToken(token)
    .setDeveloperKey(CLAVE_API)
    .setAppId(NUMERO_PROYECTO)
    .setLocale('es-419')
    .enableFeature(P.Feature.MULTISELECT_ENABLED);
  if (carpetaInicial) {
    constructor.setTitle('Marcá las fotos (Ctrl+A marca todas)')
      .addView(new P.DocsView(P.ViewId.DOCS).setMimeTypes(IMAGENES.join(',')).setParent(carpetaInicial));
  } else {
    constructor.setTitle('Elegí la carpeta del evento o las fotos')
      .addView(vista().setIncludeFolders(true))
      .addView(vista().setOwnedByMe(false));
  }
  return new Promise((ok) => {
    constructor.setCallback((datos) => {
      if (datos.action === P.Action.PICKED) ok(datos.docs);
      else if (datos.action === P.Action.CANCEL) ok([]);
    }).build().setVisible(true);
  });
}

// ---------- Listar ----------
async function listarCarpeta(id, ruta, fotos) {
  let pagina = '';
  do {
    const q = `'${id}' in parents and trashed = false`;
    const url = `${API}?q=${encodeURIComponent(q)}&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true`
      + `&fields=${encodeURIComponent('nextPageToken,files(id,name,mimeType,thumbnailLink)')}`
      + (pagina ? `&pageToken=${pagina}` : '');
    const datos = await (await pedirADrive(url)).json();
    for (const f of datos.files) {
      if (f.mimeType === CARPETA) await listarCarpeta(f.id, `${ruta}${f.name}/`, fotos);
      else if (f.mimeType.startsWith('image/')) fotos.push({ id: f.id, nombre: f.name, ruta: ruta + f.name, miniatura: f.thumbnailLink });
    }
    pagina = datos.nextPageToken;
  } while (pagina);
}

async function datosDeFoto(id) {
  const url = `${API}/${id}?supportsAllDrives=true&fields=${encodeURIComponent('id,name,thumbnailLink')}`;
  const f = await (await pedirADrive(url)).json();
  return { id: f.id, nombre: f.name, ruta: f.name, miniatura: f.thumbnailLink };
}

// ---------- Bajar ----------
async function bajarReducida(foto) {
  if (usarMiniaturas && foto.miniatura) {
    try {
      const r = await fetch(foto.miniatura.replace(/=s\d+[^/]*$/, `=s${LADO_REDUCIDO}`));
      const blob = r.ok && await r.blob();
      if (blob?.type.startsWith('image/')) return blob;
    } catch { /* se baja la original */ }
    usarMiniaturas = false;
  }
  return bajarOriginal(foto.id);
}

async function bajarOriginal(id) {
  return (await pedirADrive(`${API}/${id}?alt=media&supportsAllDrives=true`)).blob();
}

// ---------- Todo junto ----------
// avisar(texto): mensajes mientras busca. alEmpezar(n): cuantas va a bajar.
// alLlegar(foto) por cada foto bajada, con { nombre, ruta, archivo, original }. alFallar() si una no baja.
export async function elegirDeDrive({ avisar, alEmpezar, alLlegar, alFallar }) {
  if (permisoVencido()) throw new Error('permiso-vencido');
  const elegidos = await abrirSelector();
  if (!elegidos.length) return;

  avisar('Buscando las fotos en Drive...');
  const carpetas = elegidos.filter((d) => d.mimeType === CARPETA);
  const fotos = [];
  for (const c of carpetas) await listarCarpeta(c.id, `${c.name}/`, fotos);
  for (const d of elegidos.filter((d) => d.mimeType !== CARPETA)) fotos.push(await datosDeFoto(d.id));

  // Si Drive no deja ver adentro de la carpeta elegida, se abre ahi para marcar las fotos.
  if (!fotos.length && carpetas.length) {
    avisar('Drive no dejó ver lo que hay en la carpeta. Marcá las fotos adentro de ella.');
    const sueltas = await abrirSelector(carpetas[0].id);
    for (const d of sueltas) fotos.push({ ...(await datosDeFoto(d.id)), ruta: `${carpetas[0].name}/${d.name}` });
  }
  if (!fotos.length) return avisar('No encontré fotos en lo que elegiste.');

  alEmpezar(fotos.length);
  const cola = [...fotos];
  const hilo = async () => {
    for (let foto; (foto = cola.shift());) {
      try {
        const archivo = await bajarReducida(foto);
        alLlegar({ nombre: foto.nombre, ruta: foto.ruta, archivo, original: () => bajarOriginal(foto.id) });
      } catch {
        alFallar();
      }
    }
  };
  await Promise.all(Array.from({ length: A_LA_VEZ }, hilo));
}
