# fletes-pwa

## Overview
Standalone Progressive Web App (PWA) for livestock transport and freight management (`IosFletes`), built with Vite, React, TypeScript, Dexie (IndexedDB), and Firebase, and served under `/fletes/`.

## Interface
- `[vite.config.js:default]`: Default Vite configuration export defining `root`, `base` (`'/fletes/'`), `envDir` (`'..'`), `publicDir` (`'./public'`), `esbuild.jsx` (`'automatic'`), dev server (`port: 5174`, `open: '/fletes/'`), and Rollup build options.
- `[vite.config.js:define]`: Compile-time global constant `__FLETES_COMMIT_HASH__` injected as `JSON.stringify(commitHash)`.
- `[vite.config.js:manualChunks]`: Rollup `manualChunks(id)` function partitioning `node_modules` into `'vendor-firebase'`, `'vendor-pdf'`, `'vendor-xlsx'`, `'vendor-react'`, and `'vendor'` chunks.
- `./public/README.md`: Service Worker (`sw.js`) for `/fletes/` offline caching and app-shell precaching.
- `./src/README.md`: Application entry (`main.tsx`), root shell (`App.tsx`), and child feature modules (`components`, `domain`, `services`, `utils`, `views`).

## Invariants
- `[vite.config.js:root]`: Application `root` resolves to the directory containing `vite.config.js`, while `envDir` resolves to `'..'` and `publicDir` resolves to `'./public'`.
- `[vite.config.js:base]`: Public `base` path and dev server `open` path are both configured as `'/fletes/'` on port `5174`.
- `[vite.config.js:build]`: Build `outDir` resolves to `'../dist/fletes'` with `chunkSizeWarningLimit: 2000` and `emptyOutDir: true`.
- `[vite.config.js:commitHash]`: `__FLETES_COMMIT_HASH__` resolves to the trimmed stdout of `'git rev-parse --short HEAD'` or falls back to `'local'` on error.

## Side Effects
- `[vite.config.js:commitHash]`: Synchronously spawns a child process running `'git rev-parse --short HEAD'` in `'..'` when the configuration module is evaluated.
- `[vite.config.js:emptyOutDir]`: Configures Vite build to empty `'../dist/fletes'` prior to emitting bundles via `emptyOutDir: true`.

## Verification
- Run: `npm run build`
