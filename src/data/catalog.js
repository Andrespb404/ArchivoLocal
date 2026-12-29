// Qué herramientas van en el menú y cómo se agrupan en la portada, por id de conversions.js.
// En la portada va cada una, una sola vez: lo comprueba tests/catalog.test.js.
export const catalog = {
  pdf: {
    menu: ['sign-pdf', 'text-pdf', 'merge-pdf', 'compress-pdf', 'pdf-jpg'],
    columns: [
      { id: 'order', tools: ['merge-pdf', 'split-pdf', 'organize-pdf', 'rotate-pdf'] },
      { id: 'convertPdf', tools: ['pdf-jpg', 'jpg-pdf', 'ocr-pdf', 'compress-pdf'] },
      { id: 'edit', tools: ['sign-pdf', 'text-pdf', 'fill-pdf', 'number-pdf'] },
      { id: 'security', tools: ['redact-pdf', 'protect-pdf', 'unlock-pdf'] },
    ],
  },
  audio: {
    menu: ['mp4-mp3', 'trim-audio', 'join-audio', 'change-pitch'],
    columns: [
      { id: 'convert', wide: true, tools: ['mp4-mp3', 'whatsapp-audio-mp3', 'wav-mp3', 'm4a-mp3', 'flac-mp3', 'ogg-mp3', 'aac-mp3', 'mp3-wav'] },
      { id: 'edit', wide: true, tools: ['trim-audio', 'join-audio', 'change-pitch', 'detect-bpm'] },
    ],
  },
  video: {
    menu: ['compress-video', 'trim-video', 'mov-mp4', 'mute-video'],
    columns: [
      { id: 'compress', tools: ['compress-video', 'whatsapp-video', 'email-video'] },
      { id: 'convert', tools: ['mov-mp4', 'webm-mp4'] },
      { id: 'edit', wide: true, tools: ['trim-video', 'mute-video', 'rotate-video'] },
    ],
  },
  image: {
    menu: ['compress-image', 'resize-image', 'heic-jpg', 'webp-jpg', 'png-jpg'],
    columns: [
      { id: 'reduce', wide: true, tools: ['compress-image', 'resize-image'] },
      { id: 'convert', wide: true, tools: ['heic-jpg', 'webp-jpg', 'webp-png', 'png-jpg', 'jpg-png', 'avif-jpg', 'image-webp'] },
    ],
  },
};

/** Las recién agregadas llevan la marca "Nuevo". Quítalas de aquí cuando dejen de serlo. */
export const newTools = ['ocr-pdf', 'fill-pdf', 'redact-pdf', 'sign-pdf', 'text-pdf', 'compress-image', 'resize-image', 'heic-jpg'];
