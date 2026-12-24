# Dónde quedé

Última sesión: 23/12/2026. Publicado en `main` el 24/12 con el OK de Juan (rama `mejoras-23-12` igual a `main`).
Revisado ya publicado en compu, Android e iPhone emulados y sin conexión: todo bien.

## Qué se hizo el 23/12

- Lo del 17/12 se había perdido de la compu (carpeta vacía, `.git` roto). Se rehízo sobre GitHub:
  íconos, manifest, service worker con `isSecureContext` y `prueba.mjs`.
- Pasos 2 y 3 unificados: al terminar de analizar aparece una cara por persona; tocás la tuya y ves tus fotos.
  "Agregar una foto de la persona" queda como opción y "Separar por personas" usa las mismas personas.
- Primera vez: avisa que baja unos 50 MB y muestra "Preparando el reconocimiento: X de 50 MB".
  Los modelos quedan en IndexedDB (no en la caché, porque Swole y jarvis-app borran las cachés ajenas).
- Sin "Exigencia" (umbral fijo 0,48) y sin números visibles en las seguras (sí para lector de pantalla).
- "No es" con aviso "Deshacer" (8 s).
- "Guardar en Fotos" en iPhone / "Compartir o guardar" en Android con la hoja de compartir, de a 30.
- Service worker: solo cajas `buscador-fotos-*`, solo /buscador-fotos/, se rearma si otra app la borra.
- `prueba.mjs`: 51 de 51 bien (compu, Android y iPhone emulados, sin conexión, Swole falsa).
  Fotos de prueba: públicas de Wikimedia (no están en el repo).

## Qué falta

1. Que Juan lo pruebe en su iPhone real con un evento de 200+ fotos: tiempo, que Safari no recargue
   la página, que "Guardar en Fotos" ofrezca "Guardar N imágenes" y las ponga en Fotos.
2. Drive de punta a punta en el iPhone (elegir carpeta, analizar, guardar originales).
3. Con lo que salga de eso: arreglar en una rama nueva y, con su OK, pasar a `main`.
4. Pendiente de la revisión, sin hacer: modelo int8 (~10 MB en vez de 39) si encuentra lo mismo;
   sacar "Es esta persona" en las seguras; modo prueba de Google (cargar amigos como testers o verificar la app).
5. El arreglo del `sw.js` de Swole lo hace la sesión de Swole: no tocarlo desde acá.

## Referencias

- Revisión externa del 23/12: https://claude.ai/artifact/WcJrnENraXFBjX66tJPAUv
- Correr la prueba: `FOTOS=carpeta PW="$(npm root -g)/@playwright/cli/node_modules/playwright" node prueba.mjs`
