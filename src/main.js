// src/main.js
import './style.css';
import { auth, db } from './firebase.js';
import { collection, getDocs, writeBatch } from 'firebase/firestore';
import { localDb } from './frameworks/db/localDb.js';
import { CostSimulator } from './domain/entities/CostSimulator.js';
import { SettingsService } from './frameworks/services/SettingsService.js';
import { onAuthStateChanged, signOut, GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import * as userApi from './adapters/api/UserApi.js';
import * as clientApi from './adapters/api/ClientApi.js';
import * as faenaApi from './adapters/api/FaenaApi.js';
import * as securityConfigApi from './adapters/api/SecurityConfigApi.js';
import * as companyConfigApi from './adapters/api/CompanyConfigApi.js';
import * as publicBranchPricingApi from './adapters/api/PublicBranchPricingApi.js';
import * as uiLib from './ui.js';
import { FirebaseTravelRepository } from './adapters/repositories/TravelRepository.js';
import { TravelPresenter } from './adapters/presenters/TravelPresenter.js';
import { ConsumptionPresenter } from './adapters/presenters/ConsumptionPresenter.js';
import { ClientPresenter } from './adapters/presenters/ClientPresenter.js';
import { ClientRepository } from './adapters/repositories/ClientRepository.js';
import { CheckRepository } from './adapters/repositories/CheckRepository.js';
import { CheckPresenter } from './adapters/presenters/CheckPresenter.js';
import { AccountingRepository } from './adapters/repositories/AccountingRepository.js';
import { AccountingPresenter } from './adapters/presenters/AccountingPresenter.js';
import { LogisticsRepository } from './adapters/repositories/LogisticsRepository.js';
import { LogisticsPresenter } from './adapters/presenters/LogisticsPresenter.js';
import { EstablishmentRepository } from './adapters/repositories/EstablishmentRepository.js';
import { EstablishmentPresenter } from './adapters/presenters/EstablishmentPresenter.js';
import { OperatorRepository } from './adapters/repositories/OperatorRepository.js';
import { SHARED_DATA_SOURCE_UID } from './config.js';
import { SyncService } from './frameworks/services/SyncService.js';
import { FiscalInvoicesUI } from './frameworks/ui/screens/FiscalInvoicesUI.js';
import { DailyCashClosingsUI } from './frameworks/ui/screens/DailyCashClosingsUI.js';
import { ToastService } from './frameworks/ui/components/ToastService.js';
import { ConfirmModal } from './frameworks/ui/components/ConfirmModal.js';
import { CommandPalette } from './frameworks/ui/components/CommandPalette.js';
import { describeFirebaseError } from './domain/utils/firebaseErrorFormatter.js';

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}


// Render Git commit version badge in header dynamically
try {
  const logoDiv = document.querySelector('.logo');
  if (logoDiv) {
    const versionSpan = document.createElement('span');
    versionSpan.style.fontSize = '0.62rem';
    versionSpan.style.color = 'var(--text-muted)';
    versionSpan.style.background = 'rgba(255, 255, 255, 0.04)';
    versionSpan.style.border = '1px solid var(--border)';
    versionSpan.style.padding = '0.2rem 0.5rem';
    versionSpan.style.borderRadius = '6px';
    versionSpan.style.marginLeft = '0.75rem';
    versionSpan.style.fontFamily = 'monospace';
    versionSpan.style.fontWeight = '600';
    const shortMsg = (__COMMIT_MESSAGE__ || '').substring(0, 10);
    versionSpan.textContent = `v-${shortMsg}`;
    versionSpan.title = `Commit de Git: ${__COMMIT_MESSAGE__} (${__COMMIT_HASH__})`;
    logoDiv.appendChild(versionSpan);
  }
} catch (e) {
  console.warn("Failed to inject git version badge", e);
}

// Dependencies
const travelRepository = new FirebaseTravelRepository();
const clientRepository = new ClientRepository();
const checkRepository = new CheckRepository();
const accountingRepository = new AccountingRepository('accounting_entries');
const frigorificoRepository = new AccountingRepository('frigorifico_entries');
const logisticsRepository = new LogisticsRepository();
const establishmentRepository = new EstablishmentRepository();
const operatorRepository = new OperatorRepository();

let currentUser = null;
let currentUserRole = null; // 'ADMIN', 'OPERARIO', or 'VISOR'
let currentUserAllowedViews = null; // Custom permitted views array
let usersListCache = null; // File-scoped cache for user list
let currentActiveView = 'dashboard';

// UI elements
const kmpSidebar = document.getElementById('kmp-sidebar');
const content = document.getElementById('content');
const themeToggle = document.getElementById('theme-toggle');
const menuToggle = document.getElementById('menu-toggle');

// Network Status Indicator Setup
function initNetworkStatusIndicator() {
  const indicator = document.getElementById('network-status-indicator');
  if (!indicator) return;

  const updateStatus = () => {
    const isOnline = navigator.onLine;
    if (isOnline) {
      indicator.className = 'status-indicator online';
      indicator.title = 'Conexión activa a internet y Firestore';
      const text = indicator.querySelector('.status-text');
      if (text) text.textContent = 'Online';
    } else {
      indicator.className = 'status-indicator offline';
      indicator.title = 'Sin conexión a internet (Modo Offline / Local)';
      const text = indicator.querySelector('.status-text');
      if (text) text.textContent = 'Offline';
      ToastService.warning('Sin conexión a internet. Trabajando con caché local.');
    }
  };

  window.addEventListener('online', () => {
    updateStatus();
    ToastService.success('Conexión a internet reestablecida.');
  });
  window.addEventListener('offline', updateStatus);
  updateStatus();
}

// User Profile in Header Setup
function updateUserProfileUI(user, role) {
  const profileWidget = document.getElementById('header-user-profile');
  const avatarInitials = document.getElementById('user-avatar-initials');
  const displayEmail = document.getElementById('user-display-email');
  const displayRole = document.getElementById('user-display-role');
  const logoutBtn = document.getElementById('header-logout-btn');

  if (!profileWidget) return;

  if (user) {
    profileWidget.style.display = 'flex';
    const email = user.email || 'Usuario';
    const displayName = user.displayName || email.split('@')[0];
    const initials = displayName
      .split(' ')
      .map(n => n[0])
      .join('')
      .substring(0, 2)
      .toUpperCase() || 'US';

    if (avatarInitials) avatarInitials.textContent = initials;
    if (displayEmail) {
      displayEmail.textContent = email;
      displayEmail.title = email;
    }
    if (displayRole) displayRole.textContent = role || 'VISOR';

    if (logoutBtn) {
      logoutBtn.onclick = async () => {
        const confirmed = await ConfirmModal.confirm({
          title: 'Cerrar Sesión',
          message: '¿Está seguro de que desea salir de Frigorífico Pampa?',
          icon: '🚪',
          confirmText: 'Cerrar Sesión',
          isDestructive: true
        });
        if (confirmed) {
          window.dispatchEvent(new Event('app:logout'));
        }
      };
    }
  } else {
    profileWidget.style.display = 'none';
  }
}

// Command Palette Setup
function initCommandPalette() {
  const allModules = [
    { id: 'dashboard', title: 'Dashboard Principal', category: 'Operaciones', icon: '📊' },
    { id: 'daily-cash-closings', title: 'Cierres de Sucursales (Multi-PC)', category: 'Finanzas', icon: '🏪' },
    { id: 'fiscal-invoices', title: 'Comprobantes ARCA', category: 'Finanzas', icon: '📄' },
    { id: 'travels', title: 'Gestión de Viajes', category: 'Operaciones', icon: '🚛' },
    { id: 'fletes-pwa', title: 'App Fletes (Terminal iOS PWA)', category: 'Operaciones', icon: '📟' },
    { id: 'consumption', title: 'Despacho y Stock (Faenas)', category: 'Operaciones', icon: '🥩' },
    { id: 'accounting', title: 'Caja General', category: 'Finanzas', icon: '💰' },
    { id: 'frigorifico', title: 'Caja Frigorífico', category: 'Finanzas', icon: '🏢' },
    { id: 'checks', title: 'Gestión de Cheques', category: 'Finanzas', icon: '💸' },
    { id: 'clients', title: 'Gestión de Clientes', category: 'Comercial', icon: '👥' },
    { id: 'logistics-liquidations', title: 'Liquidación Choferes', category: 'Logística', icon: '💵' },
    { id: 'logistics-fuel', title: 'Rendimiento Combustible', category: 'Logística', icon: '⛽' },
    { id: 'simulator', title: 'Simulador de Costos', category: 'Herramientas', icon: '🧮' },
    { id: 'price-share', title: 'Placa de Precios', category: 'Herramientas', icon: '📲' },
    { id: 'establishments', title: 'Establecimientos y Faena', category: 'Comercial', icon: '🏭' },
    { id: 'master-data', title: 'Camiones y Flota', category: 'Logística', icon: '🚚' },
    { id: 'settings', title: 'Ajustes del Sistema & Roles', category: 'Sistema', icon: '⚙️' },
    { id: 'contact', title: 'Documentación Técnica', category: 'Sistema', icon: '📖' }
  ];

  CommandPalette.init({
    onNavigate: (viewId) => navigateTo(viewId),
    getItems: () => {
      const allowed = getAllowedViews(currentUserRole || 'VISOR');
      return allModules.filter(m => allowed.includes(m.id));
    }
  });
}

