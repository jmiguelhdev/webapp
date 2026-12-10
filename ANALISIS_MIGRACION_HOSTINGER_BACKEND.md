# Análisis Estratégico: Migración de Firebase Firestore a Backend Propio en Hostinger VPS

> **Propósito:** Evaluar técnica, operativa y económicamente la conveniencia de migrar todas las colecciones actualmente almacenadas y servidas desde **Firebase Firestore** hacia un backend y base de datos propios alojados en el mismo servidor **Hostinger VPS** de **Frigorífico Pampa**.  
> **Alcance:** Documento de análisis y arquitectura (sin cambios de código).

---

## 1. Contexto Actual y Motivación

Actualmente, el ecosistema de **Frigorífico Pampa** combina dos infraestructuras:

1. **Hostinger VPS (`frigorificopampa.tech` / `187.41.99.58`):**
   - **Hardware:** 1 vCPU (AMD EPYC 9355P), **3.8 GB RAM** (~88% libre / ~3.4 GB disponibles), **48 GB SSD** (~93% libre / ~45 GB disponibles), **0 B SWAP** actualmente.
   - **Stack:** OpenLiteSpeed 1.9 + Node.js (Express vía `lsnode`) + SSL Let's Encrypt.
   - **Uso actual:** Sirve los bundles estáticos de la WebApp (`/`), la PWA de Fletes (`/fletes/`), endpoints de ARCA/AFIP, caché en disco/RAM de precios públicos (`/api/public-pricing`) y cotizaciones MAG.

2. **Firebase (Proyecto `kmppampalogs` — Plan Spark):**
   - **Firebase Auth:** Autenticación con Google.
   - **Cloud Firestore:** Base de datos documental central compartida por múltiples aplicaciones (WebApp principal, Fletes PWA, App Fábrica KMP y sistemas de sucursales/POS).
   - **Dolor principal:** El **Plan Spark** impone un tope estricto de **50.000 lecturas y 20.000 escrituras diarias**. Al superarlo, Firestore bloquea por completo las operaciones hasta el reinicio diario (~04:00–05:00 hs Argentina), interrumpiendo el trabajo operativo. Aunque las optimizaciones Local-First (IndexedDB/Dexie + sincronización delta) reducen drásticamente el consumo, el crecimiento natural de sucursales, despachos, comprobantes y usuarios vuelve frágil depender de un plan gratuito con cortes abruptos.

---

## 2. Análisis de Pros y Contras: Hostinger VPS vs. Firebase Firestore

### 2.1 Resumen Comparativo

| Criterio | Firebase Firestore (Actual) | Backend + BD Propia en Hostinger VPS |
| :--- | :--- | :--- |
| **Costo mensual** | $0 en Spark (con cortes duros) / Variable e impredecible en Blaze | **Fijo y predecible** (servidor ya contratado; solo sumar backup externo ~$0–2 USD/mes) |
| **Límite de lecturas/escrituras** | 50k lecturas / 20k escrituras por día (Spark) | **Ilimitado** (acotado únicamente por CPU, RAM y disco del VPS) |
| **Consultas y reportes complejos** | Limitado (sin `JOIN`, sin `GROUP BY`/`SUM` nativo flexible, requiere índices compuestos manuales) | **Total libertad SQL** (`JOIN`, agregaciones, reportes de faena, cuentas corrientes, balances y cierres en milisegundos) |
| **Integridad transaccional** | Batches limitados a 500 ops; sin integridad referencial (Foreign Keys) | **ACID completo** con claves foráneas y constraints (crítico para stock, caja y cheques) |
| **Disponibilidad / Tolerancia a fallos** | SLA administrado por Google (multi-zona, alta disponibilidad) | **Punto Único de Falla (SPOF)**: 1 solo VPS; si cae el servidor o entra en mantenimiento, se detienen los servicios online |
| **Mantenimiento y DevOps** | Cero administración de servidor/BD | **Responsabilidad propia:** backups, parches de SO, SWAP, seguridad, monitoreo y recuperación ante desastres |
| **Sincronización offline / tiempo real** | SDK nativo con caché offline y `onSnapshot` | Requiere implementar API REST delta (`updatedAt`) y, si hace falta tiempo real, WebSockets/SSE (la WebApp y Fletes PWA ya tienen Dexie Local-First) |
| **Acoplamiento (Vendor Lock-in)** | Alto (modelo de datos, reglas y SDK atados a Google) | **Nulo** (base de datos estándar portable a cualquier proveedor VPS/Cloud) |
| **Coordinación multi-app** | Todas las apps (Web, Fletes, KMP, POS) ya hablan con Firestore | **Alto impacto:** exige actualizar los clientes KMP/POS/Android/Desktop además de la WebApp |

