# Cómo sumar otra fuente de fotos (por ejemplo Google Drive)

La página separa "de dónde salen las fotos" del resto. Todo lo que analiza, busca y
separa recibe una lista así:

    [{ nombre: 'IMG_0012.jpg', ruta: 'Fiesta de fin de año/IMG_0012.jpg', archivo: Blob }]

Hoy esa lista la arma `js/fuentes/local.js` (carpeta, varias fotos o arrastrar).
Para sumar otra fuente se escribe otro archivo en `js/fuentes/` que devuelva lo mismo,
y en `js/app.js` se agrega un botón que lo llame y pase el resultado a `cargarFotos(lista)`.
El motor, la búsqueda, la separación por personas y el guardado no se tocan.

## Google Drive (hecho: `js/fuentes/drive.js`)

- Datos del proyecto de Google Cloud en `js/fuentes/drive-config.js`: ID de cliente, número de
  proyecto y clave de API. No son secretos: la clave está restringida a
  `https://laburodigital.github.io` y `http://localhost:8000`, y solo a Picker API.
  Si la clave está vacía, el botón no aparece.
- Las librerías de Google (`accounts.google.com/gsi/client` y `apis.google.com/js/api.js`) se cargan
  recién cuando el puntero o el foco llegan al botón. Quien no usa Drive no le pide nada a Google.
- Permiso `drive.file`: la página solo ve lo que la persona elige en el selector. El token queda
  en memoria (dura 1 hora) y nunca se guarda.
- El selector permite elegir una carpeta (propia o compartida) o fotos sueltas. Las carpetas se
  recorren con sus subcarpetas. Si Drive no deja ver el contenido de la carpeta elegida, el selector
  se abre adentro de ella para marcar las fotos.
- Para buscar se baja la versión reducida (`thumbnailLink` con `=s2000`); si Drive no la entrega,
  se baja la original. Se bajan 4 a la vez y cada una pasa al motor apenas llega.
- Cada foto de Drive trae `original()`. `guardar.js` la usa para guardar la foto original, que se
  baja solo para las fotos que se guardan. Si el permiso venció, el botón de guardar lo pide de
  nuevo y hay que tocarlo otra vez (el navegador solo deja abrir la ventana de Google desde un clic).
- La app de Google está en modo prueba: solo entran los mails cargados como testers (hasta 100)
  en la pantalla de permisos de Google Cloud.

Las fotos pasan de Drive al navegador directo; siguen sin pasar por ningún servidor nuestro.

## Otras ideas que entran por el mismo lado

- Un link compartido de Google Photos o de una carpeta pública: no hay API pública para
  bajar un álbum compartido de Photos, así que no es viable sin servidor.
- Un .zip con las fotos: leerlo con fflate (ya está en `vendor/`) y devolver la lista.