// Inicializar componentes globales
initNetworkStatusIndicator();
initCommandPalette();

const sidebarBackdrop = document.getElementById('sidebar-backdrop');

function setSidebarCollapsed(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  if (kmpSidebar) {
    if (collapsed) {
      kmpSidebar.setAttribute('collapsed', 'true');
    } else {
      kmpSidebar.removeAttribute('collapsed');
    }
  }
  try {
    localStorage.setItem('kmp_sidebar_rail_collapsed', collapsed ? 'true' : 'false');
  } catch {
    // Ignore storage error
  }
}

// Restore saved rail state on desktop
try {
  const savedCollapsed = localStorage.getItem('kmp_sidebar_rail_collapsed') === 'true';
  if (savedCollapsed && window.innerWidth > 768) {
    setSidebarCollapsed(true);
  }
} catch {
  // Ignore
}

if (kmpSidebar) {
  kmpSidebar.addEventListener('navigate', (e) => {
    navigateTo(e.detail.view);
  });
  kmpSidebar.addEventListener('toggle-collapse', () => {
    const nextState = !document.body.classList.contains('sidebar-collapsed');
    setSidebarCollapsed(nextState);
  });
  kmpSidebar.addEventListener('request-logout', async () => {
    const confirmed = await ConfirmModal.confirm({
      title: 'Cerrar Sesión',
      message: '¿Está seguro de que desea salir de Frigorífico Pampa?',
      icon: '🚪',
      confirmText: 'Cerrar Sesión',
      isDestructive: true
    });
    if (confirmed) {
      window.dispatchEvent(new Event('app:logout'));
    }
  });
}

if (sidebarBackdrop) {
  sidebarBackdrop.addEventListener('click', () => {
    document.body.classList.remove('sidebar-open');
  });
}

// Unified UI Interface for Presenter
const uiInterface = {
  showLoading: (active = true) => { 
    if (active) {
      content.innerHTML = `
        <div class="loading-wrapper" id="global-loader">
          <div class="spinner"></div>
          <div>Cargando sistema...</div>
        </div>
      `;
    } else {
      const loader = document.getElementById('global-loader');
      if (loader) loader.remove();
    }
  },
  hideLoading: () => uiInterface.showLoading(false),
  showWarning: (msg, duration = 6500) => {
    ToastService.warning(msg, duration);
  },
  showError: (msgOrContext, errorObj = null) => {
    uiInterface.hideLoading();
    const info = errorObj
      ? describeFirebaseError(errorObj, typeof msgOrContext === 'string' ? msgOrContext : '')
      : describeFirebaseError(msgOrContext);

    if (info.isFirebaseError) {
      const contextLine = info.context
        ? `<div style="font-size: 0.9rem; margin-top: 0.35rem; color: var(--text-main);"><strong>Operación:</strong> ${escapeHtml(info.context)}${info.collection ? ` <code style="font-size: 0.82rem; opacity: 0.85;">(${escapeHtml(info.collection)})</code>` : ''}</div>`
        : '';
      const actionBox = info.action
        ? `<div style="margin-top: 0.85rem; padding: 0.75rem 0.9rem; background: rgba(255, 255, 255, 0.04); border-left: 3px solid var(--warning, #f59e0b); border-radius: 6px; color: var(--text-main); font-size: 0.9rem; line-height: 1.45;"><strong>💡 Qué podés hacer:</strong> ${escapeHtml(info.action)}</div>`
        : '';
      const techLine = (info.code || info.technicalDetail)
        ? `<div style="margin-top: 0.75rem; font-size: 0.78rem; color: var(--text-muted); font-family: monospace; word-break: break-word;">Detalle técnico: ${info.code ? `[${escapeHtml(info.code)}] ` : ''}${escapeHtml(info.technicalDetail)}</div>`
        : '';

      content.innerHTML = `<div class="alert error" style="margin: 2rem; padding: 1.25rem 1.5rem; background: rgba(239, 68, 68, 0.08); border: 1px solid var(--danger); border-radius: 12px; color: var(--danger); max-width: 780px;">
        <div style="font-size: 1.05rem; font-weight: 700; display: flex; align-items: center; gap: 0.5rem;">
          <span>⚠️</span>
          <span>${escapeHtml(info.title)}</span>
        </div>
        ${contextLine}
        <p style="margin: 0.75rem 0 0; color: var(--text-main); line-height: 1.5; font-size: 0.93rem;">${escapeHtml(info.summary)}</p>
        ${actionBox}
        ${techLine}
        <div style="margin-top: 1.1rem; display: flex; flex-wrap: wrap; gap: 0.75rem;">
          <button onclick="location.reload()" class="btn-primary" style="background: var(--danger);">Reintentar</button>
          <button id="error-back-dashboard-btn" class="btn-secondary" type="button">Volver al Dashboard</button>
        </div>
      </div>`;
      const backBtn = content.querySelector('#error-back-dashboard-btn');
      if (backBtn) backBtn.addEventListener('click', () => navigateTo('dashboard'));
      return;
    }

    content.innerHTML = `<div class="alert error" style="margin: 2rem; padding: 1rem 1.25rem; background: rgba(239, 68, 68, 0.1); border: 1px solid var(--danger); border-radius: 12px; color: var(--danger); max-width: 720px;">
      <strong>⚠️ Error:</strong> ${escapeHtml(info.summary)}
      <div style="margin-top: 1rem; display: flex; flex-wrap: wrap; gap: 0.75rem;">
        <button onclick="location.reload()" class="btn-primary" style="background: var(--danger);">Reintentar</button>
        <button id="error-back-dashboard-btn" class="btn-secondary" type="button">Volver al Dashboard</button>
      </div>
    </div>`;
    const backBtn = content.querySelector('#error-back-dashboard-btn');
    if (backBtn) backBtn.addEventListener('click', () => navigateTo('dashboard'));
  },
  renderTravels: (options) => {
    uiInterface.hideLoading();
    uiLib.renderTravels(content, { ...options, onBack: () => navigateTo('dashboard') });
  },
  renderDashboard: (options) => {
    uiInterface.hideLoading();
    uiLib.renderDashboard(content, options);
  },
  renderFaenaConsumption: (options) => {
    uiInterface.hideLoading();
    uiLib.renderFaenaConsumption(content, { ...options, onBack: () => navigateTo('dashboard') });
  },
  renderScanResultsModal: (options) => uiLib.renderScanResultsModal(options),
  renderExportModal: (options) => uiLib.renderExportModal(options),
  generateTravelReport: (data) => uiLib.generateTravelReport(data),
  generateExcelReport: (data) => uiLib.generateExcelReport(data),
  renderClientAccounts: (options) => uiLib.renderClientAccounts({ ...options, onBackToDashboard: () => navigateTo('dashboard') }),
  renderSaleDetailModal: (sale, productsMap, concept) => uiLib.renderSaleDetailModal(sale, productsMap, concept),
  renderSettlementModal: (travel, producer, options) => uiLib.renderSettlementModal(travel, producer, options),
  renderChecks: (options) => {
    uiInterface.hideLoading();
    uiLib.renderChecks(content, { ...options, onBack: () => navigateTo('dashboard') });
  },
  renderAccounting: (options) => {
    uiInterface.hideLoading();
    uiLib.renderAccounting(content, { ...options, onBack: () => navigateTo('dashboard') });
  },
  renderPriceAnalysis: (options) => uiLib.renderPriceAnalysis(content, options),
  generateAccountingExcel: (entries, title) => uiLib.generateAccountingExcel(entries, title),
  renderDateModal: (options) => uiLib.renderDateModal(options),
  generateChecksExcel: (checks, contacts) => uiLib.generateChecksExcel(checks, contacts),
  printChecksReport: (checks, contacts, options) => uiLib.printChecksReport(checks, contacts, options),
  renderLogisticsMaster: (presenter, type, data, deps) => {
    uiInterface.hideLoading();
    uiLib.renderLogisticsMaster(content, type, data, deps, presenter);
  },
  showTravelModal: (travel, options) => {
    uiInterface.hideLoading();
    uiLib.showTravelModal(travel, options);
  },
  renderLiquidations: (presenter, travels, drivers) => {
    uiInterface.hideLoading();
    uiLib.renderLiquidations(presenter, travels, drivers);
  },
  renderFuelEfficiency: (presenter, travels, trucks) => {
    uiInterface.hideLoading();
    uiLib.renderFuelEfficiency(presenter, travels, trucks);
  },
  renderEstablishmentManager: (presenter) => {
    uiInterface.hideLoading();
    uiLib.renderEstablishmentManager(content, presenter);
  },
  navigateTo: (view) => navigateTo(view)
};

