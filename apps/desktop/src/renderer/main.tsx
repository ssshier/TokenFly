import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { themeCss } from '../../../../packages/theme/src/palette';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <style>{themeCss}</style>
    <App />
  </StrictMode>,
);