---

### 2.2 Ventajas (Pros) de Migrar a Hostinger VPS

1. **Fin definitivo de los bloqueos por cuota diaria:**
   En un sistema de gestión interna (ERP/frigorífico) con operaciones frecuentes —stock de medias reses, cuentas corrientes, cheques, cierres multi-PC y comprobantes ARCA—, el costo por lectura de Firestore penaliza exactamente las operaciones más útiles (buscar, filtrar, recalcular balances y auditar históricos). En Hostinger VPS con base de datos propia, ejecutar 100.000 consultas al día cuesta **$0 adicional**.

2. **Recursos ya pagos y altamente subutilizados:**
   El VPS actual tiene ~3.4 GB de RAM y ~45 GB de SSD libres. Para un volumen típico de PyME/frigorífico (decenas de usuarios simultáneos y cientos de miles de registros), PostgreSQL + API Node.js consume cómodamente entre **300 y 600 MB de RAM** y unos pocos cientos de MB de disco.

3. **Reportes, Dashboard y Cuentas Corrientes mucho más rápidos y exactos:**
   Hoy el cliente debe descargar colecciones enteras (`transactions`, `faenas_detalle`, `travels`) para calcular saldos, analíticas de salidas o cierres en el navegador. Con un backend SQL en Hostinger, el servidor calcula saldos, totales por titular, resúmenes de cheques y cierres agregados en una sola consulta SQL rápida, enviando solo el resultado liviano al cliente.

4. **Integridad financiera real (ACID):**
   Operaciones críticas como *despachar 40 medias reses + debitar cuenta corriente + actualizar stock de cámara + emitir movimiento de trazabilidad* o *anular una venta masiva de cheques* pueden ejecutarse dentro de una **única transacción SQL atómica**: o se guarda todo de forma consistente, o se revierte todo sin estados a medias.

5. **Arquitectura del frontend ya preparada:**
   La WebApp sigue Clean Architecture con la capa de acceso aislada en `src/adapters/api/` y `src/adapters/repositories/`, más almacenamiento local en IndexedDB (`localDb.js`). Reemplazar Firestore por llamadas `fetch('/api/v1/...')` no obliga a reescribir la UI ni la lógica de dominio.

6. **Unificación con servicios que ya viven en el servidor:**
   El backend en `server.js` ya integra **ARCA/AFIP SDK**, caché de precios públicos y scraping/cotizaciones MAG. Tener la base de datos en la misma máquina permite que los comprobantes fiscales, ventas y precios interactúen localmente con latencia < 1 ms.

---

### 2.3 Desventajas y Riesgos (Contras) de Migrar a Hostinger VPS

1. **Punto Único de Falla (SPOF) y riesgo de pérdida de datos:**
   En Firebase, Google gestiona replicación y durabilidad. En un VPS único de Hostinger, si se corrompe el disco, un error humano borra una tabla o falla el nodo físico y **no existen backups externos automatizados y probados**, se pueden perder datos críticos (cuentas corrientes, cheques, facturación y stock).
   - *Mitigación obligatoria:* Backups diarios automatizados, encriptados y enviados fuera del VPS (Backblaze B2, AWS S3 o Google Drive) + pruebas periódicas de restauración.

2. **Impacto en todo el ecosistema de aplicaciones (Riesgo principal del proyecto):**
   Firestore hoy no solo alimenta a la WebApp: también es el bus de sincronización de **Fletes PWA**, **App Fábrica (KMP)** y los **puntos de venta / sucursales (POS/Desktop)**. Migrar la WebApp sin migrar (o puentear) las apps móviles/escritorio rompería la sincronización de faenas, precios, cierres diarios y extracciones de caja.
   - *Mitigación obligatoria:* Migración por fases (patrón *Strangler Fig*), empezando por módulos exclusivos de la WebApp y dejando para el final los módulos compartidos con Fábrica/POS.

