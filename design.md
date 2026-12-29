# Diseño de ArchivoLocal

**Este diseño está fijo.** Colores, letra, formas, componentes y tono no cambian. Lo que sí puede cambiar es el layout: qué va en cada celda, en qué orden y con qué tamaño.

Una página nueva se arma con las piezas de este documento. Si parece que falta una, primero hay que probar con las que hay.

Los valores viven en [`src/styles/global.css`](src/styles/global.css). Si este documento y ese archivo no coinciden, manda el archivo, y se corrige este documento.

## La idea

Una mesa de trabajo sobre papel cuadriculado. Las líneas de la cuadrícula se ven, las secciones se apoyan en ellas y el archivo de la persona es lo único que destaca.

1. **La herramienta primero.** El botón para elegir archivos se ve sin desplazarse, en cualquier pantalla.
2. **Las líneas ordenan.** Se separa con una línea de 1 px. No hay sombras, degradados ni tarjetas flotando.
3. **El rojo señala una cosa.** Lo que está activo o la acción principal.
4. **Decirlo con palabras.** Un botón lleva texto. Los íconos se quedan en el menú y donde el texto no cabe.

## Logo

Una hoja con la esquina cortada, un disco y un botón de reproducir: PDF, audio y video. Es el definitivo. Los archivos y la guía están en [`marca/`](marca/guia.pdf).

| Versión | Dónde | Cuándo |
|---|---|---|
| Normal | `marca/svg/`, imágenes para compartir e íconos de la app | Desde 32 px |
| Pequeña, sin fondo | `Header.astro`, a 24 px | De 16 a 31 px |
| Pequeña, con placa | `public/assets/favicon.svg` y `.ico` | La pestaña del navegador |

- **Color:** hoja y disco en `#111112` sobre claro o `#f5f5f4` sobre oscuro, y el botón de reproducir en `#e02b3a`.
- **En el menú va de un solo color** (`--text`), porque en la interfaz el rojo señala lo activo.
- **Alrededor queda libre** al menos la mitad del disco. En la pestaña del navegador basta con la placa.
- **Si cambia un ícono**, sube el `?v=` en `Base.astro` y en los dos manifiestos: el servidor los guarda un año.
- No se inclina, no se estira, no cambia el orden de las piezas y no lleva sombras ni degradados.

## Color

Siempre con su variable, nunca con el valor escrito. Así funcionan los dos temas.

| Variable | Oscuro | Claro | Para qué |
|---|---|---|---|
| `--bg` | `#0c0c0d` | `#e9e9e7` | Fondo de la página |
| `--surface` | `#18181a` | `#f7f7f6` | Celdas, franjas, paneles y menú |
| `--surface-raised` | `#232326` | `#e3e3e0` | Filas, selectores y celdas al pasar el cursor |
| `--line` | `#2b2b2e` | `#cdcdca` | La cuadrícula |
| `--line-strong` | `#56565b` | `#9b9b9f` | Borde de los botones |
| `--field-line` | `#6e6e73` | `#7b7b80` | Borde de los campos (3:1 o más) |
| `--text` | `#f5f5f4` | `#111112` | Texto |
| `--muted` | `#a1a1a1` | `#55555a` | Texto secundario |
| `--red` | `#e02b3a` | `#e02b3a` | Acción principal y lo activo |
| `--red-hover` | `#c9202e` | `#c9202e` | La acción principal al pasar el cursor |
| `--red-text` | `#ff7078` | `#b5182a` | Texto e íconos rojos |
| `--red-tint` | rojo al 20 % | rojo al 10 % | Fondo de lo elegido y del progreso |
| `--warning` | `#f2b84b` | `#7d4f00` | Errores y avisos |
| `--coffee` | `#f8e0cf` | `#f8e0cf` | Solo los botones de donar |
| `--desk` | `#0c0c0d` | `#dcdcd9` | Detrás de la hoja de un PDF |
| `--focus` | `#fff` | `#111112` | Contorno del foco |

- **Una sola acción roja por pantalla.** Las demás son botones con borde.
- **Los errores van en ámbar.** Rojo significa «activo».
- **La pieza para soltar archivos es blanca en los dos temas**, con `--ink` (`#111112`) y `--ink-muted` (`#5c5c60`) encima. La hoja de un PDF y el recuadro para firmar también son blancos.
- Texto normal con contraste de 4,5:1 o más; texto grande y bordes de campos, 3:1.

### Tema claro y oscuro