const travelPresenter = new TravelPresenter(travelRepository, uiInterface, logisticsRepository, clientRepository);
const consumptionPresenter = new ConsumptionPresenter(travelRepository, uiInterface, clientRepository);
const clientPresenter = new ClientPresenter(clientRepository, operatorRepository, uiInterface);
const checkPresenter = new CheckPresenter(checkRepository, uiInterface, operatorRepository, clientRepository);
const accountingPresenter = new AccountingPresenter(accountingRepository, clientRepository, uiInterface, { 
  db,
  title: 'Caja General', 
  syncLabel: 'Pago Caja General' 
});
const frigorificoPresenter = new AccountingPresenter(frigorificoRepository, clientRepository, uiInterface, { 
  db,
  title: 'Caja Frigorífico', 
  syncLabel: 'Pago Frigorífico' 
});
const logisticsPresenter = new LogisticsPresenter(logisticsRepository, uiInterface);
const establishmentPresenter = new EstablishmentPresenter(establishmentRepository, uiInterface, {
  db,
  onNavigateToSalaryPayment: (payload) => {
    if (payload?.targetCaja === 'frigorifico') {
      navigateTo('frigorifico');
      frigorificoPresenter.openSalaryPaymentScreen(payload);
    } else {
      navigateTo('accounting');
      accountingPresenter.openSalaryPaymentScreen(payload);
    }
  }
});


// Auth Global Watcher
onAuthStateChanged(auth, async (user) => {
  if (user) {
    let wantsFletes = false;
    try {
      const urlWantsFletes = new URLSearchParams(window.location.search).get('app') === 'fletes';
      const sessionWantsFletes = sessionStorage.getItem('kmp_redirect_to_fletes') === 'true';
      wantsFletes = urlWantsFletes || sessionWantsFletes;
      if (sessionWantsFletes) {
        sessionStorage.removeItem('kmp_redirect_to_fletes');
      }
    } catch {}

    if (wantsFletes) {
      window.location.href = '/fletes/';
      return;
    }

    currentUser = user;
    document.body.classList.add('authenticated');
    
    try {
      // Ensure we have the user role and allowed views before proceeding
      const userMetadata = await userApi.fetchUserMetadata(db, user);
      currentUserRole = userMetadata.role || 'VISOR';
      currentUserAllowedViews = userMetadata.allowedViews || null;
    } catch (e) {
      console.error("Error fetching user role and metadata:", e);
      currentUserRole = 'VISOR'; // Fallback
      currentUserAllowedViews = null;
    }

    // Pass role to presenters
    consumptionPresenter.setUserRole(currentUserRole);
    accountingPresenter.setUserRole(currentUserRole);
    frigorificoPresenter.setUserRole(currentUserRole);
    checkPresenter.setUid(user.uid);
    accountingPresenter.setUid(user.uid);
    frigorificoPresenter.setUid(user.uid);


    try {
      if (kmpSidebar) {
        kmpSidebar.setAttribute('role', currentUserRole);
        kmpSidebar.setAttribute('active', 'dashboard');
      }
    } catch (e) {
      console.error("Error setting kmp-sidebar attributes:", e);
    }

    // Update user profile badge in header
    updateUserProfileUI(currentUser, currentUserRole);

    // Default view: Dashboard for everyone
    const startView = 'dashboard';
    navigateTo(startView);
    
    // Auto-load main data and start delta auto sync (sin listener global onSnapshot)
    SyncService.setFaenaAccessChecker(() => canCurrentUserAccessFaena());
    travelPresenter.loadTravels(SHARED_DATA_SOURCE_UID);
    SyncService.startAutoSync(SHARED_DATA_SOURCE_UID, () => currentActiveView);
  } else {
    currentUser = null;
    SyncService.setFaenaAccessChecker(null);
    SyncService.stopAutoSync();
    faenaApi.stopActiveFaenasListener();
    showPublicWelcome();
  }
});

// Refresh UI when local/cloud stock updates occur (instant, reactive, silent)
window.addEventListener('app:stock-updated', () => {
  console.log("[StockEvent] Stock change detected. Auto-refreshing views...");
  const activeView = kmpSidebar ? kmpSidebar.getAttribute('active') : currentActiveView;
  if (activeView === 'consumption') {
    consumptionPresenter.loadFaenas(SHARED_DATA_SOURCE_UID, true);
  } else if (activeView === 'dashboard') {
    travelPresenter.invalidateDashboardCache();
    travelPresenter.showDashboard();
  }
});

// Refresh UI when background sync completes (silent mode: no loading spinner to avoid screen flicker)
window.addEventListener('app:sync-completed', (e) => {
  const syncedCount = e.detail?.syncedCount ?? 0;
  const configUpdated = Boolean(e.detail?.configUpdated);
  if (syncedCount === 0 && !configUpdated) {
    console.log("[SyncEvent] No new cloud data synced (syncedCount = 0). Skipping UI refresh.");
    return;
  }

  console.log(`[SyncEvent] Synced ${syncedCount} new records from cloud. Invalidation & Auto-refresh triggered.`);

  // Always invalidate clients in-memory cache so next read picks fresh IndexedDB data
  clientApi.invalidateClientCache();

  const activeView = kmpSidebar ? kmpSidebar.getAttribute('active') : 'dashboard';
  if (activeView === 'consumption') {
    console.log("[SyncEvent] Auto-refreshing Consumption UI (silent)...");
    consumptionPresenter.loadFaenas(SHARED_DATA_SOURCE_UID, true);
  } else if (activeView === 'dashboard') {
    console.log("[SyncEvent] Auto-refreshing Dashboard UI (silent)...");
    // Invalidate dashboard cache (stock, history, clients, prices) so fresh data is loaded from local DB
    travelPresenter.invalidateDashboardCache();
    travelPresenter.showDashboard();
  } else if (activeView === 'clients') {
    console.log("[SyncEvent] Auto-refreshing Clients UI (silent)...");
    clientPresenter.loadClients();
  } else if (activeView === 'travels') {
    console.log("[SyncEvent] Auto-refreshing Travels UI (silent)...");
    travelPresenter.loadTravels(SHARED_DATA_SOURCE_UID);
  } else if (activeView === 'accounting') {
    console.log("[SyncEvent] Auto-refreshing Accounting UI (silent)...");
    accountingPresenter.loadData();
  } else if (activeView === 'frigorifico') {
    console.log("[SyncEvent] Auto-refreshing Frigorifico UI (silent)...");
    frigorificoPresenter.loadData();
  } else if (activeView === 'checks') {
    console.log("[SyncEvent] Auto-refreshing Checks UI (silent)...");
    checkPresenter.loadData(true);
  }
});

// Notify user (rate-limited) when background sync is blocked by Spark quota / Firestore permissions
let lastSyncFailToastAt = 0;
window.addEventListener('app:sync-failed', (e) => {
  const detail = e.detail || {};
  if (detail.category !== 'QUOTA_EXCEEDED' && detail.category !== 'PERMISSION_OR_QUOTA') {
    return;
  }
  const now = Date.now();
  if ((now - lastSyncFailToastAt) < 2 * 60 * 1000) return;
  lastSyncFailToastAt = now;
  ToastService.warning(
    detail.error || 'Sincronización con Firestore pausada: posible límite diario de lecturas del Plan Spark excedido. Trabajando con caché local.',
    9000
  );
});

// Global Logout Listener
window.addEventListener('app:logout', () => {
  signOut(auth).then(() => {
    localStorage.clear();
    location.reload();
  });
});

let cachedCompanyConfig = null;
let cachedBranchPricing = null;
let cachedSecurityConfig = null;
let fiscalInvoicesUIInstance = null;
let dailyCashClosingsUIInstance = null;

