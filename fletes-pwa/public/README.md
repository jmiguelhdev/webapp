# public

## Overview
Service Worker asset (`sw.js`) providing offline caching, app-shell precaching, and fetch routing for the `fletes-pwa` Progressive Web App under `/fletes/`.

## Interface
- `[sw.js:CACHE_NAME]`: Active CacheStorage bucket name (`'iosfletes-pwa-v3'`).
- `[sw.js:APP_SHELL]`: Precached shell URL array (`'/fletes/'`, `'/fletes/index.html'`, `'/fletes/manifest.json'`, `'/fletes/app-icon.png'`, `'/fletes/piola-emblem.png'`, `'/fletes/piola-logo.jpg'`).
- `[sw.js:self.addEventListener('message')]`: Listens for `{ type: 'SKIP_WAITING' }` to activate a waiting Service Worker on user request.
- `[sw.js:self.addEventListener('activate')]`: Prunes stale `'iosfletes-pwa-*'` caches and calls `self.clients.claim()`.
- `[sw.js:self.addEventListener('fetch')]`: Routes same-origin `GET` requests under `/fletes` (network-first with offline fallback for `navigate`, cache-first for `/fletes/assets/`, stale-while-revalidate for other `/fletes/` paths).

## Invariants
- `[sw.js:fetch]`: Only intercepts requests matching `request.method === 'GET'`, `url.origin === self.location.origin`, and `url.pathname.startsWith('/fletes')`.
- `[sw.js:activate]`: Cache deletion is restricted to keys where `key !== CACHE_NAME && key.startsWith('iosfletes-pwa-')`.
- `[sw.js:fetch]`: Responses are persisted to `CACHE_NAME` only when `response && response.ok` is truthy.
- `[sw.js:fetch]`: Navigation catch fallback resolves in order: `cache.match('/fletes/index.html')`, then `cache.match('/fletes/')`, then `Response.error()`.
- `[sw.js:install]`: Precaches `APP_SHELL` entries individually via `Promise.allSettled` and logs a warning if any optional asset fails, so one missing asset does not block the rest of the shell.
- `[sw.js:fetch]`: Asset cache-first and stale-while-revalidate routes fall back to `Response.error()` when offline and uncached, ensuring `event.respondWith` always receives a valid `Response`.

## Side Effects
- `[sw.js:install]`: Registers `'install'` listener on `self`, opens `CacheStorage` `CACHE_NAME`, writes `APP_SHELL` entries, and invokes `self.skipWaiting()`.
- `[sw.js:activate]`: Registers `'activate'` listener on `self`, enumerates `caches.keys()`, deletes matching old caches, and invokes `self.clients.claim()`.
- `[sw.js:fetch]`: Registers `'fetch'` listener on `self`, issues network `fetch(request)` calls, and asynchronously mutates `CacheStorage` `CACHE_NAME` via `cache.put`.

## Verification
- Run: `npm run build`