Al entrar se usa el del sistema. El menú tiene **Claro** y **Oscuro**; si la persona elige el que ya usa su sistema, se borra la elección y vuelve a seguirlo. Lo aplica `public/js/theme.js` antes de pintar, para que no parpadee. Quien dibuje en un lienzo (como la onda) debe volver a dibujar con el evento `themechange`.

## Letra

**Instrument Sans**, servida desde el propio sitio. No se agrega otra.

| Uso | Tamaño | Peso | Espaciado |
|---|---|---|---|
| Título de la página (`.title`) | de 36 a 58 px (34 a 56 en la portada) | 600 | −0,035em |
| Nombre de una categoría | de 36 a 52 px | 600 | −0,04em |
| Pieza para soltar | 26 px (22 en celular) | 600 | −0,02em |
| Título de sección (`.section-title`) | 20 px | 600 | −0,015em |
| Texto | 16 px | 400 | normal |
| Botones, enlaces y celdas | 15 px | 500 | normal |
| Etiquetas y texto secundario | 14 px | 400 o 500 | normal |

Al abrir un archivo, el título de la página baja a 18 px y color `--muted`: el protagonista pasa a ser el archivo. Los números que cambian usan `tabular-nums`. Nada en mayúsculas sostenidas.

## Forma

- **Recto lo que va en la cuadrícula:** celdas, franjas, paneles, la pieza para soltar.
- **Redondeado (10 px) lo que se pulsa:** botones, campos, opciones, filas de archivos. Los botones de solo texto usan 8 px, y los íconos de acción del menú son redondos.
- **Dos piezas juntas comparten la línea** (`margin-top: -1px`), sin dibujarla dos veces.
- Espacio entre secciones: 40 px, y 28 en celular. Relleno de una celda: 24 px a los lados, y 16 o 20 en celular.

## Piezas

| Pieza | Dónde está | Cuándo |
|---|---|---|
| Menú lateral | `Header.astro` | En todas las páginas |
| Pieza para soltar | `Dropzone.astro` | Una por herramienta, y en la portada |
| Franja | `.strip`, `.strip-name`, `.strip-body` | Título a la izquierda (un cuarto) y contenido a la derecha |
| Celdas | `.cells` | Dos a cuatro ideas del mismo peso, en fila |
| Preguntas | `Faq.astro` | Franja con filas que se abren con «+» |
| Categoría | `HomePage.astro` | Nombre grande, enlace al editor, dibujo y columnas de herramientas |
| Botón principal | `.btn .btn-primary` | La acción de la pantalla. Uno solo |
| Botón | `.btn` | Lo demás |
| Botón de texto | `.text-btn` | Acciones de una fila: Ver, Quitar, Descargar |
| Botón que espera | `.btn-primary` | Dice qué falta, «Pon una firma o un texto», y al pulsarlo lleva ahí |
| Botón crema | `.btn-coffee` | Solo donar |
| Selector | `.seg` | De dos a cuatro opciones excluyentes. `.seg-quiet` si no es la decisión principal |
| Etiqueta «Nuevo» | `.tag` | Herramientas recién agregadas (`newTools` en `catalog.js`). Se quita cuando dejan de ser novedad |
| Código QR | `PdfOptions.astro` | Pasar algo al teléfono. Negro sobre blanco en los dos temas, para que la cámara lo lea |
| Aviso | `Toast.astro` | Algo pasó y no hace falta decidir |
| Aviso de cookies | `Consent.astro` | Una franja abajo, hasta tener respuesta. Los dos botones pesan lo mismo |
| Barras animadas | `.eq` | Lo único que indica «trabajando» |

Los íconos salen todos de `Icon.astro`: trazo de 1,7 sobre 24 × 24, sin relleno. Sin emojis.

### Menú lateral

- Desde 1024 px mide 256 px. Al abrir un archivo se contrae solo a 76 px para dar espacio al editor; el botón redondo del borde lo contrae o lo abre, y esa elección se recuerda.
- Contraído quedan solo los íconos. En PDF, Audio, Video e Imagen, el nombre y las herramientas salen al lado al pasar el cursor o al llegar con el teclado, y Escape los oculta. Los demás muestran su nombre como ayuda del navegador.
- Los grupos se abren de a uno. El de la página actual empieza abierto.
- En pantallas más angostas es un panel a pantalla completa con el botón **Menú**.
- Cada grupo muestra las herramientas más usadas y **Ver todo**. La lista completa vive en la portada. Las dos salen de `src/data/catalog.js`.

