import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './pwa.css';
import { setupPwa } from './pwa';

setupPwa();

// Zoomen auf dem Handy verhindern (iOS Safari ignoriert user-scalable=no im Viewport)
for (const ev of ['gesturestart', 'gesturechange'])
  document.addEventListener(ev, e => e.preventDefault(), { passive: false });
document.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

// Die Seite selbst scrollt nie (nur Kalender und Sheets in sich). iOS verschiebt sie aber beim Tippen in ein
// Eingabefeld (Tastatur) und lässt sie danach manchmal verschoben – dann rutscht die Kopfzeile. Sobald kein Feld
// mehr den Fokus hat, wieder an den Anfang.
const editing = () => !!document.activeElement?.matches('input, textarea, select, [contenteditable="true"]');
const unshift = () => { if (!editing() && (window.scrollX || window.scrollY)) window.scrollTo(0, 0); };
window.addEventListener('scroll', unshift, { passive: true });
document.addEventListener('focusout', () => setTimeout(unshift, 60));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