async function showPublicWelcome(isPreview = false) {
  if (!isPreview) {
    currentUser = null;
    document.body.classList.remove('authenticated');
    updateUserProfileUI(null, null);
  }

  // Si ya tenemos los datos en memoria, renderizar de forma instantánea (0ms)
  if (cachedCompanyConfig && Array.isArray(cachedBranchPricing) && cachedBranchPricing.length > 0) {
    uiLib.WelcomeUI.render(content, {
      companyConfig: cachedCompanyConfig,
      branchesPricing: cachedBranchPricing,
      onOpenLogin: () => openAuthModal(),
      onOpenFletes: () => {
        if (currentUser) {
          window.location.href = '/fletes/';
        } else {
          try { localStorage.setItem('kmp_login_target_app', 'fletes'); } catch {}
          openAuthModal('fletes');
        }
      },
      onBackToAdmin: (isPreview || currentUser) ? (viewId) => navigateTo(viewId || 'welcome-config') : null
    });
    return;
  }

  // Si no están en caché, mostrar loader sutil y cargar con Express Server Cache (rápido en ~20ms)
  uiInterface.showLoading(true);
  try {
    const [compCfg, pricingData] = await Promise.all([
      cachedCompanyConfig ? Promise.resolve(cachedCompanyConfig) : companyConfigApi.fetchCompanyConfig(db),
      cachedBranchPricing ? Promise.resolve(cachedBranchPricing) : publicBranchPricingApi.fetchBranchPricingData(db, false)
    ]);
    cachedCompanyConfig = compCfg;
    cachedBranchPricing = pricingData;
  } catch (e) {
    console.warn("No se pudo cargar la configuración de portada o precios desde Firestore:", e);
  } finally {
    uiInterface.hideLoading();
  }

  uiLib.WelcomeUI.render(content, {
    companyConfig: cachedCompanyConfig,
    branchesPricing: cachedBranchPricing || [],
    onOpenLogin: () => openAuthModal(),
    onOpenFletes: () => {
      if (currentUser) {
        window.location.href = '/fletes/';
      } else {
        try { localStorage.setItem('kmp_login_target_app', 'fletes'); } catch {}
        openAuthModal('fletes');
      }
    },
    onBackToAdmin: (isPreview || currentUser) ? (viewId) => navigateTo(viewId || 'welcome-config') : null
  });
}

function openAuthModal(initialTarget) {
  uiLib.WelcomeUI.renderAuthModal({
    initialTarget,
    onVerifyGatekeeper: async (user, pass) => {
      return await securityConfigApi.verifyGatekeeperCredentials(db, user, pass);
    },
    onGoogleLogin: async () => {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
    }
  });
}

function canCurrentUserAccessFaena() {
  if (!currentUser) return false;
  if (currentUserRole === 'ADMIN') return true;
  return getAllowedViews(currentUserRole).includes('consumption');
}

function getAllowedViews(role, allowedViews = currentUserAllowedViews) {
  if (allowedViews && Array.isArray(allowedViews) && allowedViews.length > 0) {
    const list = [...allowedViews];
    if (!list.includes('logout')) list.push('logout');
    if (!list.includes('dashboard')) list.push('dashboard');
    if (!list.includes('welcome')) list.push('welcome');
    if (!list.includes('fletes-pwa')) list.push('fletes-pwa');
    if (role === 'ADMIN' && !list.includes('daily-cash-closings')) list.push('daily-cash-closings');
    return list;
  }

  if (role === 'ADMIN') {
    return ['travels', 'fletes-pwa', 'dashboard', 'consumption', 'clients', 'simulator', 'checks', 'accounting', 'frigorifico', 'settings', 'welcome-config', 'welcome', 'price-share', 'branch-pricing', 'contact', 'logout', 'master-data', 'logistics-liquidations', 'logistics-fuel', 'establishments', 'fiscal-invoices', 'daily-cash-closings'];
  } else if (role === 'OPERARIO') {
    return ['travels', 'fletes-pwa', 'dashboard', 'consumption', 'clients', 'simulator', 'checks', 'accounting', 'price-share', 'branch-pricing', 'welcome', 'contact', 'logout', 'logistics-liquidations', 'logistics-fuel', 'fiscal-invoices', 'daily-cash-closings'];
  } else {
    // VISOR
    return ['dashboard', 'fletes-pwa', 'simulator', 'price-share', 'welcome', 'contact', 'logout'];
  }
}

function enforcePermissions(role) {
  const allowed = getAllowedViews(role);
  document.querySelectorAll('#entity-list li').forEach(li => {
    const view = li.dataset.view;
    if (view && !allowed.includes(view)) {
      li.style.display = 'none';
    } else {
      li.style.display = 'block';
    }
  });
}

