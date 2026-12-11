# Cómo sumar otra fuente de fotos (por ejemplo Google Drive)

La página separa "de dónde salen las fotos" del resto. Todo lo que analiza, busca y
separa recibe una lista así:

    [{ nombre: 'IMG_0012.jpg', ruta: 'Fiesta de fin de año/IMG_0012.jpg', archivo: Blob }]

Hoy esa lista la arma `js/fuentes/local.js` (carpeta, varias fotos o arrastrar).
Para sumar otra fuente se escribe otro archivo en `js/fuentes/` que devuelva lo mismo,
y en `js/app.js` se agrega un botón que lo llame y pase el resultado a `cargarFotos(lista)`.
El motor, la búsqueda, la separación por personas y el guardado no se tocan.

## Google Drive

1. En Google Cloud Console: crear un proyecto, activar Google Drive API y Google Picker API,
   crear un "ID de cliente OAuth" tipo aplicación web con el origen de la página
   (`https://laburodigital.github.io`) y una clave de API restringida a ese origen.
2. Cargar en la página las librerías de Google:
   `https://accounts.google.com/gsi/client` y `https://apis.google.com/js/api.js`.
3. Pedir permiso con el alcance mínimo `https://www.googleapis.com/auth/drive.file`
   (solo ve lo que la persona elige en el selector, no todo su Drive).
4. Abrir Google Picker en modo carpeta (`DocsView().setSelectFolderEnabled(true)`) y,
   con la carpeta elegida, listar las fotos:
   `GET https://www.googleapis.com/drive/v3/files?q='<id>' in parents and mimeType contains 'image/'`
5. Bajar cada una con `GET .../files/<id>?alt=media` (header `Authorization: Bearer <token>`)
   y devolver `{ nombre, ruta, archivo: await respuesta.blob() }`.

Las fotos pasan de Drive al navegador directo; siguen sin pasar por ningún servidor nuestro.
Mientras la app de Google esté en modo "prueba" solo pueden usarla hasta 100 cuentas
cargadas a mano como testers; para abrirla a cualquiera, Google pide verificar la app.

Conviene bajar las fotos de a pocas (4 a la vez) y pasarlas al motor a medida que llegan,
igual que hace la fuente local, para no llenar la memoria con carpetas grandes.

## Otras ideas que entran por el mismo lado

- Un link compartido de Google Photos o de una carpeta pública: no hay API pública para
  bajar un álbum compartido de Photos, así que no es viable sin servidor.
- Un .zip con las fotos: leerlo con fflate (ya está en `vendor/`) y devolver la lista.
