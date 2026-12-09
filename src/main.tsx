import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import './index.css';
import App from './App';
import { PagesProvider } from './store/PagesContext';
import { loadOpenCV } from './lib/opencv';

registerSW({ immediate: true });
// Start fetching/compiling the wasm right away; UI shows a loading badge.
loadOpenCV().catch((e) => console.error(e));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PagesProvider>
      <App />
    </PagesProvider>
  </StrictMode>,
);
