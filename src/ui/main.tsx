import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App.js';
import { ToastProvider } from './components/Toast.js';
import { applyTheme } from './components/theme.js';
// Fonts are bundled locally with @fontsource so the app never fetches
// fonts from Google Fonts (or anywhere else) at runtime. Latin subsets
// only (OPT-3, second review): the UI text is English/ASCII + currency
// symbols, so the cyrillic/greek/vietnamese/latin-ext files the
// per-weight entry points also emit (~37 of the 51 font files) were
// pure installer weight.
import '@fontsource/plus-jakarta-sans/latin-400.css';
import '@fontsource/plus-jakarta-sans/latin-500.css';
import '@fontsource/plus-jakarta-sans/latin-600.css';
import '@fontsource/plus-jakarta-sans/latin-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import './styles/index.css';

applyTheme();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </React.StrictMode>
);
