/**
 * @file firebaseErrorFormatter.js
 * @description Clasifica y formatea errores de Firebase/Firestore en mensajes descriptivos
 * en español (incluyendo límites diarios del plan Spark, permisos, red, autenticación e índices).
 * Capa de dominio pura: sin dependencias de DOM ni del SDK de Firebase.
 */

const KNOWN_FIREBASE_PATTERNS = [
  /resource[-_ ]exhausted/i,
  /quota\s+exceeded/i,
  /daily\s+limit/i,
  /too\s+many\s+requests/i,
  /permission[-_ ]denied/i,
  /missing\s+or\s+insufficient\s+permissions/i,
  /unauthenticated/i,
  /\bauth\/[a-z0-9-]+/i,
  /failed[-_ ]precondition/i,
  /requires\s+an\s+index/i,
  /\bunavailable\b/i,
  /client\s+is\s+offline/i,
  /could\s+not\s+reach\s+cloud\s+firestore/i,
  /network[-_ ]request[-_ ]failed/i,
  /failed\s+to\s+fetch/i,
  /deadline[-_ ]exceeded/i,
  /timed?\s*out/i
];

/**
 * Determina si un texto contiene una firma conocida de error de Firebase/Firestore o red.
 * @param {string} text
 * @returns {boolean}
 */
function matchesKnownFirebasePattern(text) {
  if (!text) return false;
  return KNOWN_FIREBASE_PATTERNS.some((rx) => rx.test(text));
}

/**
 * Extrae prefijo contextual de mensajes concatenados del tipo "Error al cargar cheques: Missing or insufficient permissions."
 * cuando no se pasó un contexto explícito.
 * @param {string} rawMessage
 * @returns {{ inferredContext: string, detail: string }}
 */
function splitContextualMessage(rawMessage) {
  const str = String(rawMessage || '').trim();
  const sepIndex = str.indexOf(':');
  if (sepIndex > 0) {
    const prefix = str.slice(0, sepIndex).trim();
    const rest = str.slice(sepIndex + 1).trim();
    if (rest && matchesKnownFirebasePattern(rest) && !matchesKnownFirebasePattern(prefix)) {
      return { inferredContext: prefix, detail: rest };
    }
  }
  return { inferredContext: '', detail: str };
}

/**
 * Analiza un error (objeto Error/FirebaseError o mensaje en texto) y devuelve un diagnóstico estructurado.
 * Para errores de validación de negocio (no Firebase), preserva el mensaje original intacto.
 *
 * @param {Error|Object|string} errorOrMessage - Error capturado o mensaje de texto.
 * @param {string} [explicitContext=''] - Operación o módulo donde ocurrió el error (ej. "Error al cargar cheques").
 * @returns {{
 *   isFirebaseError: boolean,
 *   category: 'QUOTA_EXCEEDED'|'PERMISSION_OR_QUOTA'|'AUTH'|'INDEX_REQUIRED'|'OFFLINE'|'TIMEOUT'|'GENERIC',
 *   title: string,
 *   context: string,
 *   collection: string|null,
 *   summary: string,
 *   action: string,
 *   code: string,
 *   technicalDetail: string
 * }}
 */
