import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Content-Security-Policy für den Build (GitHub Pages kann keine HTTP-Header setzen → meta-Tag). Nur im Build,
 * weil der Entwicklungsserver Inline-Skripte (React Refresh) braucht.
 * - script-src 'self': kein Inline-Skript, kein eval – eingeschleustes HTML (z. B. aus einem Kalendertitel) könnte
 *   kein Skript ausführen, selbst wenn es irgendwo als HTML statt als Text landen sollte.
 * - connect-src https: – die Server-Adresse gibt der Nutzer selbst ein (workers.dev oder eigene Domain);
 *   http nur für lokale Tests.
 * - style-src 'unsafe-inline': React setzt style-Attribute (Farben, Positionen); Stile können kein Skript ausführen.
 * frame-ancestors wirkt im meta-Tag nicht (nur als HTTP-Header).
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-src 'none'",
].join('; ');

const csp = (): Plugin => ({
  name: 'allplan-csp',
  apply: 'build',
  transformIndexHtml: html => html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
});

// base './' damit die App auch unter einem Unterpfad (z. B. GitHub Pages) läuft
export default defineConfig({
  base: './',
  // Browser-Ziel wie bisher (Vite-5-Standard) – Vite 7+ zielt standardmäßig erst auf Safari 16.4/Chrome 111,
  // ältere iPhones/iPads sollen die App aber weiter laden können
  build: { target: ['es2020', 'edge88', 'firefox78', 'chrome87', 'safari14'] },
  plugins: [
    react(),
    csp(),
    VitePWA({
      // Neue Versionen erst nach Bestätigung aktivieren (Hinweis in src/pwa.ts)
      registerType: 'prompt',
      includeAssets: ['favicon.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'AllPlan',
        short_name: 'AllPlan',
        description: 'Flexibler Wochenplaner mit persönlichem Assistenten',
        lang: 'de',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'any',
        background_color: '#f6f7f9',
        // wie die Kopfzeile im hellen Modus; in der App setzt src/theme.ts <meta name="theme-color"> passend zu Modus und Profil
        theme_color: '#ffffff',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Die ganze App offline verfügbar machen
        globPatterns: ['**/*.{js,css,html,png,svg,ico,webmanifest}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        // Web Push: Handler für push/notificationclick (public/push-sw.js) im generierten Service Worker
        importScripts: ['push-sw.js'],
      },
    }),
  ],
});
