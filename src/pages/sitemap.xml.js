import { conversionPath, conversions } from '../data/conversions.js';

// Fecha del último cambio de contenido de cada página fija. Google deja de hacerle caso si no es real: cámbiala solo cuando cambie la página.
const staticPages = {
  '/': '2026-12-26',
  '/audio.html': '2026-12-26',
  '/video.html': '2026-12-24',
  '/pdf.html': '2026-12-21',
  '/imagen.html': '2026-12-26',
  '/about.html': '2026-12-26',
  '/privacy.html': '2026-12-26',
  '/terms.html': '2026-12-26',
  '/licenses.html': '2026-12-22',
  '/en.html': '2026-12-26',
  '/en/audio.html': '2026-12-26',
  '/en/video.html': '2026-12-24',
  '/en/pdf.html': '2026-12-21',
  '/en/image.html': '2026-12-26',
  '/en/about.html': '2026-12-26',
  '/en/privacy.html': '2026-12-26',
  '/en/terms.html': '2026-12-26',
  '/en/licenses.html': '2026-12-22',
};

export function GET({ site }) {
  const pages = [
    ...Object.entries(staticPages),
    ...conversions.flatMap((conversion) => [
      [conversionPath(conversion, 'es'), conversion.updated],
      [conversionPath(conversion, 'en'), conversion.updated],
    ]),
  ];
  const urls = pages.map(([path, updated]) => `  <url><loc>${new URL(path, site).href}</loc><lastmod>${updated}</lastmod></url>`).join('\n');
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`, {
    headers: { 'Content-Type': 'application/xml' },
  });
}
