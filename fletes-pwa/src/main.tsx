import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles/terminal.css';
import { App } from './App';
import { ErrorBoundary } from './components/TerminalUI';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>
  );
}