3. **Limitación del plan actual del VPS (1 vCPU / 3.8 GB RAM / 0 B SWAP):**
   Aunque sobra RAM en reposo, **1 solo vCPU** puede saturarse momentáneamente si coinciden una compilación `vite build` en el servidor, un backup comprimido y picos de consultas pesadas en la base de datos. Además, con `0 B` de SWAP, un pico de memoria durante un deploy puede disparar el *OOM Killer* y tumbar la base de datos.
   - *Mitigación obligatoria:* Configurar 2–4 GB de SWAP antes de instalar la BD, compilar fuera del horario pico (o en GitHub Actions) y prever un eventual upgrade a un VPS de 2 vCPU / 8 GB RAM (KVM 2) cuando todas las sucursales operen contra él.

4. **Carga de mantenimiento y seguridad (SysAdmin / DBA):**
   Pasás a ser responsable de:
   - Actualizaciones de seguridad de Linux, Node.js y motor de BD.
   - Firewall (`ufw`), protección SSH (`fail2ban`), rotación de logs y monitoreo de espacio en disco.
   - Seguridad a nivel de API (validación de roles RBAC, sanitización de entrada, rate limiting, CORS, prevención de SQL injection). En Firestore parte de esto se delegaba en `firestore.rules`.

5. **Tiempo de desarrollo de la capa backend y contratos de sincronización:**
   Firestore ofrece CRUD genérico listo para usar. Con backend propio hay que diseñar e implementar endpoints REST, esquema de tablas, migraciones versionadas, control de concurrencia (`updatedAt` / locks optimistas) y manejo de borrados lógicos (`deletedAt` / tombstones) para sincronizar correctamente con clientes offline.

6. **Ejecución de Node.js bajo `lsnode` (OpenLiteSpeed):**
   OpenLiteSpeed gestiona `lsnode` de forma orientada a peticiones HTTP (puede reciclar procesos o comportarse distinto a un demonio persistente). Para una API con pool de conexiones a PostgreSQL, WebSockets o crons internos, conviene correr el backend Node.js como servicio persistente con **`systemd` o `PM2`** en `127.0.0.1:3000` y usar OpenLiteSpeed únicamente como **Reverse Proxy + SSL + archivos estáticos**.

---

## 3. Elección del Motor de Base de Datos en Hostinger

| Motor | Encaje con Frigorífico Pampa | Ventajas | Desventajas |
| :--- | :--- | :--- | :--- |
| **PostgreSQL (Recomendado)** | **Óptimo** | ACID real, SQL potente para reportes y cuentas corrientes, soporte nativo de **`JSONB`** (permite guardar estructuras flexibles como `movements[]`, `breakout[]`, `billeteBreakdownJson` o `buy` de viajes sin perder rendimiento), excelente en 3.8 GB RAM (~150–300 MB). | Requiere diseñar esquema inicial y migraciones (ej. SQL puro, Prisma o Drizzle). |
| **MongoDB** | Bueno a corto plazo | Modelo documental muy parecido a Firestore; migración directa casi 1:1 de JSON. | Mayor consumo de RAM (WiredTiger), reportes relacionales complejos menos cómodos, menos garantías estructurales para datos contables. |
| **MySQL / MariaDB** | Bueno | Muy conocido, bajo consumo, buen rendimiento transaccional. | Soporte JSON/índices avanzados inferior a PostgreSQL (`JSONB` + índices GIN). |
| **SQLite** | Solo para apps pequeñas o prototipos | Cero RAM extra, un solo archivo, facilísimo de respaldar. | Bloqueo de escrituras concurrentes cuando varias PCs/sucursales y apps escriben al mismo tiempo. |

**Conclusión técnica:** **PostgreSQL 16+** es la mejor opción para este proyecto. Permite modelar con rigor relacional las entidades financieras y de inventario (`clientes`, `transactions`, `faenas_detalle`, `check_operations`, `accounting_entries`, `daily_cash_closings`) y, al mismo tiempo, usar columnas `JSONB` para metadatos variables heredados de Firestore (`movements`, `buy`, `items`, `schedule`) sin sobrediseñar decenas de tablas desde el día uno.

---

## 4. Inventario Completo de Colecciones de Firebase a Migrar

A continuación se listan las colecciones identificadas actualmente en el repositorio (`src/`, `fletes-pwa/` y `firestore.rules`), clasificadas por dominio, aplicaciones que las consumen y complejidad de migración:

### 4.1 Módulos Exclusivos o Predominantes de la WebApp *(Prioridad Alta — Migración más segura)*