export function describeFirebaseError(errorOrMessage, explicitContext = '') {
  const isObj = errorOrMessage && typeof errorOrMessage === 'object';
  const rawCode = isObj && errorOrMessage.code ? String(errorOrMessage.code).trim().toLowerCase() : '';
  const collection = isObj && errorOrMessage.firestoreCollection
    ? String(errorOrMessage.firestoreCollection).trim()
    : null;

  const rawMessage = isObj
    ? String(errorOrMessage.message || errorOrMessage.toString?.() || '').trim()
    : String(errorOrMessage || '').trim();

  const { inferredContext, detail } = splitContextualMessage(rawMessage);
  const context = String(explicitContext || inferredContext || '').trim();
  const combined = `${rawCode} ${detail || rawMessage}`.toLowerCase();

  // 1. Límite de cuota excedido explícito (Plan Spark / Firestore quota)
  if (
    rawCode === 'resource-exhausted' ||
    rawCode === 'quota-exceeded' ||
    /resource[-_ ]exhausted|quota\s+exceeded|daily\s+limit|too\s+many\s+requests/i.test(combined)
  ) {
    return {
      isFirebaseError: true,
      category: 'QUOTA_EXCEEDED',
      title: 'Límite diario de lecturas/escrituras de Firebase excedido (Plan Spark)',
      context,
      collection,
      summary:
        'Se alcanzó el tope diario gratuito de operaciones en Cloud Firestore (Plan Spark: 50.000 lecturas y 20.000 escrituras por día). Mientras la cuota esté agotada, Firebase bloquea nuevas consultas a la nube.',
      action:
        'Esperá al reinicio automático diario de cuota (00:00 PST, aprox. 04:00–05:00 hs Argentina) o actualizá el proyecto al plan Blaze en Firebase Console → Uso y facturación. Los módulos con caché local (IndexedDB) pueden seguir consultándose con los últimos datos sincronizados.',
      code: rawCode || 'resource-exhausted',
      technicalDetail: detail || rawMessage
    };
  }

  // 2. Permisos insuficientes o bloqueo por cuota Spark agotada
  if (
    rawCode === 'permission-denied' ||
    /permission[-_ ]denied|missing\s+or\s+insufficient\s+permissions/i.test(combined)
  ) {
    const collectionHint = collection ? ` sobre la colección "${collection}"` : '';
    return {
      isFirebaseError: true,
      category: 'PERMISSION_OR_QUOTA',
      title: 'Acceso bloqueado por Firestore (Cuota Spark excedida o permisos insuficientes)',
      context,
      collection,
      summary:
        `Firebase Firestore rechazó la operación${collectionHint} ("Missing or insufficient permissions"). En el plan gratuito Spark esto ocurre frecuentemente cuando se excede el límite diario de 50.000 lecturas, o cuando las reglas de seguridad (firestore.rules) no habilitan la colección o tu sesión no tiene permisos.`,
      action:
        'Verificá el consumo diario en Firebase Console → Firestore → Uso (el cupo Spark se restablece a las 00:00 PST / ~04:00–05:00 hs AR). Si la cuota no está llena, revisá las reglas desplegadas en Firestore o cerrá y volvé a iniciar sesión.',
      code: rawCode || 'permission-denied',
      technicalDetail: detail || rawMessage
    };
  }

  // 3. Sesión expirada / no autenticado
  if (
    rawCode === 'unauthenticated' ||
    rawCode.startsWith('auth/') ||
    /unauthenticated|\bauth\/[a-z0-9-]+/i.test(combined)
  ) {
    return {
      isFirebaseError: true,
      category: 'AUTH',
      title: 'Sesión de usuario expirada o no autenticada',
      context,
      collection,
      summary:
        'Firebase rechazó la solicitud porque tu sesión no está activa o las credenciales de autenticación caducaron.',
      action:
        'Cerrá sesión desde el menú superior y volvé a ingresar con tu cuenta de Google para renovar el token de acceso.',
      code: rawCode || 'unauthenticated',
      technicalDetail: detail || rawMessage
    };
  }

  // 4. Índice compuesto faltante en Firestore
  if (
    rawCode === 'failed-precondition' ||
    /requires\s+an\s+index|failed[-_ ]precondition/i.test(combined)
  ) {
    return {
      isFirebaseError: true,
      category: 'INDEX_REQUIRED',
      title: 'Índice compuesto de Firestore requerido',
      context,
      collection,
      summary:
        'La consulta realizada en Firestore requiere un índice compuesto que todavía no fue creado o aún se está construyendo.',
      action:
        'Abrí la consola del navegador (F12) para ver el enlace directo de creación automática de índice provisto por Firebase o revisá Firestore → Índices.',
      code: rawCode || 'failed-precondition',
      technicalDetail: detail || rawMessage
    };
  }

  // 5. Sin conexión / servicio no disponible
  if (
    rawCode === 'unavailable' ||
    /unavailable|client\s+is\s+offline|could\s+not\s+reach\s+cloud\s+firestore|network[-_ ]request[-_ ]failed|failed\s+to\s+fetch/i.test(combined)
  ) {
    return {
      isFirebaseError: true,
      category: 'OFFLINE',
      title: 'Sin conexión con Firebase Firestore',
      context,
      collection,
      summary:
        'No se pudo contactar a los servidores de Firebase porque el equipo está sin conexión a internet o el servicio no responde temporalmente.',
      action:
        'Verificá tu conexión a internet y presioná Reintentar. Mientras tanto podés operar en los módulos con caché local.',
      code: rawCode || 'unavailable',
      technicalDetail: detail || rawMessage
    };
  }

  // 6. Timeout
  if (
    rawCode === 'deadline-exceeded' ||
    /deadline[-_ ]exceeded|timed?\s*out/i.test(combined)
  ) {
    return {
      isFirebaseError: true,
      category: 'TIMEOUT',
      title: 'Tiempo de espera agotado al consultar Firebase',
      context,
      collection,
      summary:
        'La operación con Firestore superó el tiempo máximo de respuesta permitido.',
      action:
        'Reintentá en unos segundos o verificá la estabilidad de tu conexión.',
      code: rawCode || 'deadline-exceeded',
      technicalDetail: detail || rawMessage
    };
  }

  // 7. Error genérico / validación de negocio (no modificar texto)
  return {
    isFirebaseError: false,
    category: 'GENERIC',
    title: 'Error',
    context,
    collection,
    summary: rawMessage || 'Ocurrió un error inesperado.',
    action: '',
    code: rawCode,
    technicalDetail: ''
  };
}

/**
 * Formatea un error en una cadena compacta y descriptiva ideal para Toasts y logs de sincronización.
 *
 * @param {Error|Object|string} errorOrMessage
 * @param {string} [context='']
 * @returns {string}
 */
export function formatCompactFirebaseError(errorOrMessage, context = '') {
  const info = describeFirebaseError(errorOrMessage, context);
  if (!info.isFirebaseError) {
    if (context && !info.summary.startsWith(context)) {
      return `${context}: ${info.summary}`;
    }
    return info.summary;
  }

  const parts = [];
  if (info.context) {
    parts.push(`${info.context}:`);
  }
  const collTag = info.collection ? ` [colección: ${info.collection}]` : '';
  parts.push(`${info.title}${collTag}.`);
  parts.push(info.summary);
  if (info.action) {
    parts.push(info.action);
  }
  if (info.code) {
    parts.push(`(Código: ${info.code})`);
  }
  return parts.join(' ');
}

/**
 * Indica si el error corresponde a agotamiento de cuota Spark o bloqueo de permisos de Firestore.
 * @param {Error|Object|string} errorOrMessage
 * @returns {boolean}
 */
export function isFirebaseQuotaOrPermissionError(errorOrMessage) {
  const { category } = describeFirebaseError(errorOrMessage);
  return category === 'QUOTA_EXCEEDED' || category === 'PERMISSION_OR_QUOTA';
}
