/**
 * @file FiscalInvoiceApi.js
 * @description Servicio API para consultar comprobantes fiscales de ARCA ('fiscal_invoices') y sintetizar ventas locales de 'transactions' (excluyendo operaciones financieras de cheques).
 * @module adapters/api/FiscalInvoiceApi
 */
import * as clientApi from './ClientApi.js';
import { localDb } from '../../frameworks/db/localDb.js';
import { SyncService } from '../../frameworks/services/SyncService.js';
import { _getCached, _setCached, TTL_5MIN } from './common.js';

const FISCAL_INVOICES_CACHE_KEY = 'fiscal_invoices_all';

/**
 * Obtiene comprobantes fiscales y ventas exclusivas usando caché incremental Local-First en IndexedDB.
 * Excluye operaciones de cartera de cheques o asientos financieros de pago.
 * @param {Object} db - Instancia de Firestore.
 * @returns {Promise<Array<Object>>} Lista unificada de comprobantes de ventas.
 */
export async function fetchFiscalInvoices(db) {
  const cached = _getCached(FISCAL_INVOICES_CACHE_KEY);
  if (cached) return cached;

  const resultInvoices = [];
  const invoiceIds = new Set();

  // Sincronización delta incremental en paralelo (0 lecturas si están frescas en caché)
  const [localInvoices, clients, rawTxs] = await Promise.all([
    (async () => {
      try {
        await SyncService.syncFiscalInvoices({ force: false });
      } catch (err) {
        console.warn('[FiscalInvoiceApi] Nota: No se pudo sincronizar fiscal_invoices de Firestore:', err.message);
      }
      try {
        return await localDb.fiscal_invoices.toArray();
      } catch {
        return [];
      }
    })(),
    clientApi.fetchClients(db).catch(e => {
      console.warn('[FiscalInvoiceApi] Error al obtener clientes:', e.message);
      return [];
    }),
    clientApi.fetchAllTransactions(db).catch(errTx => {
      console.warn('[FiscalInvoiceApi] Error al sintetizar comprobantes desde transactions:', errTx.message);
      return [];
    })
  ]);

  // 1. Procesar colección local 'fiscal_invoices' (Solo Comprobantes ARCA)
  if (Array.isArray(localInvoices)) {
    localInvoices.forEach(inv => {
      const id = inv.id;
      if (!id) return;
      invoiceIds.add(id);
      resultInvoices.push(inv);
    });
  }

  // 2. Mapear clientes para resolver nombres de receptores
  const clientsMap = clients.reduce((acc, c) => {
    if (c && c.id) acc[c.id] = c;
    return acc;
  }, {});

  // 3. Procesar transacciones de ventas ('transactions'), EXCLUYENDO operaciones de cheques y cobros
  try {
    rawTxs.forEach((tx, idx) => {
      const concept = String(tx.concept || tx.description || tx.type || '').toUpperCase();
      const amount = Math.abs(Number(tx.amount || tx.total || 0));
      if (amount === 0) return;

      // EXCLUSIÓN ESTRICTA: Ignorar transacciones asociadas a Gestión de Cheques o Medios de Pago
      if (
        tx.checkId || 
        tx.checkSide || 
        concept.includes('CHEQUE') || 
        concept.includes('COBRO CHEQUE') || 
        concept.includes('ENTREGA CHEQUE') || 
        tx.type === 'PAYMENT'
      ) {
        return;
      }

      // Identificar si la transacción representa una venta o nota de ajuste
      const isDebt = tx.type === 'DEBT' || concept.includes('VENTA') || concept.includes('DESPACHO') || concept.includes('FACTURA') || concept.includes('SALE_') || concept.includes('RETAIL_');
      const isNC = tx.type === 'CREDIT_NOTE' || concept.includes('NOTA DE CRÉDITO') || concept.includes('NC');
      const isND = tx.type === 'DEBIT_NOTE' || concept.includes('NOTA DE DÉBITO') || concept.includes('ND');

      if (!isDebt && !isNC && !isND) return;

      const txId = `TX_${tx.id || idx}`;
      if (invoiceIds.has(txId)) return;

      // Determinar cliente
      const clientObj = clientsMap[tx.entityId || tx.clientId || tx.customerId];
      const nombreReceptor = tx.nombreReceptor || tx.clientName || (clientObj ? clientObj.name : null) || tx.consumerName || 'Consumidor Final';
      const nroDocReceptor = tx.nroDocReceptor || (clientObj ? (clientObj.cuit || clientObj.dni) : 0) || 0;

      // Determinar tipo comprobante ARCA
      let cbteTipo = 6; // Factura B por defecto
      if (isNC) {
        cbteTipo = (clientObj && clientObj.cuit) ? 3 : 8;
      } else if (isND) {
        cbteTipo = (clientObj && clientObj.cuit) ? 2 : 7;
      } else if (clientObj && clientObj.cuit) {
        cbteTipo = 1;
      }

      // Determinar si tiene un número correlativo o si es un ID timestamp (No Fiscal)
      let nro = tx.numeroComprobante || tx.nro;
      if (!nro) {
        const matchNro = concept.match(/(?:N°|NRO|#)\s*([0-9]{1,8})\b/i);
        if (matchNro && matchNro[1]) {
          nro = parseInt(matchNro[1], 10);
        } else {
          const rawId = String(tx.id || '').replace(/[^0-9]/g, '');
          nro = rawId.length >= 8 ? rawId : `${Date.now()}${idx}`;
        }
      }

      const dateMs = tx.date || tx.createdAt || tx.timestamp || Date.now();
      const dateIso = new Date(dateMs).toISOString().substring(0, 10).replace(/-/g, '');

      const neto = Math.round((amount / 1.21) * 100) / 100;
      const iva = Math.round((amount - neto) * 100) / 100;

      resultInvoices.push({
        id: txId,
        saleId: tx.saleId || (concept.includes('SALE_') ? 'SALE_' + concept.split('SALE_')[1].split(' ')[0] : `SALE_${tx.id}`),
        tipoComprobante: tx.tipoComprobante || cbteTipo,
        puntoVenta: tx.puntoVenta || 1,
        numeroComprobante: nro,
        fechaEmision: tx.fechaEmision || dateIso,
        concepto: 1,
        tipoDocReceptor: nroDocReceptor ? 80 : 99,
        nroDocReceptor: nroDocReceptor,
        nombreReceptor: nombreReceptor,
        importeTotal: amount,
        importeNetoGravado: tx.importeNetoGravado || neto,
        importeIva: tx.importeIva || iva,
        cae: tx.cae || null,
        caeVencimiento: tx.caeVencimiento || null,
        storeId: tx.storeId || 'Sucursal Centro',
        updatedAt: dateMs,
        items: tx.items || [
          {
            id: `ITEM_${tx.id}`,
            codigo: 'PROD-01',
            descripcion: concept || 'Despacho de Mercadería',
            cantidad: tx.weight || 1,
            unidadMedida: tx.weight ? 7 : 1,
            precioUnitario: tx.pricePerKg || amount,
            subtotal: amount,
            codigoIva: 5,
            importeIva: iva
          }
        ],
        vats: [
          {
            codigoIva: 5,
            baseImponible: neto,
            importeIva: iva
          }
        ]
      });
    });
  } catch (errTx) {
    console.warn('[FiscalInvoiceApi] Error al sintetizar comprobantes desde transactions:', errTx.message);
  }

  const sorted = resultInvoices.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  _setCached(FISCAL_INVOICES_CACHE_KEY, sorted, TTL_5MIN);
  return sorted;
}
