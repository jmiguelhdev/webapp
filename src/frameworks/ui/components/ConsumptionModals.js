import { el } from '../../../frameworks/utils/dom.js';
import { escapeHtml } from './DashboardSalidasSection.js';
import {
  DEFAULT_MARK_CONSUMED_REASON,
  getCarcassStatusMeta,
  isDispatchedLikeStatus
} from '../../../domain/utils/faenaSyncHelpers.js';

/**
 * Reproduce pitidos agradables o de advertencia utilizando la API Web Audio de forma nativa.
 * 
 * @param {string} type - Tipo de sonido a emitir ('success' o 'error').
 */
const playSound = (type) => {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    
    gain.gain.setValueAtTime(0, audioCtx.currentTime);
    gain.gain.linearRampToValueAtTime(0.1, audioCtx.currentTime + 0.01);

    if (type === 'success') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, audioCtx.currentTime); 
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.4);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.4);
    } else {
      osc.type = 'square';
      osc.frequency.setValueAtTime(220, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.1);
      
      const osc2 = audioCtx.createOscillator();
      const gain2 = audioCtx.createGain();
      osc2.connect(gain2);
      gain2.connect(audioCtx.destination);
      
      osc2.type = 'square';
      osc2.frequency.setValueAtTime(220, audioCtx.currentTime + 0.15);
      gain2.gain.setValueAtTime(0.1, audioCtx.currentTime + 0.15);
      osc2.start(audioCtx.currentTime + 0.15);
      osc2.stop(audioCtx.currentTime + 0.25);
    }
  } catch (e) {
    console.warn("Audio feedback failed:", e);
  }
};

/**
 * Abre la interfaz flotante de escáner en tiempo real mediante la cámara del dispositivo móvil.
 * Realiza un bucle asíncrono capturando frames de video, procesándolos mediante la librería OCR Tesseract.js,
 * y validando números de tropa y garrón contra los elementos disponibles en stock.
 *
 * @param {Array<Object>} stockItems - Lista de ítems colgados disponibles para comprobar.
 * @param {Function} onFound - Callback disparado al obtener una coincidencia exacta de tropa y garrón.
 */
export function openScannerModal(stockItems, onFound) {
  const overlay = el('div', { classes: ['modal-overlay'], style: 'position: fixed; inset: 0; z-index: 9999; background: rgba(0,0,0,0.85); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 1rem; overflow-y: auto;' });
  const modal = el('div', { classes: ['modal'], style: 'background: var(--modal-bg, #16171d); max-width: 450px; width: 100%; max-height: calc(100vh - 3rem); overflow-y: auto; padding: 1.75rem; position: relative; display: flex; flex-direction: column; align-items: center; border-radius: 20px; border: 1px solid var(--border); box-shadow: 0 20px 50px rgba(0,0,0,0.6); margin: auto;' });
  
  modal.innerHTML = `
    <h3 style="margin-top: 0; margin-bottom: 1rem; text-align: center; color: white;">📷 Escáner Automático</h3>
    <div style="position: relative; width: 100%; border-radius: 12px; overflow: hidden; background: #000;">
      <video id="scanner-video" style="width: 100%; display: block; max-height: 50vh; object-fit: cover;" autoplay playsinline></video>
      <div id="scanner-reticle" style="position: absolute; inset: 0; border: 2px dashed rgba(255,255,255,0.3); margin: 20%; pointer-events: none; border-radius: 8px;"></div>
    </div>
    <canvas id="scanner-canvas" style="display: none;"></canvas>
    
    <div id="scanner-status" style="margin-top: 1rem; text-align: center; color: var(--text-muted); font-size: 0.95rem; min-height: 2.5em; background: rgba(255,255,255,0.05); padding: 0.5rem; border-radius: 8px; width: 100%;">
      Iniciando cámara...
    </div>
    
    <div style="margin-top: 1.5rem; display: flex; gap: 1rem; width: 100%;">
      <button id="scanner-cancel" class="btn-outline" style="flex: 1; padding: 0.8rem;">Cerrar Escáner</button>
    </div>
  `;
  
  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  const video = modal.querySelector('#scanner-video');
  const canvas = modal.querySelector('#scanner-canvas');
  const status = modal.querySelector('#scanner-status');
  const cancelBtn = modal.querySelector('#scanner-cancel');

  let stream = null;
  let loopTimeout = null;
  let isProcessing = false;
  let isClosed = false;

  const startCamera = async () => {
    try {
      status.textContent = 'Buscando cámara trasera...';
      stream = await navigator.mediaDevices.getUserMedia({ 
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } 
      });
      video.srcObject = stream;
      status.textContent = '🤖 Escaneo Automático Activo';
      loopTimeout = setTimeout(internalScan, 2000);
    } catch (e) {
      status.textContent = '❌ Error de cámara. Asegúrese de dar permisos.';
      status.style.color = '#ef4444';
    }
  };

  const stopCamera = () => {
    isClosed = true;
    if (loopTimeout) clearTimeout(loopTimeout);
    if (stream) {
      stream.getTracks().forEach(t => t.stop());
    }
  };

  const close = () => {
    stopCamera();
    overlay.remove();
  };

  cancelBtn.onclick = close;

  const internalScan = async () => {
    if (isProcessing || isClosed) return;
    
    isProcessing = true;
    status.textContent = '🔍 Escaneando...';
    status.style.color = 'var(--text-muted)';
    
    try {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      
      if (!window.Tesseract) throw new Error("Tesseract no cargado");

      const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
      const result = await window.Tesseract.recognize(dataUrl, 'spa');
      
      const text = result.data.text;
      const numbers = (text.match(/\d+/g) || []).map(Number);
      
      console.log("OCR Match Candidates:", numbers);

      if (numbers.length < 2) {
        throw new Error("No se detectan suficientes datos. Acérquese más.");
      }
      
      const foundItem = stockItems.find(item => {
        const t = parseInt(item.tropa, 10);
        const g = parseInt(item.garron, 10);
        return numbers.includes(t) && numbers.includes(g);
      });
      
      if (foundItem) {
        playSound('success');
        status.textContent = `✅ ENCONTRADO: Tr. ${foundItem.tropa} - G. ${foundItem.garron}`;
        status.style.color = '#10b981';
        
        setTimeout(() => {
          onFound(foundItem.id);
          close();
        }, 1200);
      } else {
        throw new Error("Sin coincidencia en stock. Reintentando...");
      }
      
    } catch (e) {
      if (e.message.includes('Sin coincidencia')) {
         playSound('error');
      }
      
      status.textContent = `⏳ ${e.message}`;
      if (!isClosed) {
        loopTimeout = setTimeout(internalScan, 1500);
      }
    } finally {
      isProcessing = false;
    }
  };

  startCamera();
}