// Navigation Utility
const navigateTo = (view, role = currentUserRole) => {
  currentActiveView = view;

  if (kmpSidebar) {
    kmpSidebar.setAttribute('active', view);
  }
  
  if (view === 'fletes-pwa') {
    document.body.classList.remove('sidebar-open');
    window.location.href = '/fletes/';
    return;
  }

  if (view === 'logout') {
    window.dispatchEvent(new Event('app:logout'));
    return;
  }

  if (view === 'welcome') {
    document.body.classList.remove('sidebar-open');
    showPublicWelcome(Boolean(currentUser));
    return;
  }

  if (!currentUser && view !== 'simulator') return showPublicWelcome();
  
  const allowed = getAllowedViews(role);
  if (!allowed.includes(view)) {
    console.warn(`Access denied to ${view} for role ${role}`);
    ToastService.warning(`Acceso denegado: No tienes permisos para acceder a la sección (${view}).`);
    return;
  }

  document.body.classList.remove('sidebar-open');

  const performNavigationRender = () => {
    content.classList.remove('view-enter-anim');
    content.classList.add('view-enter-anim');
    switch (view) {
      case 'travels': 
        travelPresenter.updateView();
        SyncService.syncTravels({ force: false, notify: true }).catch(() => {});
        break;
      case 'dashboard':
        travelPresenter.showDashboard();
        break;
    case 'consumption':
      if (!canCurrentUserAccessFaena()) {
        navigateTo('dashboard');
        break;
      }
      consumptionPresenter.loadFaenas(SHARED_DATA_SOURCE_UID);
      // Sincronización delta selectiva de Faena (respeta frescura de 5 min => 0 lecturas si está fresca)
      SyncService.syncFaena(SHARED_DATA_SOURCE_UID, { force: false }).catch(err => {
        console.warn('[Navigation] Error en sync selectivo de Faena:', err);
      });
      break;
    case 'clients':
      clientPresenter.loadClients();
      break;
    case 'checks':
      checkPresenter.loadData();
      SyncService.syncChecks({ force: false, notify: true }).catch(() => {});
      break;
    case 'accounting':
      accountingPresenter.loadData();
      SyncService.syncAccounting('accounting_entries', { force: false, notify: true }).catch(() => {});
      SyncService.syncCashExtractions({ force: false, notify: true }).catch(() => {});
      break;
    case 'frigorifico':
      frigorificoPresenter.loadData();
      SyncService.syncAccounting('frigorifico_entries', { force: false, notify: true }).catch(() => {});
      break;
    case 'fiscal-invoices': {
      if (!fiscalInvoicesUIInstance) {
        fiscalInvoicesUIInstance = new FiscalInvoicesUI('content');
      }
      fiscalInvoicesUIInstance.render();
      break;
    }
    case 'daily-cash-closings': {
      if (!dailyCashClosingsUIInstance) {
        dailyCashClosingsUIInstance = new DailyCashClosingsUI('content');
      }
      dailyCashClosingsUIInstance.render();
      break;
    }
    case 'establishments':
      establishmentPresenter.loadData();
      SyncService.syncTimeLogs({ force: false, notify: true }).catch(() => {});
      break;
    case 'master-data':
      logisticsPresenter.loadTrucks(); // By default load trucks, UI will have tabs
      break;
    case 'logistics-liquidations':
      logisticsPresenter.loadLiquidations();
      break;
    case 'logistics-fuel':
      logisticsPresenter.loadFuelEfficiency();
      break;
    case 'simulator': {
      const settings = SettingsService.loadSettings();
      uiLib.renderSimulator(content, { 
        onBack: () => navigateTo('dashboard'),
        settings 
      }); 
      break;
    }
    case 'settings': {
      uiInterface.showLoading(true);
      const loadSettingsData = async () => {
        const isAdmin = currentUserRole === 'ADMIN';
        const [
          prices,
          clients,
          camaras,
          usersList,
          secConfig,
          compConfig
        ] = await Promise.all([
          clientRepository.getCategoryPrices(),
          clientRepository.getClients(),
          clientRepository.getCamaras().then(res => res || []),
          isAdmin
            ? (usersListCache ? Promise.resolve(usersListCache) : userApi.fetchAllUsersRoles(db))
            : Promise.resolve([]),
          isAdmin
            ? (cachedSecurityConfig ? Promise.resolve(cachedSecurityConfig) : securityConfigApi.fetchSecurityConfig(db).catch(e => {
                console.warn('Could not fetch security config:', e);
                return null;
              }))
            : Promise.resolve(null),
          isAdmin
            ? (cachedCompanyConfig ? Promise.resolve(cachedCompanyConfig) : companyConfigApi.fetchCompanyConfig(db).catch(e => {
                console.warn('Could not fetch company config:', e);
                return null;
              }))
            : Promise.resolve(null)
        ]);

        if (isAdmin) {
          usersListCache = usersList;
          if (secConfig) cachedSecurityConfig = secConfig;
          if (compConfig) cachedCompanyConfig = compConfig;
        }
        const currentSecurityConfig = secConfig;
        const currentMasterPin = currentSecurityConfig?.masterPin || '180283';
        const currentCompanyConfig = compConfig;

        uiInterface.hideLoading();

        uiLib.renderSettings(content, { 
          categoryPrices: prices,
          clients: clients,
          camarasList: camaras,
          userRole: currentUserRole,
          usersList: usersList,
          currentMasterPin: currentMasterPin,
          securityConfig: currentSecurityConfig,
          companyConfig: currentCompanyConfig,
          currentUserUid: currentUser ? currentUser.uid : null,
          getAuthToken: async () => (currentUser ? currentUser.getIdToken() : null),
          onSavePrices: (newPrices) => clientRepository.saveCategoryPrices(newPrices),
          onSaveClient: (client) => clientRepository.saveClient(client),
          onSaveCamaras: (list) => clientRepository.saveCamaras(list),
          onSaveMasterPin: async (newPin) => {
            await securityConfigApi.updateMasterPin(db, newPin, currentUser?.email || 'ADMIN');
            if (cachedSecurityConfig) cachedSecurityConfig.masterPin = newPin;
          },
          onSaveGatekeeperCredentials: async (user, pass) => {
            await securityConfigApi.updateGatekeeperCredentials(db, user, pass, currentUser?.email || 'ADMIN');
            cachedSecurityConfig = null;
          },
          onSaveCompanyConfig: async (newBranding) => {
            await companyConfigApi.updateCompanyConfig(db, newBranding, currentUser?.email || 'ADMIN');
            cachedCompanyConfig = newBranding;
          },
          onSaveUserRole: async (uid, role, allowedViews) => {
            await userApi.saveUserRole(db, uid, role, allowedViews);
            if (currentUser && uid === currentUser.uid) {
              currentUserRole = role;
              currentUserAllowedViews = allowedViews;
              accountingPresenter.setUserRole(currentUserRole);
              consumptionPresenter.setUserRole(currentUserRole);
              enforcePermissions(currentUserRole);
            }
            usersListCache = null; // Clear cache on update
          },

          onDeleteUser: async (uid) => {
            await userApi.deleteUserMetadata(db, uid);
            usersListCache = null; // Clear cache on delete
            await loadSettingsData(); // Refresh the view
          },
          onResetCajasOnly: async () => {
            uiInterface.showLoading(true);
            try {
              const collRef = collection(db, 'cash_extractions');
              const snapshot = await getDocs(collRef);
              let batch = writeBatch(db);
              let count = 0;
              for (const docSnap of snapshot.docs) {
                batch.delete(docSnap.ref);
                count++;
                if (count % 100 === 0) {
                  await batch.commit();
                  batch = writeBatch(db);
                }
              }
              if (count % 100 !== 0) {
                await batch.commit();
              }

              try {
                await localDb.cash_extractions.clear();
              } catch (err) {
                console.warn("Error clearing local cash_extractions IndexedDB:", err);
              }
              console.log("cash_extractions successfully reset.");
              navigateTo('dashboard');
            } catch (e) {
              console.error("Error resetting cash_extractions:", e);
              throw e;
            } finally {
              uiInterface.hideLoading();
            }
          },
          onResetCajaGeneralOnly: async () => {
            uiInterface.showLoading(true);
            try {
              const collRef = collection(db, 'accounting_entries');
              const snapshot = await getDocs(collRef);
              let batch = writeBatch(db);
              let count = 0;
              for (const docSnap of snapshot.docs) {
                batch.delete(docSnap.ref);
                count++;
                if (count % 100 === 0) {
                  await batch.commit();
                  batch = writeBatch(db);
                }
              }
              if (count % 100 !== 0) {
                await batch.commit();
              }

              try {
                await localDb.accounting_entries.where('collectionName').equals('accounting_entries').delete();
              } catch (err) {
                console.warn("Error clearing local accounting_entries IndexedDB:", err);
              }

              console.log("accounting_entries successfully reset.");
              navigateTo('dashboard');
            } catch (e) {
              console.error("Error resetting accounting_entries:", e);
              throw e;
            } finally {
              uiInterface.hideLoading();
            }
          },
          onResetCajaFrigorificoOnly: async () => {
            uiInterface.showLoading(true);
            try {
              const collRef = collection(db, 'frigorifico_entries');
              const snapshot = await getDocs(collRef);
              let batch = writeBatch(db);
              let count = 0;
              for (const docSnap of snapshot.docs) {
                batch.delete(docSnap.ref);
                count++;
                if (count % 100 === 0) {
                  await batch.commit();
                  batch = writeBatch(db);
                }
              }
              if (count % 100 !== 0) {
                await batch.commit();
              }

              try {
                await localDb.accounting_entries.where('collectionName').equals('frigorifico_entries').delete();
              } catch (err) {
                console.warn("Error clearing local frigorifico_entries IndexedDB:", err);
              }

              console.log("frigorifico_entries successfully reset.");
              navigateTo('dashboard');
            } catch (e) {
              console.error("Error resetting frigorifico_entries:", e);
              throw e;
            } finally {
              uiInterface.hideLoading();
            }
          },
          onReloadClients: loadSettingsData,
          onPriceShare: () => navigateTo('price-share'),
          onBack: () => navigateTo('dashboard')
        });
      };
      loadSettingsData();
      break;
    }
    case 'price-share': {
      document.body.classList.add('full-screen-view');
      uiInterface.showLoading(true);
      const loadPriceData = async () => {
        const prices = await clientRepository.getCategoryPrices();
        uiLib.renderPriceShare(content, { 
          prices, 
          onBack: () => {
            document.body.classList.remove('full-screen-view');
            navigateTo('settings');
          }
        });
      };
      loadPriceData();
      break;
    }

    case 'branch-pricing': {
      const renderPricingScreen = (pricingData) => {
        uiLib.BranchPricingUI.render(content, {
          branchesData: pricingData,
          onSavePrices: async (priceListId, pricesMap, hiddenIds) => {
            await publicBranchPricingApi.saveBranchPrices(db, priceListId, pricesMap, hiddenIds, currentUser?.email || 'ADMIN');
            cachedBranchPricing = await publicBranchPricingApi.fetchBranchPricingData(db);
          },
          onSaveMobileBranch: async (mobileData) => {
            await publicBranchPricingApi.saveMobileBranchData(db, mobileData, currentUser?.email || 'ADMIN');
            cachedBranchPricing = await publicBranchPricingApi.fetchBranchPricingData(db);
          },
          onSaveVisibility: async (branchId, isPublished) => {
            await publicBranchPricingApi.saveBranchVisibility(db, branchId, isPublished, currentUser?.email || 'ADMIN');
            cachedBranchPricing = await publicBranchPricingApi.fetchBranchPricingData(db);
          },
          onBack: () => navigateTo('dashboard')
        });
      };

      if (Array.isArray(cachedBranchPricing) && cachedBranchPricing.length > 0) {
        renderPricingScreen(cachedBranchPricing);
        break;
      }

      uiInterface.showLoading(true);
      const loadPricingView = async () => {
        try {
          const pricingData = await publicBranchPricingApi.fetchBranchPricingData(db, false);
          cachedBranchPricing = pricingData;
          uiInterface.hideLoading();
          renderPricingScreen(pricingData);
        } catch (err) {
          uiInterface.hideLoading();
          ToastService.error('Error al cargar datos de precios: ' + err.message);
        }
      };
      loadPricingView();
      break;
    }
    case 'welcome': {
      showPublicWelcome(Boolean(currentUser));
      break;
    }
    case 'welcome-config': {
      const renderWelcomeConfigScreen = (compConfig, pricingData) => {
        uiLib.WelcomeConfigUI.render(content, {
          companyConfig: compConfig,
          branches: pricingData,
          onSaveCompanyConfig: async (newBranding) => {
            await companyConfigApi.updateCompanyConfig(db, newBranding, currentUser?.email || 'ADMIN');
            cachedCompanyConfig = newBranding;
          },
          onSaveBranchPhoto: async (branchId, imageUrl) => {
            await publicBranchPricingApi.saveBranchPhoto(db, branchId, imageUrl, currentUser?.email || 'ADMIN');
            if (Array.isArray(cachedBranchPricing)) {
              const b = cachedBranchPricing.find(x => x.id === branchId);
              if (b) b.imageUrl = imageUrl;
            }
          },
          onNavigateWelcome: (currentConfig, currentBranches) => {
            if (currentConfig) cachedCompanyConfig = currentConfig;
            if (currentBranches) cachedBranchPricing = currentBranches;
            navigateTo('welcome');
          }
        });
      };

      if (cachedCompanyConfig && Array.isArray(cachedBranchPricing) && cachedBranchPricing.length > 0) {
        renderWelcomeConfigScreen(cachedCompanyConfig, cachedBranchPricing);
        break;
      }

      uiInterface.showLoading(true);
      const loadWelcomeConfigView = async () => {
        try {
          const [compConfig, pricingData] = await Promise.all([
            cachedCompanyConfig ? Promise.resolve(cachedCompanyConfig) : companyConfigApi.fetchCompanyConfig(db),
            (Array.isArray(cachedBranchPricing) && cachedBranchPricing.length > 0)
              ? Promise.resolve(cachedBranchPricing)
              : publicBranchPricingApi.fetchBranchPricingData(db, false)
          ]);
          cachedCompanyConfig = compConfig;
          cachedBranchPricing = pricingData;

          uiInterface.hideLoading();
          renderWelcomeConfigScreen(compConfig, pricingData);
        } catch (err) {
          uiInterface.hideLoading();
          ToastService.error('Error al cargar configuración de portada: ' + err.message);
        }
      };
      loadWelcomeConfigView();
      break;
    }
    case 'contact': {
      document.body.classList.remove('full-screen-view');
      content.innerHTML = `
        <div class="dashboard-header" style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 2rem;">
          <button id="back-to-dash" class="back-btn-m3" title="Volver al Dashboard">
            <svg viewBox="0 0 24 24"><path d="M20,11V13H8L13.5,18.5L12.08,19.92L4.16,12L12.08,4.08L13.5,5.5L8,11H20Z"></path></svg>
          </button>
          <h2 style="margin: 0;">Centro de Documentación Técnica</h2>
        </div>
        <div class="glass-card" id="contact-desktop-release-card" style="padding: 1.5rem 2rem; width: 100%; margin-bottom: 1.5rem; display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap;">
          <div>
            <h3 style="margin: 0 0 0.35rem 0; font-size: 1.05rem; font-weight: 600;">💻 Instalador Desktop Windows (.msi)</h3>
            <p id="contact-msi-status" style="margin: 0; font-size: 0.85rem; color: var(--text-muted);">Consultando disponibilidad del instalador...</p>
          </div>
          <button id="contact-download-msi-btn" class="btn-primary" disabled style="padding: 0.65rem 1.25rem; margin: 0; font-size: 0.85rem; border-radius: 10px; font-weight: 600;">
            ⬇️ Descargar .msi
          </button>
        </div>
        <div class="glass-card" style="padding: 2rem; width: 100%;">
          <div class="accordion">
            <!-- Sección Viajes -->
            <div class="accordion-item">
              <div class="accordion-header"><span>🚛 Gestión de Viajes y Métricas</span><i>▼</i></div>
              <div class="accordion-content">
                <p>La sección de viajes procesa datos operativos para generar reportes financieros precisos. Las métricas se calculan dinámicamente según los filtros de categoría seleccionados:</p>
                <div class="formula-card"><span class="tech-tag">Cálculo</span> Precio Promedio = Total Operación / ∑ Kg Limpios</div>
                <div class="formula-card"><span class="tech-tag">Cálculo</span> Precio c/ Comis. = (Total Operación + Comisión Agente) / ∑ Kg Limpios</div>
                <div class="formula-card"><span class="tech-tag">Cálculo</span> Peso Media Res Prom. = ∑ Kg Limpios / Total Unidades</div>
                <p>El sistema también monitorea la relación <strong>Factura vs. Operación</strong> para detectar desviaciones impositivas o administrativas.</p>
              </div>
            </div>

            <!-- Sección Simulador -->
            <div class="accordion-item">
              <div class="accordion-header"><span>🧮 Algoritmos del Simulador de Costo</span><i>▼</i></div>
              <div class="accordion-content">
                <p>El simulador utiliza un modelo de costos en cascada para proyectar la utilidad final basada en la logística y el rendimiento de faena:</p>
                <div class="formula-card"><span class="tech-tag">Logística</span> Kg Faena = Kg Vivos * (Rendimiento / 100)</div>
                <div class="formula-card"><span class="tech-tag">Hacienda</span> Costo Inic. (Carne) = Precio Vivo / (Rendimiento / 100)</div>
                <div class="formula-card"><span class="tech-tag">Flete</span> Costo Flete (Carne) = (Distancia * $/km) / Kg Faena</div>
                <div class="formula-card"><span class="tech-tag">Impuestos</span> Tasa Efectiva = Margen * (IIBB / 100)</div>
                <div class="formula-card"><span class="tech-tag">Venta</span> Factura Venta = Costo Final * Margen Ganancia</div>
                <div class="formula-card"><span class="tech-tag">Final</span> Utilidad Total = (Precio Venta - Costo Final) * Kg Faena</div>
                <p>Nota: El costo final se ajusta automáticamente mediante una base bruta dividida por la tasa impositiva residual para asegurar el margen neto proyectado.</p>
              </div>
            </div>

            <!-- Sección Datos Técnicos -->
            <div class="accordion-item">
              <div class="accordion-header"><span>📋 Parámetros de Carga Logística</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Valores predeterminados configurados para el transporte:</p>
                <ul>
                  <li><strong>Jaula Doble:</strong> 21,500 kg ($3,100 /km)</li>
                  <li><strong>Jaula Simple:</strong> 15,500 kg ($2,500 /km)</li>
                  <li><strong>Margen Operativo:</strong> 10% (Factor 1.1)</li>
                </ul>
              </div>
            </div>

            <!-- Sección Dashboard de Tendencias -->
            <div class="accordion-item">
              <div class="accordion-header"><span>📊 Dashboard de Tendencias Históricas</span><i>▼</i></div>
              <div class="accordion-content">
                <p>El Dashboard ofrece una vista analítica de rendimiento y precio promedio a lo largo del tiempo, con filtros por categoría y comisionista.</p>
                <div class="formula-card"><span class="tech-tag">Filtros</span> Seleccionar categorías (chips) para aislar datos por tipo de hacienda</div>
                <div class="formula-card"><span class="tech-tag">Gráficos</span> Tendencia de precio $/kg por viaje • Distribución por categoría • Evolución de volumen</div>
                <p>Los viajes en estado <strong>BORRADOR</strong> son excluidos automáticamente de todas las métricas y gráficos para garantizar la precisión del análisis.</p>
              </div>
            </div>

            <!-- Sección Exportación PDF -->
            <div class="accordion-item">
              <div class="accordion-header"><span>📄 Exportación de Reportes PDF</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Genera reportes profesionales listos para compartir por WhatsApp o email directamente desde la app.</p>
                <div class="formula-card"><span class="tech-tag">Acceso</span> Tocar el botón 📄 en la esquina superior derecha del header</div>
                <div class="formula-card"><span class="tech-tag">Opciones</span> Selección por últimos N viajes o por rango de fechas</div>
                <p>Los borradores nunca se incluyen en los reportes exportados. El PDF se genera con <strong>jsPDF</strong> y se descarga automáticamente.</p>
              </div>
            </div>

            <!-- Sección Inteligencia de Mercado -->
            <div class="accordion-item">
              <div class="accordion-header"><span>📈 Inteligencia de Mercado (MAG)</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Compara tus costos de compra contra los precios de referencia del Mercado Agroganadero (MAG) en tiempo real.</p>
                <div class="formula-card"><span class="tech-tag">Cálculo</span> Brecha (%) = ((Tu Precio - Precio MAG) / Precio MAG) × 100</div>
                <div class="formula-card"><span class="tech-tag">Lectura</span> 🟢 Verde = comprás por debajo del mercado • 🔴 Rojo = comprás por encima</div>
                <p>Esta tarjeta aparece automáticamente cuando filtras por una sola categoría.</p>
              </div>
            </div>

            <!-- Sección Tarjetas de Productor -->
            <div class="accordion-item">
              <div class="accordion-header"><span>👤 Tarjetas de Productor</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Cada viaje muestra una tarjeta detallada por productor con información fiscal y operativa.</p>
                <div class="formula-card"><span class="tech-tag">Identidad</span> Nombre, CUIT y CBU (si existen en la app KMP)</div>
                <div class="formula-card"><span class="tech-tag">Impuestos</span> IVA y Ganancias sumados de todos los productos del productor</div>
                <p>Los badges <span style="color: #3b82f6;">IVA</span> y <span style="color: #f59e0b;">Ganarias</span> aparecen solo si el valor es mayor a cero.</p>
              </div>
            </div>

            <!-- NUEVA SECCIÓN: Procesamiento de Faena (PDF) -->
            <div class="accordion-item">
              <div class="accordion-header"><span>📂 Procesamiento de Faena (PDF)</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Automatiza la carga de datos extrayendo información directamente de los reportes de faena de los frigoríficos.</p>
                <div class="formula-card"><span class="tech-tag">Vínculo</span> Búsqueda por <strong>CUIT</strong> y <strong>Fecha</strong> (±7 días) para asignar los kilos al viaje correspondiente.</div>
                <div class="formula-card"><span class="tech-tag">Deduplicación</span> Los archivos ya procesados se omiten automáticamente para evitar duplicar stock.</div>
                <p>El sistema divide cada registro en <strong>dos medias reses</strong> independientes para un control de inventario preciso.</p>
              </div>
            </div>

            <!-- NUEVA SECCIÓN: Módulo de Consumo y Stock -->
            <div class="accordion-item">
              <div class="accordion-header"><span>🥩 Módulo de Consumo y Stock</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Gestión dinámica del inventario de piezas faenadas y control de salidas a clientes.</p>
                <div class="formula-card"><span class="tech-tag">Despacho</span> Seleccionar piezas -> Ingresar Destino -> "🚚 Salida". La pieza pasa de Disponible a Despachada.</div>
                <p>Visualiza el total de kilos "colgados" y el conteo de piezas por categoría en tiempo real.</p>
              </div>
            </div>
            
            <!-- NUEVA SECCIÓN: Gestión de Cámaras de Frío -->
            <div class="accordion-item">
              <div class="accordion-header"><span>❄️ Gestión de Cámaras de Frío</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Sistema de trazabilidad de ubicación para el acopio de medias reses con control de movimientos:</p>
                <div class="formula-card"><span class="tech-tag">Movimientos</span> Seleccionar stock -> "Mover a [Cámara]" -> "Mover". Se registra historial (Log).</div>
                <div class="formula-card"><span class="tech-tag">Trazabilidad</span> Cada pieza guarda su historial completo de ubicaciones anteriores.</div>
                <p>Asegura que el personal sepa exactamente qué mercadería hay en cada sector de frío.</p>
              </div>
            </div>
            
            <!-- NUEVA SECCIÓN: Gestión de Clientes y Cuentas Corrientes -->
            <div class="accordion-item">
              <div class="accordion-header"><span>👥 Gestión de Clientes y Cuentas Corrientes</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Módulo centralizado para la administración de clientes, control de saldos pendientes y análisis de precio promedio:</p>
                <div class="formula-card"><span class="tech-tag">Débito Automático</span> Al despachar mercadería, se genera una <strong>DEUDA</strong>: Monto = Kg × Precio Categoría.</div>
                <div class="formula-card"><span class="tech-tag">Saldo</span> Saldo Pendiente = ∑ Deuda (Despachos) - ∑ Haber (Pagos)</div>
                <div class="formula-card"><span class="tech-tag">Análisis</span> <strong>Precio Promedio</strong> = Compara el Precio Real por Kg (venta externa) vs lo despachado automáticamente.</div>
                <p>Los pagos e imputaciones se registran manualmente desde la ficha individual de cada cliente, con un historial completo de operaciones.</p>
              </div>
            </div>

            <!-- NUEVA SECCIÓN: Placa de Precios -->
            <div class="accordion-item">
              <div class="accordion-header"><span>📲 Placa de Precios y Cotizaciones</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Herramienta diseñada para generar listas de precios visualmente atractivas listas para compartir.</p>
                <div class="formula-card"><span class="tech-tag">Diseño</span> Renderizado en vivo con animaciones y modo presentación a pantalla completa (Full Screen).</div>
                <div class="formula-card"><span class="tech-tag">Compartir</span> Generación de captura rápida mediante el botón de exportación integrado en la vista.</div>
                <p>Los precios exhibidos se alimentan de la "Configuración General" administrada por los perfiles jerárquicos.</p>
              </div>
            </div>

            <!-- SECCIÓN: Gestión de Cheques – Documentación completa -->
            <div class="accordion-item">
              <div class="accordion-header"><span>💸 Gestión Integral de Cheques – Proceso y Cálculos</span><i>▼</i></div>
              <div class="accordion-content">

                <p>El módulo de cheques permite administrar el ciclo de vida completo de cheques de pago diferido (físicos o eCheqs): desde la compra a un vendedor hasta la venta o acreditación, registrando automáticamente todos los cálculos financieros.</p>

                <h4 style="margin: 1.25rem 0 0.5rem; color: var(--primary);">📥 Proceso de Compra (Ingreso al Sistema)</h4>
                <p>Al registrar una compra se cargan los siguientes datos:</p>
                <div class="formula-card"><span class="tech-tag">Datos del Cheque</span> Banco · Número de cheque · Valor Nominal · Fecha de Emisión · Fecha de Recepción · Fecha de Pago · Días de Clearing</div>
                <div class="formula-card"><span class="tech-tag">Datos del Librador</span> Nombre / Razón Social · CUIT del librador. El botón <strong>BCRA</strong> copia el CUIT y abre la Central de Deudores del BCRA para verificar la situación crediticia del firmante.</div>
                <div class="formula-card"><span class="tech-tag">Compra (Origen)</span> Vendedor (contacto del sistema) · Pesificación (%) · Interés Mensual (%)</div>

                <p>Con esos datos el sistema calcula automáticamente:</p>
                <div class="formula-card"><span class="tech-tag">Días Totales</span> Días = (Fecha de Pago − Fecha de Recepción) + Clearing</div>
                <div class="formula-card"><span class="tech-tag">Neto Compra</span> Neto Compra = Nominal − (Nominal × Pesif.%) − (Nominal × InterésMensual% / 30 × Días)</div>
                <div class="formula-card"><span class="tech-tag">Descuento Compra</span> Descuento = Nominal − Neto Compra → es la ganancia capturada en el momento de comprar, independientemente de si luego se vende o cobra directamente.</div>

                <h4 style="margin: 1.25rem 0 0.5rem; color: var(--success);">📤 Proceso de Venta (Salida del Sistema)</h4>
                <p>Cuando el cheque se vende a un tercero se registra el lado de venta con:</p>
                <div class="formula-card"><span class="tech-tag">Venta (Destino)</span> Comprador · Pesificación (%) · Interés Mensual (%) · Estado · Motivo de retorno (si aplica)</div>
                <div class="formula-card"><span class="tech-tag">Neto Venta</span> Neto Venta = Nominal − (Nominal × Pesif.%) − (Nominal × InterésMensual% / 30 × Días)</div>
                <div class="formula-card"><span class="tech-tag">Ganancia Realizada</span> Ganancia = Neto Venta − Neto Compra → el spread entre lo que se pagó y lo que se cobró por el cheque.</div>

                <p><strong>Ejemplo numérico:</strong> Cheque de $100.000 a 60 días.</p>
                <div class="formula-card"><span class="tech-tag">Compra</span> Pesif. 1% + Interés 2%/mes → Neto Compra = $100.000 − $1.000 − $4.000 = <strong>$95.000</strong></div>
                <div class="formula-card"><span class="tech-tag">Venta</span> Pesif. 0.5% + Interés 1.5%/mes → Neto Venta = $100.000 − $500 − $3.000 = <strong>$96.500</strong></div>
                <div class="formula-card"><span class="tech-tag">Ganancia</span> $96.500 − $95.000 = <strong>$1.500 (spread)</strong></div>

                <h4 style="margin: 1.25rem 0 0.5rem; color: var(--primary);">🔄 Ciclo de Vida y Estados</h4>
                <div class="formula-card"><span class="tech-tag">EN CARTERA</span> Cheque comprado, sin venta activa. Período de espera hasta la fecha de pago.</div>
                <div class="formula-card"><span class="tech-tag">🔔 PAGO EN Xd</span> La fecha de pago se acerca en los próximos 10 días. Aviso preventivo.</div>
                <div class="formula-card"><span class="tech-tag">✅ DISPONIBLE</span> La fecha de pago ya pasó y el cheque está dentro del período de gracia de 30 días del BCRA. Se puede cobrar o seguir negociando.</div>
                <div class="formula-card"><span class="tech-tag">⏳ PRÓXIMO A VENCER</span> Quedan 10 días o menos del período de gracia de 30 días. <strong>Urgente:</strong> gestionar antes del vencimiento definitivo.</div>
                <div class="formula-card"><span class="tech-tag">⛔ VENCIDO</span> Pasaron los 30 días de gracia desde la fecha de pago. El cheque ya no es cobrable de forma ordinaria.</div>
                <div class="formula-card"><span class="tech-tag">DEVUELTO</span> El cheque fue rechazado por el comprador y regresó a Cartera. Puede ser renegociado o gestionado con el librador.</div>
                <div class="formula-card"><span class="tech-tag">VENDIDO</span> Operación completa. La ganancia realizada se acumula en el total de la sección.</div>
                <div class="formula-card"><span class="tech-tag">RECHAZADO</span> Cheque sin fondos o con problema bancario. Queda en Operaciones Realizadas sin ganancia.</div>

                <h4 style="margin: 1.25rem 0 0.5rem; color: var(--success);">📊 Indicadores del Panel</h4>
                <div class="formula-card"><span class="tech-tag">Ganancia Vendida</span> Suma de <code>profit</code> de todos los cheques con estado VENDIDO. Solo incluye ganancias ya realizadas.</div>
                <div class="formula-card"><span class="tech-tag">Desc. en Cartera</span> Suma de los descuentos de compra (Nominal − Neto Compra) de todos los cheques aún en cartera. Representa la ganancia potencial ya capturada pero no realizada.</div>
                <div class="formula-card"><span class="tech-tag">Capital en Cartera</span> Suma del Valor Nominal de todos los cheques en cartera. Indica la exposición nominal total.</div>

                <h4 style="margin: 1.25rem 0 0.5rem; color: var(--primary);">⚡ Operaciones Masivas</h4>
                <div class="formula-card"><span class="tech-tag">Compra Masiva</span> Permite cargar múltiples cheques en una sola sesión con datos comunes compartidos (vendedor, pesificación, intereses) y datos individuales por cheque (banco, número, nominal, fechas, librador, CUIT).</div>
                <div class="formula-card"><span class="tech-tag">Venta Masiva</span> Seleccionar múltiples cheques de la tabla de Cartera con los checkboxes y aplicar condiciones de venta unificadas a todo el lote simultáneamente.</div>

                <h4 style="margin: 1.25rem 0 0.5rem; color: var(--primary);">⚖️ Marco Regulatorio BCRA</h4>
                <div class="formula-card"><span class="tech-tag">Período de Gracia</span> El BCRA establece un período de 30 días corridos después de la fecha de pago para presentar el cheque al cobro. Pasado ese plazo, el cheque prescribe.</div>
                <div class="formula-card"><span class="tech-tag">Central de Deudores</span> Disponible en <strong>bcra.gob.ar/situacion-crediticia</strong>. Permite verificar el historial crediticio del firmante (librador) antes de aceptar un cheque. El sistema facilita el acceso con un solo clic desde el formulario.</div>

              </div>
            </div>

            <!-- NUEVA SECCIÓN: Caja General y Contabilidad -->
            <div class="accordion-item">
              <div class="accordion-header"><span>💰 Caja General y Arqueo Físico</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Sistema contable principal para asentar ingresos, egresos, anticipos impositivos y reportes de liquidez bruta.</p>
                <div class="formula-card"><span class="tech-tag">Balance</span> Sistema de registro por partida simple con Saldos arrastrados dinámicamente.</div>
                <div class="formula-card"><span class="tech-tag">Arqueo Visual</span> "Validación Física" con sumatoria de denominación de billetes para control de caja frente a desfasajes operacionales.</div>
                <p>Permite exportación avanzada directa a Microsoft Excel (.XLSX) con tablas debidamente ordenadas.</p>
              </div>
            </div>

            <!-- NUEVA SECCIÓN: Caja Frigorífico -->
            <div class="accordion-item">
              <div class="accordion-header"><span>🏢 Caja Frigorífico</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Contabilidad paralela específica y cerrada, dedicada al establecimiento o planta matadero.</p>
                <div class="formula-card"><span class="tech-tag">Objetivo</span> Aislar impositivamente los gastos operativos estructurales (mantenimiento, servicios directos) de la rentabilidad cárnica.</div>
                <p>Comparte la misma topología de arqueo, filtros avanzados para cierres contables y la arquitectura base de la Contabilidad General.</p>
              </div>
            </div>
            
            <!-- NUEVA SECCIÓN: Gestión de Accesos (RBAC) -->
            <div class="accordion-item">
              <div class="accordion-header"><span>🔐 Control de Privilegios y Roles (RBAC)</span><i>▼</i></div>
              <div class="accordion-content">
                <p>Sistema de gestión de accesos basado en roles para asegurar la información de la plataforma.</p>
                <div class="formula-card"><span class="tech-tag">Admin</span> Acceso total. <span class="tech-tag">Operario</span> Escritura limitada (despachos/stock). <span class="tech-tag">Visor</span> Solo lectura.</div>
                <p>El primer usuario es ADMIN automáticamente. Los nuevos registros son VISOR por defecto.</p>
              </div>
            </div>
          </div>
          <div style="text-align: center; margin-top: 3rem; padding-top: 2rem; border-top: 1px solid var(--border);">
            <p style="color: var(--text-muted);">Soporte: jmiguelhsg@gmail.com</p>
          </div>
        </div>
      `;
      content.querySelector('#back-to-dash').onclick = () => navigateTo('dashboard');
      (() => {
        const msiStatusEl = content.querySelector('#contact-msi-status');
        const msiBtn = content.querySelector('#contact-download-msi-btn');
        if (!msiStatusEl || !msiBtn) return;
        let latestMeta = null;

        (async () => {
          try {
            const token = currentUser ? await currentUser.getIdToken() : null;
            if (!token) {
              msiStatusEl.textContent = 'Iniciá sesión para verificar y descargar el instalador.';
              return;
            }
            const resp = await fetch('/api/desktop-release', {
              headers: { Authorization: `Bearer ${token}` }
            });
            if (!resp.ok) {
              msiStatusEl.textContent = 'No se pudo consultar el instalador en este servidor.';
              return;
            }
            const data = await resp.json();
            if (!data.available) {
              msiStatusEl.textContent = 'Todavía no hay ningún instalador .msi publicado.';
              return;
            }
            latestMeta = data;
            const sizeMb = (data.sizeBytes / (1024 * 1024)).toFixed(1);
            const dateStr = new Date(data.updatedAt).toLocaleString('es-AR');
            msiStatusEl.textContent = `${data.fileName} · ${sizeMb} MB · Actualizado: ${dateStr}`;
            msiBtn.disabled = false;
          } catch {
            msiStatusEl.textContent = 'No se pudo verificar disponibilidad del instalador.';
          }
        })();

        msiBtn.onclick = async () => {
          if (!latestMeta) return;
          msiBtn.disabled = true;
          msiBtn.textContent = 'Descargando...';
          try {
            const token = currentUser ? await currentUser.getIdToken() : null;
            if (!token) throw new Error('Sesión expirada.');
            const resp = await fetch(latestMeta.downloadUrl || '/api/desktop-release/download', {
              headers: { Authorization: `Bearer ${token}` }
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const blob = await resp.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = latestMeta.fileName || 'fabrica-latest.msi';
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            ToastService.success(`Descarga iniciada: ${latestMeta.fileName}`);
          } catch (e) {
            ToastService.error('Error al descargar el instalador: ' + e.message);
          } finally {
            msiBtn.textContent = '⬇️ Descargar .msi';
            msiBtn.disabled = !latestMeta;
          }
        };
      })();
      content.querySelectorAll('.accordion-header').forEach(header => {
        header.addEventListener('click', () => {
          const item = header.parentElement;
          const isActive = item.classList.contains('active');
          content.querySelectorAll('.accordion-item').forEach(i => i.classList.remove('active'));
          if (!isActive) item.classList.add('active');
        });
      });
      break;
    }
    case 'logout': signOut(auth); break;
    default: content.textContent = 'Vista no encontrada';
    }
  };

  performNavigationRender();
}



themeToggle.addEventListener('click', () => {
  document.body.classList.toggle('dark');
  themeToggle.textContent = document.body.classList.contains('dark') ? '☀️' : '🌙';
});

menuToggle.addEventListener('click', () => {
  if (window.innerWidth <= 768) {
    if (kmpSidebar) kmpSidebar.removeAttribute('collapsed');
    document.body.classList.toggle('sidebar-open');
  } else {
    const nextCollapsed = !document.body.classList.contains('sidebar-collapsed');
    setSidebarCollapsed(nextCollapsed);
  }
});

const exportBtn = document.getElementById('export-pdf');
if (exportBtn) {
  exportBtn.addEventListener('click', () => {
    if (currentActiveView === 'travels') {
      travelPresenter.openExportOptions();
    } else if (currentActiveView === 'daily-cash-closings') {
      const dayExportBtn = document.getElementById('btn-export-day-excel');
      if (dayExportBtn) {
        dayExportBtn.click();
      } else {
        ToastService.info('Selecciona un cierre diario en la lista para exportar su informe Excel.');
      }
    } else {
      travelPresenter.openExportOptions();
    }
  });
}

// Event listener for in-screen navigation (like back buttons)
window.addEventListener('nav:dashboard', () => navigateTo('dashboard'));