| Colección Firestore | Propósito | Clientes conocidos | Complejidad |
| :--- | :--- | :--- | :--- |
| `check_operations` | Cartera de cheques diferidos, compra/venta y trazabilidad | WebApp | Baja |
| `check_operators` | Catálogo de operadores de bolsa / financieros | WebApp | Muy baja |
| `operator_transactions` | Cuenta corriente de operadores | WebApp | Baja |
| `accounting_entries` | Caja General (ingresos, egresos, arqueos) | WebApp | Baja |
| `frigorifico_entries` | Caja Frigorífico y lotes de materia prima vinculados | WebApp | Baja–Media |
| `price_analyses` | Historial de análisis de precios por cliente | WebApp | Muy baja |
| `user_metadata` | Roles RBAC (`ADMIN`, `OPERARIO`, `VISOR`) y vistas permitidas | WebApp | Muy baja |
| `system_config` | Portada institucional (`company_info`), `security` (PIN/Gatekeeper), `branch_visibility`, `mobile_branch`, `ttl_policies` | WebApp (+ lectura pública) | Baja |
| `config` | Precios por categoría (`prices`) y cámaras de frío (`camaras`) | WebApp / Fábrica | Baja |

### 4.2 Módulos Compartidos entre WebApp y Fletes PWA *(Prioridad Media)*

| Colección Firestore | Propósito | Clientes conocidos | Complejidad |
| :--- | :--- | :--- | :--- |
| `travels` | Viajes de hacienda, fletes, liquidación de choferes y productores | WebApp, Fletes PWA, App Fletes iOS/KMP | Media |
| `master_data` | Camiones (`TRUCK`), choferes (`DRIVER`), jaulas (`TRAILER`), comisionistas (`AGENT`), pagos (`AGENT_PAYMENT`), productos (`PRODUCT`, `RAW_MATERIAL_PRODUCT`), `APP_CONFIG` | WebApp, Fletes PWA, Fábrica KMP | Media–Alta (múltiples tipos en 1 colección) |
| `proveedores` | Catálogo y saldos de proveedores / productores | WebApp, Fletes PWA, Fábrica | Media |
| `buys` | Compras históricas (compatibilidad legacy) | WebApp | Baja |

### 4.3 Módulos Compartidos con Fábrica KMP y Sucursales / POS *(Prioridad Final — Requiere coordinación multi-app)*

| Colección Firestore | Propósito | Clientes conocidos | Complejidad |
| :--- | :--- | :--- | :--- |
| `faenas_detalle` | Inventario unitario de medias reses, códigos de barra, cámaras, despachos y TTL | WebApp, Fábrica KMP | Alta (alto volumen y escrituras concurrentes) |
| `achuras_stock` | Lotes de menudencias / achuras | WebApp, Fábrica KMP | Media |
| `clientes` | Padrón de clientes y vinculación a listas de precios | WebApp, Fábrica KMP, POS | Media–Alta |
| `transactions` / `transacciones` | Cuentas corrientes (deudas por despachos, ventas, pagos, cheques) | WebApp, Fábrica KMP, POS | Alta (crítico financiero) |
| `daily_cash_closings` (+ subcolecciones `sales_by_cut`, `extractions`, `account_sales`, `collections`, `raw_materials`) | Cierres diarios multi-PC por sucursal | POS/Desktop, WebApp | Alta |
| `cash_sessions` y `cash_extractions` | Sesiones de caja y retiros de efectivo en sucursales | POS/Desktop, WebApp | Media–Alta |
| `fiscal_invoices`, `sales`, `ventas`, `credit_notes` | Comprobantes fiscales ARCA/AFIP y detalle de ventas | POS/Desktop, WebApp | Alta |
| `establishments` (+ subcolección `employees`) | Sucursales y legajos de empleados | WebApp, POS/Desktop | Media |
| `employee_time_logs` y `time_logs` | Fichadas de asistencia y liquidación de horas | POS/Desktop, WebApp | Media |
| `price_lists` y `mobile_points_of_sale` | Listas de precios por sucursal y carnicería móvil | Fábrica, POS, WebApp (portal público) | Media |
| `raw_material_batches`, `production_batches`, `products`, `raw_material_products`, `desktop_users`, `performance_reports` | Colecciones operativas declaradas en `firestore.rules` para fábrica/desktop | Fábrica KMP / Desktop | Alta (dependen 100% de actualizar la app nativa) |