### Editor

Con un archivo abierto, todo es una sola pieza con líneas compartidas:

```
┌───────────────────────────────────────────┐
│ Agregar más   archivo.pdf          Quitar │  barra del archivo
├────────┬───────────────────────┬──────────┤
│ Páginas│                       │ Opciones │  340 px a la derecha
│        │   el archivo          │          │
│        │                       ├──────────┤
│        │                       │ Guardar  │  la acción, siempre a la vista
└────────┴───────────────────────┴──────────┘
```

- Las opciones se desplazan y la acción principal se queda quieta.
- Cada tipo de archivo tiene su lienzo: la hoja en PDF, la onda en audio, la imagen y la línea de tiempo en video, la foto con su resultado en imagen.
- Lo que se pone sobre una hoja (firma, texto) se mueve arrastrando y también con las flechas. Lo seleccionado lleva contorno rojo.
- Debajo de 1200 px se apila: archivo, opciones y acción. Al firmar, la página va antes que las opciones y la acción se queda abajo.

## Movimiento

Corto y con motivo: 0,15 s para los colores, de 0,2 a 0,35 s para lo que se mueve (0,5 s la entrada de una página), siempre con `--ease`. Todo desplazamiento sale de `--rise`, `--lift`, `--press`, `--pop`, `--zoom` y `--blur`, que se apagan juntos con «reducir movimiento». El video de la portada tampoco arranca solo en ese caso, y siempre se puede pausar.

Cuatro efectos, cada uno en un solo papel:

| Efecto | Dónde | Para qué |
|---|---|---|
| Fundido | Al cambiar de página del sitio y al pasar las páginas de un PDF | Que lo anterior no desaparezca de golpe |
| Elemento compartido | La pieza blanca para soltar archivos, entre la portada y cada herramienta | Se ve que es la misma pieza; fuera de la vista solo se funde |
| Aumento | Íconos del menú: crece el señalado y, menos, sus vecinos | Saber qué se va a abrir, sobre todo con el menú contraído |
| Desenfoque | Entrada del título y del video de la portada | Llevar la mirada al título; nunca en texto que ya se está leyendo |

El desenfoque es solo de paso: nada queda borroso ni translúcido. Con «reducir movimiento» quedan los fundidos.

## Tamaños de pantalla

| Desde | Qué cambia |
|---|---|
| 0 | Una columna, márgenes de 16 px, la acción principal pegada abajo |
| 560 px | La acción principal deja de estar pegada; en PDF se queda arriba hasta los 1200 px |
| 720 px | Cuadrícula de cuatro columnas, tira de miniaturas en PDF |
| 1024 px | Menú lateral fijo |
| 1180 px | Las categorías de la portada pasan de dos a cuatro columnas |
| 1200 px | Editor con las opciones al lado |

El contenido mide hasta 1144 px, más 32 de margen a cada lado. Nada se desborda a lo ancho a 375 px.

## Texto

- Frases cortas, de tú, con el verbo primero: «Dibuja tu firma», «Quitar contraseña».
- El botón dice lo que hace: «Guardar PDF», no «Procesar».
- Un error dice qué pasó y qué hacer.
- No prometer lo que no hace: «Agregar texto», no «Editar PDF»; la firma es una imagen, no una firma con certificado.
- Los archivos se procesan en el dispositivo: se dice una vez, donde se sueltan.
- Todo existe en español y en inglés, con el mismo tono.

## Accesibilidad

- Todo se puede hacer con el teclado, y el foco siempre se ve (`--focus`).
- Lo que se toca mide al menos 44 px en pantallas táctiles.
- El color nunca es la única señal: lo elegido lleva además borde, peso o marca.
- Los cambios que no se ven se anuncian con `role="status"`.

## Reglas técnicas que tocan el diseño

La política de seguridad de `vercel.json` no admite atributos `style=` en el HTML, scripts incrustados ni imágenes `blob:`. Los valores que cambian se ponen desde el código con `style.setProperty`, y las imágenes de la persona se dibujan en un `<canvas>`.

## Antes de publicar una página

- [ ] Se arma con piezas de este documento.
- [ ] Tiene un solo botón rojo.
- [ ] Se ve bien a 375, 800, 1024 y 1280 px, en claro y en oscuro, en español y en inglés.
- [ ] Se puede usar solo con el teclado.
- [ ] Sus colores salen de las variables.
