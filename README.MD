# ArchivoLocal
Convierte audio, video, PDF e imágenes gratis, sin registro y sin anuncios, en español e inglés.
Hoy todas las herramientas funcionan en el navegador.

## Herramientas
- **Audio:** MP3, WAV, OGG, AAC, M4A y FLAC, en lotes, con recorte, fundidos, y cambio de velocidad y tono. Mide los BPM, une varios audios en uno y saca el audio de un video.
- **Video:** convierte, comprime, recorta y gira MP4, MOV, M4V, MKV, WebM y TS, y puede quitarles el sonido o ponerles otro audio.
- **PDF:** PDF a imágenes, imágenes a PDF, unir, dividir, organizar (miniaturas, orden y giro), comprimir, firmar, agregar texto, rellenar formularios, censurar, numerar páginas, y proteger o desbloquear con contraseña.
- **Imagen:** comprime, cambia el tamaño y convierte JPG, PNG, WEBP, HEIC y AVIF a JPG, PNG o WEBP, en lotes y con el resultado a la vista.

## Stack
- Astro (sitio estático, sin frameworks de UI)
- Web Audio API y lamejs para audio
- Mediabunny (WebCodecs) para video y para leer audio por partes
- signalsmith-stretch (WebAssembly) para velocidad y tono
- libheif-js (WebAssembly) para abrir HEIC donde el navegador no sabe
- pdf.js y pdf-lib para PDF
- El lienzo del navegador (OffscreenCanvas) para imágenes
- fflate para los ZIP

## Diseño
[`design.md`](design.md) fija colores, letra, formas y componentes. Los cambios de las páginas usan esas piezas.

## Desarrollo
Requiere Node 26.

    npm install
    npm run dev
    npm test
    npm run build

## Componentes copiados a mano
`public/js/lame.min.js` es `lame.min.js` de [lamejs 1.2.1](https://www.npmjs.com/package/lamejs/v/1.2.1), sin modificar. `tests/licenses.test.js` comprueba su hash. libheif va igual: `open-image.js` toma sus dos archivos con `?url`, sin empaquetarlos. Las licencias de todos los componentes están en `/licenses.html`.

## Uso del sitio
`npm run uso` muestra los pasos que dio la gente en los últimos 7 días (`npm run uso -- 30` para 30). Necesita `KV_REST_API_URL` y `KV_REST_API_READ_ONLY_TOKEN` en `.env.local`. Los pasos que se cuentan están en `src/data/steps.js`; si cambian, actualiza la página de Privacidad.

Google Analytics solo se carga si la persona acepta el aviso de cookies (`src/scripts/consent.js`, con el ID de medición).

## Deploy
Vercel. `vercel.json` define el framework y los headers de seguridad, incluida la CSP.