/**
 * Abre un modal para editar la categoría de un garrón y solicitar un comentario obligatorio.
 */
export function openEditCategoryModal(item, onSave) {
  const overlay = el('div', { 
    classes: ['modal-overlay'], 
    style: 'position: fixed; inset: 0; z-index: 9999; background: rgba(0,0,0,0.85); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 1rem; overflow-y: auto;' 
  });
  const modal = el('div', { 
    classes: ['modal'], 
    style: 'background: var(--modal-bg, #16171d); max-width: 450px; width: 100%; max-height: calc(100vh - 3rem); overflow-y: auto; padding: 2rem; position: relative; border: 1px solid var(--border); border-radius: 20px; box-shadow: 0 20px 50px rgba(0,0,0,0.6); margin: auto;' 
  });

  const currentCategory = item.standardizedCategory || item.category || 'OTRO';
  const categories = ['NOVILLO', 'VACA', 'VAQUILLONA', 'TORO', 'OTRO'];

  modal.innerHTML = `
    <h3 style="margin-top: 0; margin-bottom: 1.5rem; color: var(--primary);">Editar Categoría - Garrón #${item.garron}</h3>
    <div style="margin-bottom: 1.25rem;">
      <label style="display: block; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.5rem;">Categoría Actual</label>
      <div style="font-weight: 600; font-size: 1.1rem; color: var(--text-main);">${currentCategory}</div>
    </div>
    <div style="margin-bottom: 1.25rem;">
      <label for="new-cat-select" style="display: block; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.5rem;">Nueva Categoría</label>
      <select id="new-cat-select" style="width: 100%; padding: 0.75rem; border-radius: 8px; border: 1px solid var(--border); background: rgba(255,255,255,0.05); color: var(--text-main); font-size: 1rem; font-weight: 500;">
        ${categories.map(cat => `<option value="${cat}" ${cat === currentCategory ? 'selected' : ''}>${cat}</option>`).join('')}
      </select>
    </div>
    <div style="margin-bottom: 1.5rem;">
      <label for="cat-comment-input" style="display: block; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.5rem;">Comentario / Motivo del Cambio</label>
      <textarea id="cat-comment-input" placeholder="Ej. Se corrigió porque figuraba Novillo en lugar de Vaquillona..." style="width: 100%; height: 100px; padding: 0.75rem; border-radius: 8px; border: 1px solid var(--border); background: rgba(255,255,255,0.05); color: var(--text-main); font-size: 0.95rem; resize: none; box-sizing: border-box;"></textarea>
    </div>
    <div style="display: flex; gap: 1rem; justify-content: flex-end;">
      <button id="cat-cancel-btn" class="btn btn-secondary" style="padding: 0.6rem 1.2rem; border-radius: 8px; cursor: pointer;">Cancelar</button>
      <button id="cat-save-btn" class="btn btn-primary" style="padding: 0.6rem 1.2rem; border-radius: 8px; background: var(--primary); color: var(--on-primary); border: none; cursor: pointer; font-weight: 600;">Guardar</button>
    </div>
  `;

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  const select = modal.querySelector('#new-cat-select');
  const commentInput = modal.querySelector('#cat-comment-input');
  const cancelBtn = modal.querySelector('#cat-cancel-btn');
  const saveBtn = modal.querySelector('#cat-save-btn');

  cancelBtn.onclick = () => {
    document.body.removeChild(overlay);
  };

  saveBtn.onclick = () => {
    const newCategory = select.value;
    const comment = commentInput.value.trim();
    if (!comment) {
      alert("Por favor, ingrese un comentario o motivo para registrar el cambio.");
      return;
    }
    onSave(newCategory, comment);
    document.body.removeChild(overlay);
  };
}

