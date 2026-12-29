// Componentes de terceros que llegan al navegador. La página de licencias lee estos archivos al compilar:
// si una dependencia cambia de sitio su licencia, el build falla en vez de publicar un aviso incompleto.
const pdfjs = 'node_modules/pdfjs-dist';

export const components = [
  {
    name: 'lamejs (LAME)',
    version: '1.2.1',
    license: 'LGPL-3.0',
    links: ['https://lame.sourceforge.io/', 'https://github.com/zhuker/lamejs', 'https://registry.npmjs.org/lamejs/-/lamejs-1.2.1.tgz'],
    files: ['src/data/licenses/lamejs-LICENSE.txt', 'src/data/licenses/lgpl-3.0.txt', 'src/data/licenses/gpl-3.0.txt'],
  },
  {
    name: 'libheif (libheif-js)',
    pkg: 'libheif-js',
    license: 'LGPL-3.0',
    // El código fuente exacto y las instrucciones con que se compiló. La prueba de heic-worker avisa si cambian las versiones.
    links: ['https://github.com/strukturag/libheif/releases/tag/v1.23.7', 'https://github.com/catdad-experiments/libheif-emscripten/releases/tag/v1.23.7'],
    files: ['node_modules/libheif-js/libheif-wasm/LICENSE'],
  },
  { name: 'libde265', version: '1.0.15', license: 'LGPL-3.0', links: ['https://github.com/strukturag/libde265/releases/tag/v1.0.15'], files: ['node_modules/libheif-js/libheif-wasm/LICENSE'] }, // Dentro de libheif-js
  { name: 'Mediabunny', pkg: 'mediabunny', license: 'MPL-2.0', links: ['https://github.com/Vanilagy/mediabunny'], files: ['node_modules/mediabunny/LICENSE'] },
  { name: 'Signalsmith Stretch', pkg: 'signalsmith-stretch', license: 'MIT', links: ['https://github.com/Signalsmith-Audio/signalsmith-stretch'], files: ['src/data/licenses/signalsmith-stretch-LICENSE.txt'] },
  { name: 'PDF.js', pkg: 'pdfjs-dist', license: 'Apache-2.0', links: ['https://github.com/mozilla/pdf.js'], files: [`${pdfjs}/LICENSE`] },
  { name: 'core-js', version: '3.51.0', license: 'MIT', links: ['https://github.com/zloirock/core-js'], files: ['src/data/licenses/core-js-LICENSE.txt'] }, // Dentro de la versión "legacy" de PDF.js
  { name: 'OpenJPEG', license: 'BSD-2-Clause', links: ['https://github.com/uclouvain/openjpeg'], files: [`${pdfjs}/wasm/LICENSE_OPENJPEG`, `${pdfjs}/wasm/LICENSE_PDFJS_OPENJPEG`] },
  { name: 'JBIG2 (PDFium)', license: 'BSD-3-Clause', links: ['https://pdfium.googlesource.com/pdfium/'], files: [`${pdfjs}/wasm/LICENSE_JBIG2`, `${pdfjs}/wasm/LICENSE_PDFJS_JBIG2`] },
  { name: 'Foxit fonts (PDFium)', license: 'BSD-3-Clause', links: ['https://pdfium.googlesource.com/pdfium/'], files: [`${pdfjs}/standard_fonts/LICENSE_FOXIT`] },
  { name: 'Liberation Fonts', license: 'GPL-2.0 + font exception', links: ['https://github.com/liberationfonts/liberation-fonts'], files: [`${pdfjs}/standard_fonts/LICENSE_LIBERATION`] },
  { name: 'Adobe CMap Resources', license: 'BSD-3-Clause', links: ['https://github.com/adobe-type-tools/cmap-resources'], files: [`${pdfjs}/cmaps/LICENSE`] },
  { name: 'pdf-lib (@cantoo)', pkg: '@cantoo/pdf-lib', license: 'MIT', links: ['https://github.com/cantoo-scribe/pdf-lib'], files: ['node_modules/@cantoo/pdf-lib/LICENSE.md'] },
  { name: 'node-html-better-parser', pkg: 'node-html-better-parser', license: 'MIT', links: ['https://github.com/Sharcoux/node-html-parser'], files: ['node_modules/node-html-better-parser/LICENSE'] },
  { name: 'html-entities', pkg: 'html-entities', license: 'MIT', links: ['https://github.com/mdevils/html-entities'], files: ['node_modules/html-entities/LICENSE'] },
  { name: 'tesseract-wasm', pkg: 'tesseract-wasm', license: 'BSD-2-Clause', links: ['https://github.com/robertknight/tesseract-wasm'], files: ['node_modules/tesseract-wasm/LICENSE.md'] },
  // Dentro de tesseract-wasm, con las versiones de su third_party_versions.mk.
  { name: 'Tesseract OCR', version: '5.3.0', license: 'Apache-2.0', links: ['https://github.com/tesseract-ocr/tesseract'], files: ['src/data/licenses/tesseract-LICENSE.txt'] },
  { name: 'Leptonica', version: '1.83.1', license: 'BSD-2-Clause', links: ['https://github.com/DanBloomberg/leptonica'], files: ['src/data/licenses/leptonica-LICENSE.txt'] },
  { name: 'tessdata_best (spa, eng)', license: 'Apache-2.0', links: ['https://github.com/tesseract-ocr/tessdata_best', 'https://github.com/naptha/tessdata'], files: ['src/data/licenses/tesseract-LICENSE.txt'] },
  { name: 'fflate', pkg: 'fflate', license: 'MIT', links: ['https://github.com/101arrowz/fflate'], files: ['node_modules/fflate/LICENSE'] },
  { name: 'qr', pkg: 'qr', license: 'MIT', links: ['https://github.com/paulmillr/qr'], files: ['node_modules/qr/LICENSE-MIT'] },
  { name: 'culori', pkg: 'culori', license: 'MIT', links: ['https://github.com/Evercoder/culori'], files: ['node_modules/culori/LICENSE'] },
  { name: 'tslib', pkg: 'tslib', license: '0BSD', links: ['https://github.com/microsoft/tslib'], files: ['node_modules/tslib/LICENSE.txt'] },
  { name: 'Vercel Analytics', pkg: '@vercel/analytics', license: 'MIT', links: ['https://github.com/vercel/analytics'], files: ['node_modules/@vercel/analytics/LICENSE'] },
  { name: 'Instrument Sans', pkg: '@fontsource-variable/instrument-sans', license: 'OFL-1.1', links: ['https://github.com/Instrument/instrument-sans'], files: ['node_modules/@fontsource-variable/instrument-sans/LICENSE'] },
];
