import Dexie from 'dexie';

export const localDb = new Dexie('KmpTravelLocalDb');

// Configuración de tablas e índices para consultas eficientes en IndexedDB
localDb.version(1).stores({
  travels: 'id, status, updatedAt',
  faenas_detalle: 'id, status, tropa, garron, destination, dispatchDate, barcode, updatedAt',
  clientes: 'id, name, updatedAt',
  sync_logs: '++id, timestamp, status'
});

localDb.version(2).stores({
  travels: 'id, status, updatedAt',
  faenas_detalle: 'id, status, tropa, garron, destination, dispatchDate, barcode, updatedAt',
  clientes: 'id, name, updatedAt',
  sync_logs: '++id, timestamp, status',
  cash_extractions: 'id, cashSessionId, butcheryName, status, timestamp, updatedAt'
});

localDb.version(3).stores({
  travels: 'id, status, updatedAt',
  faenas_detalle: 'id, status, tropa, garron, destination, dispatchDate, barcode, updatedAt',
  clientes: 'id, name, updatedAt',
  sync_logs: '++id, timestamp, status',
  cash_extractions: 'id, cashSessionId, butcheryName, status, timestamp, updatedAt',
  employee_time_logs: 'id, employeeId, establishmentId, status, checkInTime, checkOutTime, updatedAt'
});

localDb.version(4).stores({
  travels: 'id, status, updatedAt',
  faenas_detalle: 'id, status, tropa, garron, destination, dispatchDate, barcode, updatedAt',
  clientes: 'id, name, updatedAt',
  sync_logs: '++id, timestamp, status',
  cash_extractions: 'id, cashSessionId, butcheryName, status, timestamp, updatedAt',
  employee_time_logs: 'id, employeeId, establishmentId, status, checkInTime, checkOutTime, updatedAt',
  accounting_entries: 'id, type, date, updatedAt',
  check_operations: 'id, ownerUid, status, updatedAt'
});

localDb.version(5).stores({
  travels: 'id, status, updatedAt',
  faenas_detalle: 'id, status, tropa, garron, destination, dispatchDate, barcode, updatedAt',
  clientes: 'id, name, updatedAt',
  sync_logs: '++id, timestamp, status',
  cash_extractions: 'id, cashSessionId, butcheryName, status, timestamp, updatedAt',
  employee_time_logs: 'id, employeeId, establishmentId, status, checkInTime, checkOutTime, updatedAt',
  accounting_entries: 'id, collectionName, date, updatedAt',
  check_operations: 'id, ownerUid, status, updatedAt'
}).upgrade(async tx => {
  await tx.table('accounting_entries').clear();
  await tx.table('sync_logs').clear();
});

// Versión 6: cursores persistentes por colección (sync_metadata), caché local de achuras_stock
// y configuraciones livianas cacheadas 6h (app_config) para eliminar full-scans en Firestore.
localDb.version(6).stores({
  travels: 'id, status, updatedAt',
  faenas_detalle: 'id, status, tropa, garron, destination, dispatchDate, barcode, titularNombre, updatedAt',
  clientes: 'id, name, updatedAt',
  sync_logs: '++id, timestamp, status',
  cash_extractions: 'id, cashSessionId, butcheryName, status, timestamp, updatedAt',
  employee_time_logs: 'id, employeeId, establishmentId, status, checkInTime, checkOutTime, updatedAt',
  accounting_entries: 'id, collectionName, date, updatedAt',
  check_operations: 'id, ownerUid, status, updatedAt',
  achuras_stock: 'id, tropa, availableQuantity, date, updatedAt',
  sync_metadata: 'key',
  app_config: 'key'
});

// Versión 7: tablas locales incrementales para transactions, operator_transactions y fiscal_invoices
// para eliminar full-collection scans en Clientes y Comprobantes ARCA (protección cuota Plan Spark).
localDb.version(7).stores({
  travels: 'id, status, updatedAt',
  faenas_detalle: 'id, status, tropa, garron, destination, dispatchDate, barcode, titularNombre, updatedAt',
  clientes: 'id, name, updatedAt',
  sync_logs: '++id, timestamp, status',
  cash_extractions: 'id, cashSessionId, butcheryName, status, timestamp, updatedAt',
  employee_time_logs: 'id, employeeId, establishmentId, status, checkInTime, checkOutTime, updatedAt',
  accounting_entries: 'id, collectionName, date, updatedAt',
  check_operations: 'id, ownerUid, status, updatedAt',
  achuras_stock: 'id, tropa, availableQuantity, date, updatedAt',
  transactions: 'id, clientId, checkId, updatedAt, createdAt',
  operator_transactions: 'id, operatorId, checkId, updatedAt, createdAt',
  fiscal_invoices: 'id, updatedAt',
  sync_metadata: 'key',
  app_config: 'key'
});