---

## 5. Estrategia de Autenticación: No Migrar Todo de Golpe

Un error frecuente al salir de Firebase es intentar reemplazar **Firestore** y **Firebase Auth** al mismo tiempo.

- **Recomendación pragmática (Fase Intermedia):**
  **Conservar Firebase Auth** para el login con Google y el manejo de sesiones en WebApp, Fletes PWA y apps móviles. Firebase Auth es **gratuito hasta 50.000 usuarios activos mensuales (MAU)** y no consume cuotas de Firestore.
  - El cliente envía el `Authorization: Bearer <Firebase_ID_Token>` en cada request a `https://frigorificopampa.tech/api/v1/...`.
  - El backend en Hostinger verifica la firma criptográfica del token con `firebase-admin` (sin llamadas de red por request una vez cacheadas las claves públicas de Google) y consulta el rol del usuario en PostgreSQL local.
- **Beneficio:** Eliminás el 100% del riesgo de vulnerabilidades en manejo de contraseñas, sesiones y OAuth, y acelerás enormemente la migración de datos.
- **Fase opcional a futuro:** Si en algún momento buscás independencia total de Google, podés cambiar solo el proveedor de tokens (OAuth2 directo / JWT propio) sin tocar el esquema de PostgreSQL ni la lógica de negocio.

---

## 6. Hoja de Ruta Recomendada (Migración Progresiva / *Strangler Fig*)

No se recomienda una migración "Big Bang" (apagar Firestore de un día para el otro). El camino seguro es progresivo en 5 fases:

### Fase 0 — Blindaje del VPS Hostinger *(Prerrequisito obligatorio)*
Antes de almacenar datos productivos únicos en el VPS:
1. Configurar **2 a 4 GB de SWAP** en disco para proteger la base de datos ante picos de RAM.
2. Instalar **`fail2ban`** y endurecer firewall (`ufw`: abrir solo puertos 22, 80 y 443; mantener PostgreSQL escuchando estrictamente en `127.0.0.1:5432`).
3. Ejecutar Node.js con **`systemd` o `PM2`** detrás de OpenLiteSpeed como reverse proxy (separando la API persistente del modelo CGI/LSAPI de `lsnode`).
4. Implementar **backups diarios automáticos** (`pg_dump` comprimido y cifrado) enviados fuera del servidor (Backblaze B2 / S3 / Google Drive) + **verificar una restauración real**.
5. Configurar monitoreo externo (`/api/health` con UptimeRobot o BetterStack) con alertas por email/WhatsApp/Telegram.
6. Crear entorno de pruebas (`staging.frigorificopampa.tech`) con base de datos aislada.

### Fase 1 — Cimientos del Backend Propio
1. Instalar **PostgreSQL** en el VPS con pool de conexiones controlado (ej. máximo 10–15 conexiones para cuidar RAM y 1 vCPU).
2. Definir convención de API REST (`/api/v1/<recurso>`) con:
   - Autenticación vía middleware JWT (Firebase Auth token).
   - Validación RBAC del lado del servidor (`ADMIN`, `OPERARIO`, `VISOR` + `allowedViews`).
   - Soporte estándar de sincronización incremental (`GET /api/v1/<recurso>?updatedAfter=<ms>&limit=300`) y borrado lógico (`deletedAt`) para mantener compatibilidad total con la arquitectura **Local-First (Dexie)** actual.
3. Crear scripts reproducibles de exportación/importación desde Firestore hacia PostgreSQL con verificación de conteos y sumas de control (especialmente saldos financieros).

### Fase 2 — Migración de Módulos Exclusivos de WebApp *(Primer golpe de valor con riesgo mínimo)*
- Migrar: `check_operations`, `check_operators`, `operator_transactions`, `accounting_entries`, `frigorifico_entries`, `price_analyses`, `user_metadata`, `system_config` y `config`.
- Cambiar solo los adapters correspondientes en `src/adapters/api/` para que apunten a `/api/v1/...`.
- Validar estabilidad, latencia y backups en producción durante 2–3 semanas sin afectar las apps de fábrica ni las sucursales.

### Fase 3 — Migración de Logística y Fletes
- Migrar: `travels`, `master_data` (dividido en tablas limpias o normalizadas por tipo) y `proveedores`.
- Actualizar simultáneamente la WebApp (`src/adapters/api/`) y Fletes PWA (`fletes-pwa/src/services/persistence.ts`). Si existe una app nativa de Fletes (iOS/KMP), coordinar su actualización en esta fase.