/**
 * Muestra un modal con la línea de tiempo del historial de movimientos del garrón.
 */
export function showMovementsHistoryModal(item) {
  const overlay = el('div', { 
    classes: ['modal-overlay'], 
    style: 'position: fixed; inset: 0; z-index: 9999; background: rgba(0,0,0,0.85); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 1rem; overflow-y: auto;' 
  });
  const modal = el('div', { 
    classes: ['modal'], 
    style: 'background: var(--modal-bg, #16171d); max-width: 550px; width: 100%; max-height: calc(100vh - 3rem); overflow-y: auto; display: flex; flex-direction: column; padding: 2rem; position: relative; border: 1px solid var(--border); border-radius: 20px; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.7); margin: auto;' 
  });

  const events = [];

  // 1. Ingreso a Frigorífico (si no viene ya explícito en movements)
  const hasIngresoEvent = (item.movements || []).some(m => m.type === 'INGRESO_FAENA');
  if (!hasIngresoEvent) {
    const entryDate = item.createdAt ? new Date(item.createdAt) : null;
    events.push({
      title: '🟢 Ingreso a Frigorífico',
      desc: `Tropa: ${item.tropa} | Garrón: #${item.garron} | Categoría: ${item.standardizedCategory || item.category} | Peso: ${item.kg.toFixed(1)} kg`,
      date: entryDate ? entryDate.getTime() : (item.pdfDate ? new Date(item.pdfDate + 'T12:00:00').getTime() : 0),
      dateStr: item.pdfDate || (entryDate ? entryDate.toLocaleDateString() : 'N/A')
    });
  }

  // 2. Movimientos de Cámara, Despacho, Tipificación, Borradores y Consumo Histórico
  (item.movements || []).forEach(m => {
    const movTs = Number(m.date || m.timestamp || 0);
    const movDateStr = movTs > 0 ? new Date(movTs).toLocaleString() : 'N/A';

    if (m.type === 'DESTINATION') {
      events.push({
        title: '🔄 Reasignación de Destino',
        desc: `Destino cambiado de <strong>"${escapeHtml(m.from)}"</strong> a <strong>"${escapeHtml(m.to)}"</strong><br>Precio: $${m.price}/kg | Total: $${(item.kg * m.price).toLocaleString(undefined, { maximumFractionDigits: 0 })}`,
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'DISPATCH' || m.type === 'CONFIRMACION_DESPACHO') {
      const priceText = m.price ? `<br>Precio: $${m.price}/kg | Total: $${(item.kg * m.price).toLocaleString(undefined, { maximumFractionDigits: 0 })}` : '';
      events.push({
        title: '🚚 Salida / Despacho',
        desc: `Despachado a <strong>"${escapeHtml(m.to || item.destination || 'Destino')}"</strong>${priceText}`,
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'CONSUMO_HISTORICO') {
      events.push({
        title: '✅ Consumo Histórico (Sin Despacho)',
        desc: escapeHtml(m.description || 'Marcada como consumida sin despacho ni impacto en cuenta corriente.'),
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'RECEPCION_SUCURSAL') {
      events.push({
        title: '🏪 Recepción en Sucursal',
        desc: escapeHtml(m.description || `Recibida en sucursal "${m.destination || m.to || item.destinationButcheryName || item.destination || ''}".`),
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'DESPOSTE') {
      events.push({
        title: '🔪 Desposte / Transformación',
        desc: escapeHtml(m.description || 'Media res transformada / despostada.'),
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'DECOMISO') {
      events.push({
        title: '⛔ Decomiso',
        desc: escapeHtml(m.description || 'Media res decomisada.'),
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'TIPIFICACION') {
      events.push({
        title: '🏷️ Tipificación de Categoría',
        desc: escapeHtml(m.description || `Categoría actualizada a "${m.to || item.standardizedCategory || ''}"`),
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'PREPARACION_BORRADOR') {
      events.push({
        title: '📋 Preparación de Despacho',
        desc: escapeHtml(m.description || `Asignada a borrador de despacho para "${m.to || item.destination || ''}"`),
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'ANULACION_DESPACHO' || m.type === 'REVERSION_DESPACHO') {
      events.push({
        title: '↩️ Anulación de Despacho',
        desc: escapeHtml(m.description || 'Despacho anulado. Restituida a stock disponible.'),
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'EDICION_DESPACHO') {
      events.push({
        title: '✏️ Edición de Despacho',
        desc: escapeHtml(m.description || 'Despacho modificado.'),
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'CANCELACION_BORRADOR') {
      events.push({
        title: '❌ Cancelación de Borrador',
        desc: escapeHtml(m.description || 'Retirada del borrador de despacho. Vuelve a stock disponible.'),
        date: movTs,
        dateStr: movDateStr
      });
    } else if (m.type === 'INGRESO_FAENA') {
      events.push({
        title: '🟢 Ingreso a Frigorífico',
        desc: escapeHtml(m.description || `Tropa: ${item.tropa} | Garrón: #${item.garron} | Categoría: ${item.standardizedCategory || item.category} | Peso: ${item.kg.toFixed(1)} kg`),
        date: movTs,
        dateStr: movDateStr
      });
    } else {
      events.push({
        title: '❄️ Movimiento de Cámara',
        desc: `Trasladado de <strong>"${escapeHtml(m.from || 'Sin Asignar')}"</strong> a <strong>"${escapeHtml(m.to || 'Cámara')}"</strong>`,
        date: movTs,
        dateStr: movDateStr
      });
    }
  });

  // Retrocompatibilidad
  const hasDispatchEvent = (item.movements || []).some(m => m.type === 'DISPATCH' || m.type === 'DESTINATION' || m.type === 'CONFIRMACION_DESPACHO');
  if (isDispatchedLikeStatus(item.status) && !hasDispatchEvent) {
    events.push({
      title: '🚚 Salida / Despacho (Original)',
      desc: `Despachado a <strong>"${escapeHtml(item.destination || 'Sin Destino')}"</strong>`,
      date: item.dispatchDate || Date.now(),
      dateStr: item.dispatchDate ? new Date(item.dispatchDate).toLocaleString() : 'N/A'
    });
  }

  events.sort((a, b) => a.date - b.date);

  const categoryDisplay = item.standardizedCategory || item.category || 'OTRO';
  const statusMeta = getCarcassStatusMeta(item.status);
  modal.innerHTML = `
    <h3 style="margin-top: 0; margin-bottom: 1rem; color: var(--primary); display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
      🕒 Historial de Movimientos - Garrón #${escapeHtml(item.garron)} <span style="font-size: 0.9rem; padding: 0.2rem 0.6rem; border-radius: 12px; background: rgba(239, 68, 68, 0.15); color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.3); font-weight: 700; margin-left: 0.5rem;">${escapeHtml(categoryDisplay)}</span>
    </h3>
    <div style="background: rgba(255,255,255,0.03); border: 1px solid var(--border); padding: 0.75rem 1rem; border-radius: 10px; margin-bottom: 1.25rem; font-size: 0.85rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.5rem;">
      <div><strong>Tropa:</strong> ${escapeHtml(item.tropa)}</div>
      <div><strong>Kilos:</strong> ${(Number(item.kg) || 0).toFixed(1)} kg</div>
      <div><strong>Estado:</strong> <span style="padding: 0.15rem 0.5rem; border-radius: 999px; background: ${statusMeta.bg}; color: ${statusMeta.color}; font-weight: 700;">${escapeHtml(statusMeta.label)}</span></div>
    </div>
    <div style="flex: 1; overflow-y: auto; padding-right: 0.5rem; margin-bottom: 1.5rem;">
      <div class="timeline-container" style="position: relative; padding-left: 24px; border-left: 2px solid var(--border); margin-left: 8px;">
        ${events.map((e, index) => `
          <div class="timeline-item" style="position: relative; margin-bottom: 1.5rem;">
            <div style="position: absolute; left: -31px; top: 4px; width: 12px; height: 12px; border-radius: 50%; background: ${index === events.length - 1 ? 'var(--primary)' : 'var(--border)'}; border: 3px solid var(--modal-bg, #16171d);"></div>
            <div style="font-size: 0.8rem; color: var(--text-muted); font-weight: 500; margin-bottom: 0.25rem;">${e.dateStr}</div>
            <div style="font-weight: 600; font-size: 0.95rem; color: var(--text-main); margin-bottom: 0.25rem;">${e.title}</div>
            <div style="font-size: 0.88rem; color: var(--text-muted); line-height: 1.4;">${e.desc}</div>
          </div>
        `).join('')}
      </div>
    </div>
    <div style="display: flex; justify-content: flex-end;">
      <button id="hist-close-btn" class="btn btn-secondary" style="padding: 0.6rem 1.2rem; border-radius: 8px; cursor: pointer; font-weight: 600;">Cerrar</button>
    </div>
  `;

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  modal.querySelector('#hist-close-btn').onclick = () => {
    document.body.removeChild(overlay);
  };
}

/**
 * Abre un modal para cambiar el destino de una res despachada.
 */
export function openChangeDestinationModal(item, clientsList, onConfirm) {
  const overlay = el('div', { 
    classes: ['modal-overlay'], 
    style: 'position: fixed; inset: 0; z-index: 9999; background: rgba(0,0,0,0.85); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 1rem;' 
  });
  const modal = el('div', { 
    classes: ['modal'], 
    style: 'background: var(--modal-bg, #16171d); max-width: 450px; width: 100%; padding: 2rem; position: relative; border: 1px solid var(--border); border-radius: 20px; box-shadow: 0 20px 50px rgba(0,0,0,0.6);' 
  });

  const oldDestination = item.destination || 'Sin Destino';
  
  let oldPrice = 0;
  if (item.movements && item.movements.length > 0) {
    const lastMov = item.movements.filter(m => m.type === 'DISPATCH' || m.type === 'DESTINATION').pop();
    if (lastMov && lastMov.price) oldPrice = lastMov.price;
  }

  modal.innerHTML = `
    <h3 style="margin-top: 0; margin-bottom: 1.5rem; color: var(--primary);">✏️ Reasignar Destino - Garrón #${item.garron}</h3>
    <div style="background: rgba(255,255,255,0.03); border: 1px solid var(--border); padding: 1rem; border-radius: 8px; margin-bottom: 1.25rem; font-size: 0.9rem; line-height: 1.5;">
      <div><strong>Tropa:</strong> ${item.tropa} | <strong>Peso:</strong> ${item.kg.toFixed(1)} kg</div>
      <div><strong>Categoría:</strong> ${item.standardizedCategory || item.category}</div>
      <div style="color: var(--danger); margin-top: 0.25rem;"><strong>Destino Actual:</strong> ${oldDestination} ${oldPrice > 0 ? `($${oldPrice}/kg)` : ''}</div>
    </div>
    <div style="margin-bottom: 1.25rem;">
      <label for="new-dest-input" style="display: block; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.5rem;">Nuevo Destino / Cliente</label>
      <input type="text" id="new-dest-input" class="form-input" list="modal-clients-list" style="width: 100%; box-sizing: border-box;" placeholder="Buscar o ingresar carnicería..." value="">
      <datalist id="modal-clients-list">
        ${(clientsList || []).map(c => `<option value="${c.name}">`).join('')}
      </datalist>
    </div>
    <div style="margin-bottom: 1.5rem;">
      <label for="new-price-input" style="display: block; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.5rem;">Nuevo Precio por Kg ($/kg)</label>
      <input type="number" id="new-price-input" class="form-input" style="width: 100%; box-sizing: border-box;" placeholder="Ingresar precio por kg..." value="${oldPrice > 0 ? oldPrice : ''}">
    </div>
    <div style="margin-bottom: 1.5rem; text-align: right; font-weight: bold; font-size: 1.05rem; display: none;" id="estimated-debt-wrap">
      Deuda a transferir: <span style="color: #10b981;" id="estimated-debt-val">$0</span>
    </div>
    <div style="display: flex; gap: 1rem; justify-content: flex-end;">
      <button id="dest-cancel-btn" class="btn btn-secondary" style="padding: 0.6rem 1.2rem; border-radius: 8px; cursor: pointer;">Cancelar</button>
      <button id="dest-save-btn" class="btn btn-primary" style="padding: 0.6rem 1.2rem; border-radius: 8px; background: var(--primary); color: var(--on-primary); border: none; cursor: pointer; font-weight: 600;">Confirmar Cambio</button>
    </div>
  `;

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  const destInput = modal.querySelector('#new-dest-input');
  const priceInput = modal.querySelector('#new-price-input');
  const debtWrap = modal.querySelector('#estimated-debt-wrap');
  const debtVal = modal.querySelector('#estimated-debt-val');
  const cancelBtn = modal.querySelector('#dest-cancel-btn');
  const saveBtn = modal.querySelector('#dest-save-btn');

  const updateEstimatedDebt = () => {
    const pr = parseFloat(priceInput.value);
    if (!isNaN(pr) && pr > 0) {
      debtVal.textContent = `$${(item.kg * pr).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
      debtWrap.style.display = 'block';
    } else {
      debtWrap.style.display = 'none';
    }
  };

  priceInput.addEventListener('input', updateEstimatedDebt);
  updateEstimatedDebt();

  cancelBtn.onclick = () => {
    document.body.removeChild(overlay);
  };

  saveBtn.onclick = () => {
    const newDestination = destInput.value.trim();
    const newPrice = parseFloat(priceInput.value);

    if (!newDestination) {
      alert("Por favor, ingrese un nuevo destino/cliente.");
      return;
    }
    if (isNaN(newPrice) || newPrice <= 0) {
      alert("Por favor, ingrese un precio por kg válido.");
      return;
    }
    if (newDestination.toLowerCase() === oldDestination.toLowerCase()) {
      alert("El nuevo destino es idéntico al actual.");
      return;
    }

    if (confirm(`¿Confirmar reasignación de Garrón #${item.garron} a "${newDestination}"?\n\nLa transacción contable se transferirá automáticamente de "${oldDestination}" a "${newDestination}" por un monto de $${(item.kg * newPrice).toLocaleString(undefined, { maximumFractionDigits: 0 })}.`)) {
      document.body.removeChild(overlay);
      onConfirm(item.id, newDestination, newPrice);
    }
  };
}

/**
 * Abre modal para marcar medias reses disponibles como CONSUMED sin despacho ni deuda en cuenta corriente
 * (paridad con el flujo "Marcar como Consumidas" de Fabrica KMP).
 */
export function openMarkConsumedModal({
  items = [],
  totalKg = 0,
  defaultReason = DEFAULT_MARK_CONSUMED_REASON,
  onConfirm
}) {
  const overlay = el('div', {
    classes: ['modal-overlay'],
    style: 'position: fixed; inset: 0; z-index: 9999; background: rgba(0,0,0,0.85); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 1rem; overflow-y: auto;'
  });
  const modal = el('div', {
    classes: ['modal'],
    style: 'background: var(--modal-bg, #16171d); max-width: 480px; width: 100%; padding: 2rem; position: relative; border: 1px solid var(--border); border-radius: 20px; box-shadow: 0 20px 50px rgba(0,0,0,0.65); margin: auto;'
  });

  const tropas = Array.from(new Set(items.map(i => String(i.tropa || '')).filter(Boolean)));
  const tropasText = tropas.length <= 4 ? tropas.map(t => `Tr. ${t}`).join(', ') : `${tropas.length} tropas distintas`;

  modal.innerHTML = `
    <h3 style="margin-top: 0; margin-bottom: 0.75rem; color: #f59e0b; display: flex; align-items: center; gap: 0.5rem;">
      ✓ Marcar como Consumidas
    </h3>
    <div style="background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 12px; padding: 0.85rem 1rem; margin-bottom: 1.25rem; font-size: 0.86rem; color: #fbbf24; line-height: 1.45;">
      <strong>Sin impacto comercial ni contable:</strong> No se generará despacho, remito ni movimiento en cuenta corriente. Las piezas seleccionadas pasarán a estado <em>Consumida (Histórico)</em> y saldrán del stock disponible.
    </div>
    <div style="background: rgba(255,255,255,0.03); border: 1px solid var(--border); border-radius: 10px; padding: 0.85rem 1rem; margin-bottom: 1.25rem; font-size: 0.88rem; display: grid; grid-template-columns: 1fr 1fr; gap: 0.5rem;">
      <div><span style="color: var(--text-muted);">Piezas:</span> <strong>${items.length} medias reses</strong></div>
      <div><span style="color: var(--text-muted);">Peso total:</span> <strong style="color: #10b981;">${totalKg.toFixed(1)} kg</strong></div>
      <div style="grid-column: 1 / -1;"><span style="color: var(--text-muted);">Tropas:</span> <strong>${escapeHtml(tropasText || '-')}</strong></div>
    </div>
    <div style="margin-bottom: 1.5rem;">
      <label for="consumed-reason-input" style="display: block; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.5rem;">Motivo / Observación de auditoría</label>
      <textarea id="consumed-reason-input" style="width: 100%; height: 84px; padding: 0.75rem; border-radius: 10px; border: 1px solid var(--border); background: rgba(255,255,255,0.05); color: var(--text-main); font-size: 0.92rem; resize: none; box-sizing: border-box;">${escapeHtml(defaultReason)}</textarea>
    </div>
    <div style="display: flex; gap: 0.75rem; justify-content: flex-end;">
      <button id="consumed-cancel-btn" class="btn-outline" style="padding: 0.65rem 1.2rem; border-radius: 10px; cursor: pointer;">Cancelar</button>
      <button id="consumed-confirm-btn" class="btn-primary" style="padding: 0.65rem 1.3rem; border-radius: 10px; background: #d97706; color: #fff; border: none; cursor: pointer; font-weight: 700;">Confirmar Consumidas</button>
    </div>
  `;

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  const reasonInput = modal.querySelector('#consumed-reason-input');
  const close = () => overlay.remove();

  modal.querySelector('#consumed-cancel-btn').onclick = close;
  overlay.onclick = (e) => { if (e.target === overlay) close(); };

  modal.querySelector('#consumed-confirm-btn').onclick = () => {
    const reason = reasonInput.value.trim() || DEFAULT_MARK_CONSUMED_REASON;
    close();
    if (typeof onConfirm === 'function') onConfirm(reason);
  };
}

/**
 * Abre modal para marcar lotes de achuras como consumidos sin despacho ni cuenta corriente.
 */
export function openMarkAchurasConsumedModal({
  lots = [],
  totalJuegos = 0,
  defaultReason = DEFAULT_MARK_CONSUMED_REASON,
  onConfirm
}) {
  const overlay = el('div', {
    classes: ['modal-overlay'],
    style: 'position: fixed; inset: 0; z-index: 9999; background: rgba(0,0,0,0.85); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 1rem; overflow-y: auto;'
  });
  const modal = el('div', {
    classes: ['modal'],
    style: 'background: var(--modal-bg, #16171d); max-width: 460px; width: 100%; padding: 2rem; position: relative; border: 1px solid var(--border); border-radius: 20px; box-shadow: 0 20px 50px rgba(0,0,0,0.65); margin: auto;'
  });

  const tropas = lots.map(l => `Tr. ${l.tropa} (${l.availableQuantity})`).slice(0, 6).join(', ');
  const extraCount = lots.length > 6 ? ` y ${lots.length - 6} más` : '';

  modal.innerHTML = `
    <h3 style="margin-top: 0; margin-bottom: 0.75rem; color: #f59e0b;">✓ Marcar Achuras como Consumidas</h3>
    <div style="background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 12px; padding: 0.85rem 1rem; margin-bottom: 1.25rem; font-size: 0.86rem; color: #fbbf24; line-height: 1.45;">
      <strong>Sin impacto en cuenta corriente:</strong> Los lotes seleccionados pasarán a stock disponible <strong>0</strong> sin registrar despacho ni deuda de cliente.
    </div>
    <div style="background: rgba(255,255,255,0.03); border: 1px solid var(--border); border-radius: 10px; padding: 0.85rem 1rem; margin-bottom: 1.25rem; font-size: 0.88rem; line-height: 1.5;">
      <div><span style="color: var(--text-muted);">Lotes:</span> <strong>${lots.length}</strong> | <span style="color: var(--text-muted);">Juegos a depurar:</span> <strong style="color: #10b981;">${totalJuegos}</strong></div>
      <div style="font-size: 0.82rem; color: var(--text-muted); margin-top: 0.25rem;">${escapeHtml(tropas)}${escapeHtml(extraCount)}</div>
    </div>
    <div style="margin-bottom: 1.5rem;">
      <label for="ach-consumed-reason" style="display: block; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.5rem;">Motivo</label>
      <input type="text" id="ach-consumed-reason" class="form-input" style="width: 100%; box-sizing: border-box;" value="${escapeHtml(defaultReason)}">
    </div>
    <div style="display: flex; gap: 0.75rem; justify-content: flex-end;">
      <button id="ach-consumed-cancel" class="btn-outline" style="padding: 0.65rem 1.2rem; border-radius: 10px; cursor: pointer;">Cancelar</button>
      <button id="ach-consumed-confirm" class="btn-primary" style="padding: 0.65rem 1.3rem; border-radius: 10px; background: #d97706; color: #fff; border: none; cursor: pointer; font-weight: 700;">Confirmar</button>
    </div>
  `;

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  const reasonInput = modal.querySelector('#ach-consumed-reason');
  const close = () => overlay.remove();

  modal.querySelector('#ach-consumed-cancel').onclick = close;
  overlay.onclick = (e) => { if (e.target === overlay) close(); };
  modal.querySelector('#ach-consumed-confirm').onclick = () => {
    const reason = reasonInput.value.trim() || DEFAULT_MARK_CONSUMED_REASON;
    close();
    if (typeof onConfirm === 'function') onConfirm(reason);
  };
}

/**
 * Abre modal con validación de PIN Maestro para anular un despacho confirmado (DISPATCHED -> AVAILABLE).
 */
export function openRevertDispatchModal({ item, onVerifyPin, onConfirm }) {
  const overlay = el('div', {
    classes: ['modal-overlay'],
    style: 'position: fixed; inset: 0; z-index: 9999; background: rgba(0,0,0,0.85); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 1rem; overflow-y: auto;'
  });
  const modal = el('div', {
    classes: ['modal'],
    style: 'background: var(--modal-bg, #16171d); max-width: 470px; width: 100%; padding: 2rem; position: relative; border: 1px solid var(--border); border-radius: 20px; box-shadow: 0 20px 50px rgba(0,0,0,0.65); margin: auto;'
  });

  modal.innerHTML = `
    <h3 style="margin-top: 0; margin-bottom: 0.75rem; color: #ef4444;">↩️ Anular Despacho - Garrón #${escapeHtml(item.garron)}</h3>
    <div style="background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.35); border-radius: 12px; padding: 0.85rem 1rem; margin-bottom: 1.25rem; font-size: 0.85rem; color: #fca5a5; line-height: 1.45;">
      La media res volverá a <strong>Stock Disponible</strong> y, si corresponde, se registrará automáticamente un ajuste de devolución en la cuenta corriente de <strong>${escapeHtml(item.destination || 'Cliente')}</strong>.
    </div>
    <div style="background: rgba(255,255,255,0.03); border: 1px solid var(--border); border-radius: 10px; padding: 0.85rem 1rem; margin-bottom: 1.25rem; font-size: 0.88rem; line-height: 1.5;">
      <div><strong>Tropa:</strong> ${escapeHtml(item.tropa)} | <strong>Peso:</strong> ${(Number(item.kg) || 0).toFixed(1)} kg</div>
      <div><strong>Categoría:</strong> ${escapeHtml(item.standardizedCategory || item.category || 'OTRO')}</div>
      <div><strong>Destino actual:</strong> ${escapeHtml(item.destination || 'Sin Destino')}</div>
    </div>
    <div style="margin-bottom: 1rem;">
      <label for="revert-pin-input" style="display: block; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.4rem;">PIN Maestro de Autorización</label>
      <input type="password" id="revert-pin-input" class="form-input" style="width: 100%; box-sizing: border-box;" placeholder="Ingrese PIN maestro..." autocomplete="off">
    </div>
    <div style="margin-bottom: 1rem;">
      <label for="revert-reason-input" style="display: block; font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.4rem;">Motivo de Anulación (obligatorio)</label>
      <textarea id="revert-reason-input" style="width: 100%; height: 80px; padding: 0.75rem; border-radius: 10px; border: 1px solid var(--border); background: rgba(255,255,255,0.05); color: var(--text-main); font-size: 0.9rem; resize: none; box-sizing: border-box;" placeholder="Ej: Error al escanear garrón / Cliente canceló entrega..."></textarea>
    </div>
    <div id="revert-error-msg" style="display: none; color: #f87171; font-size: 0.85rem; margin-bottom: 1rem; font-weight: 600;"></div>
    <div style="display: flex; gap: 0.75rem; justify-content: flex-end;">
      <button id="revert-cancel-btn" class="btn-outline" style="padding: 0.65rem 1.2rem; border-radius: 10px; cursor: pointer;">Cancelar</button>
      <button id="revert-confirm-btn" class="btn-primary" style="padding: 0.65rem 1.3rem; border-radius: 10px; background: #ef4444; color: #fff; border: none; cursor: pointer; font-weight: 700;">Anular Despacho</button>
    </div>
  `;

  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  const pinInput = modal.querySelector('#revert-pin-input');
  const reasonInput = modal.querySelector('#revert-reason-input');
  const errorEl = modal.querySelector('#revert-error-msg');
  const confirmBtn = modal.querySelector('#revert-confirm-btn');
  const close = () => overlay.remove();

  const showError = (msg) => {
    errorEl.textContent = msg;
    errorEl.style.display = 'block';
  };

  modal.querySelector('#revert-cancel-btn').onclick = close;
  overlay.onclick = (e) => { if (e.target === overlay) close(); };

  confirmBtn.onclick = async () => {
    errorEl.style.display = 'none';
    const pin = pinInput.value.trim();
    const reason = reasonInput.value.trim();
    if (!pin) {
      showError('Debe ingresar el PIN maestro.');
      pinInput.focus();
      return;
    }
    if (!reason) {
      showError('Debe indicar el motivo de la anulación.');
      reasonInput.focus();
      return;
    }

    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Verificando...';
    try {
      const valid = typeof onVerifyPin === 'function' ? await onVerifyPin(pin) : true;
      if (!valid) {
        showError('PIN maestro incorrecto.');
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Anular Despacho';
        pinInput.focus();
        return;
      }
      close();
      if (typeof onConfirm === 'function') onConfirm(item, reason);
    } catch (e) {
      showError(e?.message || 'Error al verificar PIN.');
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Anular Despacho';
    }
  };
}
