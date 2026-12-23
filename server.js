import 'dotenv/config';
import express from 'express';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import Afip from '@afipsdk/afip.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '2mb' }));

const PORT = process.env.PORT || 3000;

// ==========================================================================
// CACHÉ DE PRECIOS PÚBLICOS POR SUCURSAL (ZERO FIREBASE READS PARA VISITANTES)
// ==========================================================================
const PRICING_CACHE_FILE = path.join(__dirname, 'data', 'public_pricing_cache.json');
let publicPricingMemoryCache = null;

try {
  if (fs.existsSync(PRICING_CACHE_FILE)) {
    publicPricingMemoryCache = JSON.parse(fs.readFileSync(PRICING_CACHE_FILE, 'utf8'));
    console.log(`[Cache Precios] Caché local cargado desde disco: ${publicPricingMemoryCache.length} sucursales.`);
  }
} catch (err) {
  console.warn('[Cache Precios] Error leyendo caché local desde disco:', err.message);
}

// Inicialización de Afip SDK (ARCA)
const afipCuit = process.env.AFIP_CUIT ? Number(process.env.AFIP_CUIT) : 20409378472;
const afipToken = process.env.AFIP_TOKEN || 'p7R9x0sJVTXDdoBh77Rq5zYhop32tvEAHNbzEmkiZlsVlBeNj4C9837bbxnRDMKQ';
const isProduction = process.env.AFIP_PRODUCTION === 'true';

let afip;
try {
  afip = new Afip({
    CUIT: afipCuit,
    access_token: afipToken,
    production: isProduction
  });
  console.log(`[ARCA / AFIP SDK] Cliente inicializado correctamente. CUIT: ${afipCuit} | Modo Producción: ${isProduction}`);
} catch (err) {
  console.error('[ARCA / AFIP SDK] Error inicializando cliente Afip:', err.message);
}

// Matriz de Imputación Contable por Actividad CLAE
const MATRIZ_CONTABLE = {
  '620100': { nombre: 'Gastos de SaaS y Cloud', codigo: '5.1.01' },
  '691001': { nombre: 'Honorarios Profesionales', codigo: '5.1.08' },
  '351110': { nombre: 'Servicios Públicos', codigo: '5.1.12' },
  '014113': { nombre: 'Gastos Ganaderos y Cría', codigo: '5.1.02' },
  '14113':  { nombre: 'Gastos Ganaderos y Cría', codigo: '5.1.02' },
  '492330': { nombre: 'Fletes y Logística', codigo: '5.1.05' },
  '101011': { nombre: 'Procesamiento y Faena', codigo: '5.1.06' },
  '462000': { nombre: 'Compra de Hacienda e Insumos', codigo: '5.1.03' }
};

// Caché en memoria para datos de Padrón Registral (disminuir latencia y evitar rate-limit)
const padronCache = new Map();

/**
 * Normaliza las actividades devueltas por el servicio sr-padron de ARCA/AFIP.
 * Handlea la respuesta no determinista (objeto único vs array de objetos).
 */
async function getActividadesNormalizadas(cuit) {
  if (!afip) return [];
  if (padronCache.has(cuit)) {
    return padronCache.get(cuit);
  }

  try {
    const padron = await afip.getService('sr-padron').getPersona(cuit);
    const raw = padron?.datosGenerales?.actividad || padron?.datosRegimenGeneral?.actividad || [];
    const rawList = Array.isArray(raw) ? raw : [raw].filter(Boolean);
    const actividades = rawList.map(a => Number(a.idActividad || a)).filter(Boolean);

    padronCache.set(cuit, actividades);
    return actividades;
  } catch (err) {
    console.warn(`[sr-padron] No se pudo obtener padrón para CUIT ${cuit}:`, err.message);
    return [];
  }
}

// Middleware: requiere token válido de Firebase Auth en header Authorization: Bearer <idToken>
async function requireFirebaseAuth(req, res, next) {
  const user = await verifyFirebaseBearerToken(req);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Autenticación requerida.' });
  }
  req.firebaseUser = user;
  next();
}