### Fase 4 — Migración del Núcleo Compartido (Fábrica KMP y Sucursales POS)
- Migrar: `clientes`, `transactions`, `faenas_detalle`, `achuras_stock`, `establishments`/`employees`, `employee_time_logs`, `daily_cash_closings` (+ subcolecciones), `cash_extractions`, `fiscal_invoices`, `sales`, `price_lists` y lotes de producción.
- **Punto crítico:** Requiere que las apps de Fábrica KMP y Desktop/POS consuman la nueva API REST de Hostinger (en lugar del SDK de Firestore) antes de cortar cada colección. Conviene migrar sub-dominio por sub-dominio (primero cierres/asistencia/precios, luego faena/stock, y por último clientes/transacciones).

### Fase 5 — Desconexión y Archivo de Firestore
- Pasar Firestore a modo solo lectura por 15–30 días como red de seguridad.
- Hacer respaldo completo final en JSON/CSV de todas las colecciones históricas.
- Eliminar dependencias del SDK de Firestore en el frontend (reduciendo también ~430 KB del bundle JS) y dar de baja el uso de Firestore.

---

## 7. Evaluación Económica y Escalabilidad del VPS

| Escenario | Costo estimado | Comportamiento operativo |
| :--- | :--- | :--- |
| **Firebase Spark (actual)** | $0 / mes | **Inestable para operación diaria:** bloqueos abruptos al superar 50k lecturas/día. |
| **Firebase Blaze (pago por uso)** | Bajo al inicio (~$1–15 USD/mes con optimización Local-First), pero **variable** | Elimina bloqueos inmediatos sin tocar apps KMP/POS, pero un bug de loop o full-scan puede generar facturas inesperadas si no se configuran alertas. |
| **Hostinger VPS actual (1 vCPU / 3.8 GB RAM)** | Ya contratado (+ ~$0–2 USD/mes de backup off-site) | Soporta cómodamente WebApp + Fletes + PostgreSQL para una operación PyME (~10–40 usuarios activos), siempre con SWAP + backups + builds cuidados. |
| **Hostinger VPS KVM 2 (2 vCPU / 8 GB RAM — futuro)** | Incremento moderado y fijo | Recomendable cuando Fábrica KMP y todas las sucursales POS operen 100% contra PostgreSQL en el VPS, brindando holgura para concurrencia y reportes pesados. |

---

## 8. Veredicto y Recomendación Final

**Sí, migrar de Firebase Firestore a un backend propio (Node.js + PostgreSQL) en Hostinger VPS es una decisión técnica y financieramente sólida para Frigorífico Pampa**, siempre que se ejecute con disciplina operativa:

1. **Corto plazo (hoy):** Las optimizaciones Local-First recién desplegadas permiten respirar en Spark (o evaluar Blaze con presupuesto acotado como puente temporal si hiciera falta mientras se migra).
2. **Mediano plazo (Fase 0 → Fase 2):** Blindar el VPS (SWAP, `fail2ban`, `systemd`/`PM2`, backups externos probados) y migrar primero los módulos propios de la WebApp (Cheques, Cajas, Usuarios, Configuraciones). Esto demuestra la arquitectura en producción sin riesgo sobre Fábrica/POS.
3. **Largo plazo (Fase 3 → Fase 5):** Migrar Fletes y, coordinadamente con el código de Fábrica KMP y Sucursales POS, trasladar Faena, Cuentas Corrientes y Cierres Diarios, dejando atrás para siempre los límites de lecturas y logrando consultas SQL rápidas con integridad ACID.

### Checklist "Go / No-Go" antes de empezar la Fase 1
- [ ] ¿Se configuró SWAP (2–4 GB) y `fail2ban` en el VPS?
- [ ] ¿Está definida y probada la política de backups diarios fuera de Hostinger?
- [ ] ¿Se cuenta con acceso y disponibilidad para actualizar también las apps de Fábrica KMP y POS/Desktop cuando se llegue a la Fase 4?
- [ ] ¿Se definió si Firebase Auth se conserva como capa de autenticación en la primera etapa?
- [ ] ¿Se configuró un entorno de `staging` para probar migraciones de datos sin tocar producción?
