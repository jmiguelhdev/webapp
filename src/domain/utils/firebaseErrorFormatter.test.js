import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeFirebaseError,
  formatCompactFirebaseError,
  isFirebaseQuotaOrPermissionError
} from './firebaseErrorFormatter.js';

test('describeFirebaseError detects explicit Spark quota exceeded (resource-exhausted)', () => {
  const err = new Error('Quota exceeded.');
  err.code = 'resource-exhausted';
  err.firestoreCollection = 'check_operators';

  const info = describeFirebaseError(err, 'Error al cargar cheques');
  assert.equal(info.isFirebaseError, true);
  assert.equal(info.category, 'QUOTA_EXCEEDED');
  assert.equal(info.code, 'resource-exhausted');
  assert.equal(info.collection, 'check_operators');
  assert.equal(info.context, 'Error al cargar cheques');
  assert.match(info.title, /Plan Spark/i);
  assert.match(info.summary, /50\.000 lecturas/i);
  assert.equal(isFirebaseQuotaOrPermissionError(err), true);
});

test('describeFirebaseError parses concatenated string "Error al cargar cheques: Missing or insufficient permissions."', () => {
  const info = describeFirebaseError('Error al cargar cheques: Missing or insufficient permissions.');
  assert.equal(info.isFirebaseError, true);
  assert.equal(info.category, 'PERMISSION_OR_QUOTA');
  assert.equal(info.context, 'Error al cargar cheques');
  assert.equal(info.code, 'permission-denied');
  assert.equal(info.technicalDetail, 'Missing or insufficient permissions.');
  assert.match(info.title, /Spark|permisos/i);
  assert.match(info.summary, /50\.000 lecturas/i);
  assert.equal(isFirebaseQuotaOrPermissionError('Error al cargar cheques: Missing or insufficient permissions.'), true);
});

test('describeFirebaseError includes firestoreCollection in permission-denied summary', () => {
  const err = new Error('Missing or insufficient permissions.');
  err.code = 'permission-denied';
  err.firestoreCollection = 'check_operators';

  const info = describeFirebaseError(err, 'Error al cargar operadores');
  assert.equal(info.collection, 'check_operators');
  assert.match(info.summary, /check_operators/);
});

test('describeFirebaseError classifies offline, auth, index, and timeout errors', () => {
  assert.equal(
    describeFirebaseError('Failed to get document because the client is offline.').category,
    'OFFLINE'
  );
  assert.equal(
    describeFirebaseError({ code: 'unauthenticated', message: 'User not signed in' }).category,
    'AUTH'
  );
  assert.equal(
    describeFirebaseError('The query requires an index.').category,
    'INDEX_REQUIRED'
  );
  assert.equal(
    describeFirebaseError({ code: 'deadline-exceeded', message: 'Deadline exceeded' }).category,
    'TIMEOUT'
  );
});

test('describeFirebaseError leaves business/validation messages untouched', () => {
  const msg = 'No hay cheques en el rango seleccionado para exportar.';
  const info = describeFirebaseError(msg);
  assert.equal(info.isFirebaseError, false);
  assert.equal(info.category, 'GENERIC');
  assert.equal(info.summary, msg);
  assert.equal(formatCompactFirebaseError(msg), msg);
  assert.equal(isFirebaseQuotaOrPermissionError(msg), false);
});

test('formatCompactFirebaseError builds concise descriptive message for toasts and logs', () => {
  const err = new Error('Missing or insufficient permissions.');
  err.code = 'permission-denied';
  err.firestoreCollection = 'check_operators';

  const formatted = formatCompactFirebaseError(err, 'Operadores de cheques');
  assert.match(formatted, /Operadores de cheques:/);
  assert.match(formatted, /\[colección: check_operators\]/);
  assert.match(formatted, /Spark/i);
  assert.match(formatted, /\(Código: permission-denied\)/);
});
