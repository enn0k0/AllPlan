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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