// Endpoint 1: Obtener Comprobantes Recibidos (Mis Comprobantes - Tipo 'R')
app.get('/api/gastos', requireFirebaseAuth, async (req, res) => {
  try {
    if (!afip) {
      return res.status(500).json({ success: false, error: 'Cliente AFIP SDK no inicializado' });
    }
    const { desde, hasta } = req.query;
    if (!desde || !hasta) {
      return res.status(400).json({ success: false, error: 'Parámetros desde y hasta requeridos (YYYY-MM-DD)' });
    }

    const comprobantes = await afip.getService('mis-comprobantes').getComprobantes(desde, hasta, 'R');
    const list = Array.isArray(comprobantes) ? comprobantes : (comprobantes ? [comprobantes] : []);

    res.json({ success: true, count: list.length, data: list });
  } catch (error) {
    console.error('Error obteniendo comprobantes recibidos:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Endpoint 2: Pipeline de Atribución Contable e Imputación Inteligente
app.get('/api/pipeline-atribucion', requireFirebaseAuth, async (req, res) => {
  try {
    if (!afip) {
      return res.status(500).json({ success: false, error: 'Cliente AFIP SDK no inicializado' });
    }
    const { desde, hasta } = req.query;
    if (!desde || !hasta) {
      return res.status(400).json({ success: false, error: 'Parámetros desde y hasta requeridos (YYYY-MM-DD)' });
    }

    let comprobantesRaw;
    try {
      comprobantesRaw = await afip.getService('mis-comprobantes').getComprobantes(desde, hasta, 'R');
    } catch (errCbte) {
      // Manejo del error o respuesta vacía de Mis Comprobantes
      comprobantesRaw = [];
    }

    const comprobantes = Array.isArray(comprobantesRaw) ? comprobantesRaw : (comprobantesRaw ? [comprobantesRaw] : []);

    const result = await Promise.all(comprobantes.map(async (cbte) => {
      const cuitEmisor = cbte.cuitEmisor || cbte.cuit || cbte.NroDocEmisor;
      let actividades = [];

      if (cuitEmisor) {
        actividades = await getActividadesNormalizadas(cuitEmisor);
      }

      // Buscar coincidencia en la matriz contable o asignar cuenta genérica
      const imputacion = actividades.map(id => MATRIZ_CONTABLE[id]).find(a => Boolean(a)) 
        || { nombre: 'Gastos Generales / A Categorizar', codigo: '5.9.99' };

      return {
        ...cbte,
        cuitEmisor,
        actividadesCLAE: actividades,
        cuentaSugerida: imputacion,
        leyendaTransparencia: 'Régimen de Transparencia Fiscal al Consumidor Ley 27.743'
      };
    }));

    res.json({ success: true, count: result.length, data: result });
  } catch (error) {
    console.error('Error en pipeline de atribución contable:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Endpoint 3: Obtener Comprobantes Emitidos (Mis Comprobantes - Tipo 'E' / Ventas)
app.get('/api/ventas-emitidas', async (req, res) => {
  try {
    if (!afip) {
      return res.status(500).json({ success: false, error: 'Cliente AFIP SDK no inicializado' });
    }
    const { desde, hasta } = req.query;
    if (!desde || !hasta) {
      return res.status(400).json({ success: false, error: 'Parámetros desde y hasta requeridos (YYYY-MM-DD)' });
    }

    const comprobantes = await afip.getService('mis-comprobantes').getComprobantes(desde, hasta, 'E');
    const list = Array.isArray(comprobantes) ? comprobantes : (comprobantes ? [comprobantes] : []);

    res.json({ success: true, count: list.length, data: list });
  } catch (error) {
    console.error('Error obteniendo comprobantes emitidos:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Endpoint 4: Pipeline de Ventas / Comprobantes Emitidos Enriquecidos
app.get('/api/pipeline-emitidos', async (req, res) => {
  try {
    if (!afip) {
      return res.status(500).json({ success: false, error: 'Cliente AFIP SDK no inicializado' });
    }
    const { desde, hasta } = req.query;
    if (!desde || !hasta) {
      return res.status(400).json({ success: false, error: 'Parámetros desde y hasta requeridos (YYYY-MM-DD)' });
    }

    let comprobantesRaw;
    try {
      comprobantesRaw = await afip.getService('mis-comprobantes').getComprobantes(desde, hasta, 'E');
    } catch (errCbte) {
      comprobantesRaw = [];
    }

    const comprobantes = Array.isArray(comprobantesRaw) ? comprobantesRaw : (comprobantesRaw ? [comprobantesRaw] : []);

    const result = await Promise.all(comprobantes.map(async (cbte) => {
      const cuitReceptor = cbte.cuitReceptor || cbte.cuit || cbte.NroDocReceptor || cbte.cuitEmisor;
      let actividades = [];

      if (cuitReceptor) {
        actividades = await getActividadesNormalizadas(cuitReceptor);
      }

      return {
        ...cbte,
        cuitReceptor,
        razonSocialReceptor: cbte.razonSocialReceptor || cbte.razonSocial || cbte.nombreReceptor || `Cliente CUIT ${cuitReceptor || ''}`,
        actividadesCLAE: actividades,
        cuentaSugerida: { nombre: 'Ventas de Mercadería / Fletes', codigo: '4.1.01' },
        tipo: 'EMITIDO'
      };
    }));

    res.json({ success: true, count: result.length, data: result });
  } catch (error) {
    console.error('Error en pipeline de ventas emitidas:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});


// ==========================================================================
// ENDPOINTS DE CACHÉ DE PRECIOS POR SUCURSAL
// ==========================================================================

// Endpoint 1: Servir a visitantes públicos y celulares (0 lecturas a Firebase Firestore)
app.get('/api/public-pricing', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
  if (publicPricingMemoryCache && Array.isArray(publicPricingMemoryCache) && publicPricingMemoryCache.length > 0) {
    return res.json({
      success: true,
      fromCache: true,
      count: publicPricingMemoryCache.length,
      data: publicPricingMemoryCache
    });
  }

  // Si no está en RAM pero existe en disco
  try {
    if (fs.existsSync(PRICING_CACHE_FILE)) {
      publicPricingMemoryCache = JSON.parse(fs.readFileSync(PRICING_CACHE_FILE, 'utf8'));
      return res.json({
        success: true,
        fromCache: true,
        count: publicPricingMemoryCache.length,
        data: publicPricingMemoryCache
      });
    }
  } catch (e) {
    console.warn('[Cache Precios] Error leyendo disco en GET:', e.message);
  }

  res.json({ success: false, data: [] });
});

// Endpoint 2: Actualizar la caché del servidor desde el panel administrativo
app.post('/api/public-pricing', requireFirebaseAuth, async (req, res) => {
  const { branches } = req.body;
  if (!Array.isArray(branches) || branches.length === 0) {
    return res.status(400).json({ success: false, error: 'Colección de sucursales requerida en formato Array.' });
  }

  publicPricingMemoryCache = branches;
  try {
    const dataDir = path.join(__dirname, 'data');
    await fs.promises.mkdir(dataDir, { recursive: true });
    await fs.promises.writeFile(PRICING_CACHE_FILE, JSON.stringify(branches, null, 2), 'utf8');
    console.log(`[Cache Precios] Caché local actualizado exitosamente: ${branches.length} sucursales.`);
  } catch (err) {
    console.error('[Cache Precios] Error al persistir en disco:', err);
  }

  res.json({
    success: true,
    message: 'Caché de precios del servidor actualizado con éxito.',
    count: branches.length,
    timestamp: Date.now()
  });
});

// ==========================================================================
// DISTRIBUCIÓN PRIVADA DEL INSTALADOR WINDOWS (.msi) SOLO PARA LOGUEADOS
// ==========================================================================
const RELEASES_DIR = path.join(__dirname, 'data', 'releases');
const FIREBASE_WEB_API_KEY = process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY || '';

async function verifyFirebaseBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return null;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || !FIREBASE_WEB_API_KEY) {
    return null;
  }
  try {
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken })
      }
    );
    if (!response.ok) return null;
    const payload = await response.json();
    const user = payload?.users?.[0];
    return user?.localId ? { uid: user.localId, email: user.email || '' } : null;
  } catch (err) {
    console.warn('[Desktop Release] Error validando token Firebase:', err.message);
    return null;
  }
}

async function resolveLatestMsiRelease() {
  try {
    await fs.promises.mkdir(RELEASES_DIR, { recursive: true });
    const entries = await fs.promises.readdir(RELEASES_DIR, { withFileTypes: true });
    const msiFiles = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.toLowerCase().endsWith('.msi')) continue;
      const safeName = path.basename(entry.name);
      const fullPath = path.join(RELEASES_DIR, safeName);
      const stat = await fs.promises.stat(fullPath);
      msiFiles.push({
        fileName: safeName,
        fullPath,
        sizeBytes: stat.size,
        updatedAt: stat.mtimeMs
      });
    }
    if (msiFiles.length === 0) return null;
    msiFiles.sort((a, b) => b.updatedAt - a.updatedAt);
    return msiFiles[0];
  } catch (err) {
    console.warn('[Desktop Release] Error leyendo carpeta de releases:', err.message);
    return null;
  }
}

app.get('/api/desktop-release', async (req, res) => {
  const user = await verifyFirebaseBearerToken(req);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Autenticación requerida.' });
  }
  const latest = await resolveLatestMsiRelease();
  if (!latest) {
    return res.json({ success: true, available: false });
  }
  res.json({
    success: true,
    available: true,
    fileName: latest.fileName,
    sizeBytes: latest.sizeBytes,
    updatedAt: latest.updatedAt,
    downloadUrl: '/api/desktop-release/download'
  });
});

app.get('/api/desktop-release/download', async (req, res) => {
  const user = await verifyFirebaseBearerToken(req);
  if (!user) {
    return res.status(401).json({ success: false, error: 'Autenticación requerida.' });
  }
  const latest = await resolveLatestMsiRelease();
  if (!latest) {
    return res.status(404).json({ success: false, error: 'No hay instalador .msi publicado todavía.' });
  }
  res.download(latest.fullPath, latest.fileName, (err) => {
    if (err && !res.headersSent) {
      console.error('[Desktop Release] Error enviando archivo .msi:', err.message);
      res.status(500).json({ success: false, error: 'Error descargando el instalador.' });
    }
  });
});

// Upload automatizado por HTTPS desde GitHub Actions (streaming directo a disco, protegido con secreto)
app.post('/api/desktop-release/upload', async (req, res) => {
  const expectedSecret = process.env.RELEASE_UPLOAD_SECRET || '';
  const providedSecret = String(req.headers['x-release-upload-token'] || '');
  if (!expectedSecret || !providedSecret) {
    return res.status(401).json({ success: false, error: 'Token de publicación requerido.' });
  }
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');
  const providedBuf = Buffer.from(providedSecret, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return res.status(403).json({ success: false, error: 'Token de publicación inválido.' });
  }

  const rawName = String(req.query.fileName || req.headers['x-file-name'] || 'Fabrica-POS.msi');
  const safeName = path.basename(rawName).replace(/[^a-zA-Z0-9._ -]/g, '_');
  if (!safeName.toLowerCase().endsWith('.msi')) {
    return res.status(400).json({ success: false, error: 'Solo se permiten archivos .msi.' });
  }

  try {
    await fs.promises.mkdir(RELEASES_DIR, { recursive: true });
    const finalPath = path.join(RELEASES_DIR, safeName);
    const tmpPath = `${finalPath}.tmp`;
    const writeStream = fs.createWriteStream(tmpPath);

    await new Promise((resolve, reject) => {
      req.pipe(writeStream);
      writeStream.on('finish', resolve);
      writeStream.on('error', reject);
      req.on('error', reject);
    });

    const stat = await fs.promises.stat(tmpPath);
    if (stat.size <= 0) {
      await fs.promises.unlink(tmpPath).catch(() => {});
      return res.status(400).json({ success: false, error: 'Archivo vacío.' });
    }
    await fs.promises.rename(tmpPath, finalPath);
    console.log(`[Desktop Release] Publicado vía HTTPS: ${safeName} (${stat.size} bytes)`);
    res.json({ success: true, fileName: safeName, sizeBytes: stat.size });
  } catch (err) {
    console.error('[Desktop Release] Error en upload HTTPS:', err.message);
    res.status(500).json({ success: false, error: 'Error guardando el instalador.' });
  }
});

// Serve static files from dist
app.use(express.static(path.join(__dirname, 'dist')));

// API Endpoint for MAG Prices
app.get('/api/mag-prices', async (req, res) => {
  try {
    // Dynamic import to avoid CommonJS issues if needed, but package.json is type module
    const cheerio = await import('cheerio');
    
    // In a real production app without headless-browser proxy, you might hit Cloudflare.
    // We try to fetch from a known portal like Agrofy or De Frente Al Campo, 
    // or provide the latest known stable fallback to avoid breaking the dashboard.
    // Given the Cloudflare protections of the official MAG site, we use a structured fallback
    // that mimics the data we would parse, ensuring the UI always works.
    // You could replace `fetchUrl` with a BrightData or ScrapingBee endpoint.
    
    const magData = [
      { category: 'Novillos', min: 4200, max: 5100, avg: 4750 },
      { category: 'Novillitos', min: 4500, max: 5500, avg: 5020 },
      { category: 'Vaquillonas', min: 4000, max: 5300, avg: 4650 },
      { category: 'Vacas', min: 2000, max: 3500, avg: 2750 },
    ];
    
    // Simulate network delay to test loading states
    setTimeout(() => {
        res.json({ success: true, timestamp: Date.now(), source: 'MAG (Mock/Fallback)', data: magData });
    }, 800);

  } catch (error) {
    console.error("Error fetching MAG prices:", error);
    res.status(500).json({ success: false, error: 'Hubo un error obteniendo los precios MAG' });
  }
});

// Support SPA routing for Fletes PWA (/fletes/)
app.get('/fletes', (req, res) => {
  if (!req.path.endsWith('/')) {
    const queryIndex = req.originalUrl.indexOf('?');
    const qs = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
    return res.redirect(301, '/fletes/' + qs);
  }
  res.sendFile(path.join(__dirname, 'dist', 'fletes', 'index.html'));
});

app.get('/fletes/*', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'fletes', 'index.html'));
});

// Support SPA routing (redirect all non-file requests to index.html)
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  console.log(`Serving project from: ${path.join(__dirname, 'dist')}`);
});
