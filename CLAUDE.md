# Encontrá tus fotos (BuscadorFotos)

Página estática para Juan y sus amigos. Eligen todas las fotos de un evento (partido, fiesta, viaje)
y una o más fotos claras de una persona: la página muestra en qué fotos aparece. También separa
todas las fotos en una carpeta por persona, aunque aparezca una sola vez (solo caras nítidas).
Todo corre en el navegador: las fotos nunca salen del dispositivo y no hay servidor propio.

## Límites que no se negocian

- Busca solo dentro de las fotos que la persona elige. Nunca agregar búsqueda de caras en internet,
  identificación de desconocidos ni nada que ponga nombre a una cara a partir de fuentes externas.
- No subir fotos ni caras (ni embeddings) a ningún servidor.
- Nunca escribir contraseñas ni tokens: el login de GitHub o Google lo hace Juan.

## Cómo está armado

- `index.html` + `css/estilos.css` + `js/app.js`: interfaz y estado (referencias, confirmadas, descartadas, personas).
- `js/motor/trabajador.js` (Web Worker): abre la foto, detecta caras con YuNet, alinea a 112x112,
  saca el embedding con SFace (promedio con la cara espejada) y mide calidad.
  `detector.js`, `alineacion.js`, `reconocedor.js`, `calidad.js` son cada etapa.
  Plan B (`HiloLocal` en `app.js`): si el hilo no arranca (Safari sin OffscreenCanvas en hilos, iOS < 16.4,
  o el WebKit de Playwright en Windows), el mismo `trabajador.js` corre en la página con un OffscreenCanvas
  hecho sobre `<canvas>`. `__motor.planB` dice si se está usando.
- Velocidad (medido 19/12/2026, 14 fotos de 12 y 24 MP, Edge emulando celular: 24 s -> 12,5 s):
  2 hilos si hay 4 nucleos o mas, tambien en el celular (`?hilos=N` para medir); las fotos del evento sin la pasada
  espejada de SFace (cambia el parecido < 0,03), la foto de referencia con espejo; las caras se recortan de la foto
  abierta (achicar antes no ahorra: abrirla igual la decodifica entera). Cada resultado trae `tiempos` por etapa.
  Mientras analiza la pantalla no se apaga (Wake Lock: con el iPhone bloqueado Safari frena) y el progreso dice cuanto falta.
- En el paso 1 se ven las fotos cargadas (12 y "Ver las N fotos") con cuántas caras tiene cada una.
- Paso 2 unificado (23/12): al terminar de analizar se agrupan las caras solas y se muestra una cara por persona;
  tocar la tuya pone sus caras como referencia y sus fotos en "Seguras". La foto propia ("Agregar una foto de la persona")
  queda como opción. "Separar por personas" muestra esas mismas personas como carpetas.
- Modelos (~50 MB): `js/motor/recursos.js` los baja una vez con progreso ("Preparando el reconocimiento") y los guarda
  en IndexedDB (`buscador-fotos`); los hilos los reciben ya bajados. Se empieza a bajar al tocar Elegir fotos / Drive,
  no al abrir la página (antes avisa los MB). No van en la caché del service worker: Swole y jarvis-app borran
  todas las cachés ajenas del dominio al actualizarse.
- `sw.js`: guarda solo la página (no modelos) en cajas `buscador-fotos-vN`, borra solo las suyas, atiende solo
  /buscador-fotos/ y se rearma sola si otra app le borra la caja. Solo se registra con `isSecureContext`.
  Con cada cambio en los archivos, subir `V` en `sw.js`.
- "No es" saca la foto con aviso "Deshacer" (8 s). En las seguras no se ve el número de parecido (sí para lector
  de pantalla); el control "Exigencia" se sacó: umbral fijo 0,48.
- Guardar en el celular: "Guardar en Fotos" (iPhone) / "Compartir o guardar" (Android) con la hoja de compartir,
  de a 30 fotos por toque. Con fotos de Drive, un toque baja las originales y el siguiente abre la hoja.
- `prueba.mjs`: prueba de punta a punta (compu, Android y iPhone emulados, sin conexión, convivencia con una Swole falsa).
  `FOTOS=carpeta PW=<playwright> node prueba.mjs`.
- `js/agrupador.js`: DBSCAN sobre caras buenas (similitud >= 0.5, nunca dos caras de la misma foto juntas),
  después suma las dudosas a un grupo si se parecen >= 0.55, y las sueltas quedan como persona propia.
- `js/fuentes/`: de dónde salen las fotos. Toda fuente devuelve `[{ nombre, ruta, archivo: Blob }]`
  y la página la pasa a `cargarFotos(lista)` en `app.js`. Hay dos fuentes: `local.js` y `drive.js`.
  `drive.js` usa Google Picker con permiso `drive.file`, carga Google solo al acercarse al botón,
  busca sobre la versión reducida (~2000 px) y agrega `original()` para guardar la foto original.
  Los datos de Google Cloud están en `drive-config.js` (ver `docs/extender.md`).
- `js/guardar.js`: guarda en carpeta (File System Access) o ZIP con fflate. Si la foto tiene `original()` (Drive), guarda eso.
- `vendor/`: onnxruntime-web 1.20.1 (wasm) y fflate. `modelos/`: YuNet 2026may (MIT) y SFace 2021dec (Apache 2.0),
  a SFace se le sacaron las initializers de las entradas (mismo resultado, sin advertencias).
- Umbrales de calidad: nitidez (varianza del Laplaciano) >= 60, desvío de perfil <= 0.45, distancia entre ojos >= 24 px.
  "Seguras" desde 0.48 (o del grupo de la cara tocada, o confirmadas); "posibles" desde 0.36.

Necesita servirse por HTTP (módulos y worker): abrir con doble clic no funciona.
Local: `python -m http.server 8000` en esta carpeta y entrar a http://localhost:8000.

## Dónde está el código

- Repo: GitHub `LaburoDigital/buscador-fotos`. Publicado con Pages en https://laburodigital.github.io/buscador-fotos
  (sale de `main`). La clave de Drive está en `js/fuentes/drive-config.js`: no borrarla ni cambiarla.
- Al arrancar una sesión: leer `DONDE-QUEDE.md` y trabajar en una rama, nunca directo en `main`.
- El dominio laburodigital.github.io es compartido con otras apps (Swole, pedido listo, jarvis-app):
  el service worker del buscador nunca puede borrar cachés que no empiecen con `buscador-fotos-`,
  ni atender pedidos fuera de /buscador-fotos/. No tocar los repos de las otras apps.

## Cómo trabajar con Juan

- Juan usa todo desde el iPhone. Pensar primero en el celular.
- Probar sola antes de pedirle algo: vista iPhone (WebKit) y Android (Chrome) con `prueba.mjs` y capturas.
  La compu de Juan solo si es 100 % necesario.
- No publicar a `main` (ni hacer público nada: repo, Pages, OAuth) sin su OK explícito.
- Revisar la app desde todos los puntos: iPhone, Android, escritorio, sin conexión, Drive, accesibilidad,
  y que no rompa las otras apps del dominio.
- Al cambiar algo, proponer también qué sacar o unificar, no solo agregar. No dejar código muerto.
- Pocas preguntas: decidir lo razonable, decir qué se decidió y seguir. Preguntar solo lo que es de él.
- Hablarle en rioplatense, corto y directo, sin relleno. Marcar certeza: [Cierto], [Probable], [Adivinando].
- Diseño: sobrio, sin emojis, nada llamativo.
- Al terminar: recordarle que lo pruebe en su iPhone y que anote las fallas; actualizar `DONDE-QUEDE.md`.
