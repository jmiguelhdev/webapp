// src/adapters/presenters/ConsumptionPresenter.js
import { debounce } from '../../utils.js';
import { db } from '../../firebase.js';
import { GetStockSummary } from '../../domain/usecases/GetStockSummary.js';
import { ClientAccount } from '../../domain/entities/ClientAccount.js';
import {
  extractTitularOptions,
  filterFaenaByTitulares
} from '../../domain/usecases/CalculateFaenaDispatchAnalytics.js';
import {
  findCarcassByScanCode,
  getCarcassStatusMeta,
  isDispatchedLikeStatus,
  isTerminalCarcassStatus,
  normalizeFaenaSearchText
} from '../../domain/utils/faenaSyncHelpers.js';
import { SyncService } from '../../frameworks/services/SyncService.js';
import { ToastService } from '../../frameworks/ui/components/ToastService.js';
import { fetchMasterPin } from '../api/SecurityConfigApi.js';

/**
 * Presenter para la gestión del stock e inventario de faena de medias reses (Consumos y Despachos).
 * Alineado con `FaenaStockViewModel` de Fabrica KMP:
 * - Filtros combinables (Categoría, Cámara, Tropa, multi-selección de Titular, búsqueda ampliada)
 * - Escaneo rápido de código de barras (pistola USB / ingreso manual)
 * - Acción "Marcar como Consumidas" (medias reses y achuras) sin despacho ni deuda
 * - Gestión de borradores (cancelación en lote y retiro individual)
 * - Anulación de despachos confirmados con PIN maestro y devolución en cuenta corriente
 * - Sincronización delta selectiva de Faena bajo demanda
 */
export class ConsumptionPresenter {
  /**
   * @param {Object} travelRepository - Repositorio de faena y viajes logísticos.
   * @param {Object} ui - Interfaz unificada de usuario para manipular el DOM.
   * @param {Object} clientRepository - Repositorio de clientes para precios y cuentas corrientes.
   */
  constructor(travelRepository, ui, clientRepository) {
    this.travelRepository = travelRepository;
    this.clientRepository = clientRepository;
    this.ui = ui;
    this.allFaenas = [];
    this.clients = [];
    this.categoryPrices = {};
    this.camarasList = [];
    this.achurasItems = [];
    this.titularOptionsCache = [];
    this.userRole = null;

    this.state = {
      activeTab: 'STOCK', // 'STOCK' | 'DRAFTS' | 'HISTORY' | 'ACHURAS' | 'MANUAL_ENTRY'
      selectedIds: new Set(),
      selectedAchuraIds: new Set(),
      destinationInput: '',
      categoryPriceInputs: {}, // { 'NOVILLO': '5100', 'VACA': '3200', ... }
      sortOrder: 'asc',
      stockSearch: '',
      tropaFilter: 'ALL', // 'ALL' | specific tropa number
      categoryFilter: 'ALL',
      camaraFilter: 'ALL', // 'ALL' | specific camara name
      selectedTitulares: [],
      isSyncingFaena: false,
      lastFaenaSyncAt: 0,
      historyFilters: {
        destination: '',
        date: '',
        search: ''
      }
    };

    this.debouncedStockSearch = debounce((val) => {
      this.state.stockSearch = val;
      this.updateView();
    }, 300);

    this.debouncedHistorySearch = debounce((val) => {
      this.state.historyFilters.search = val;
      this.updateView();
    }, 300);

    this.getStockSummary = new GetStockSummary();
  }

  setUserRole(role) {
    this.userRole = role;
  }

  canMarkAsConsumed() {
    return this.userRole === 'ADMIN' || this.userRole === 'SUPERVISOR';
  }

  async loadFaenas(uid, silent = false) {
    this.currentUid = uid;
    const hasMemoryCache = Array.isArray(this.allFaenas) && this.allFaenas.length > 0;
    if (hasMemoryCache && !silent) {
      this.updateView();
      silent = true;
    }
    if (!silent) this.ui.showLoading();
    try {
      const [
        allFaenas,
        clients,
        categoryPrices,
        camarasList,
        achurasItems,
        travels,
        lastFaenaSyncAt
      ] = await Promise.all([
        this.travelRepository.getFaenaStock(uid),
        this.clientRepository.getClients(),
        this.clientRepository.getCategoryPrices(),
        this.clientRepository.getCamaras().then(res => res || []),
        this.travelRepository.fetchAchurasStock(uid),
        this.travelRepository.fetchTravels(uid).catch(() => []),
        SyncService.getFaenaLastSyncTime().catch(() => 0)
      ]);

      this.allFaenas = allFaenas || [];
      this.clients = clients || [];
      this.categoryPrices = categoryPrices || {};
      this.camarasList = camarasList || [];
      this.achurasItems = achurasItems || [];
      this.travels = travels || [];
      this.state.lastFaenaSyncAt = lastFaenaSyncAt || 0;

      // Sort desc by creation/faena date
      this.allFaenas.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      // Pre-compute filtered sets (incluye RECEIVED en historial y excluye CONSUMED del stock activo)
      this.stockCache = this.allFaenas.filter(f => f.status === 'AVAILABLE');
      this.draftCache = this.allFaenas.filter(f => f.status === 'DRAFT');
      this.historyCache = this.allFaenas.filter(f => isDispatchedLikeStatus(f.status));

      // Limpiar IDs seleccionados que ya no existen en stock disponible / achuras disponibles
      const availableIdSet = new Set(this.stockCache.map(f => f.id));
      for (const id of Array.from(this.state.selectedIds)) {
        if (!availableIdSet.has(id)) this.state.selectedIds.delete(id);
      }
      const availableAchuraSet = new Set(this.achurasItems.map(a => a.id));
      for (const id of Array.from(this.state.selectedAchuraIds)) {
        if (!availableAchuraSet.has(id)) this.state.selectedAchuraIds.delete(id);
      }

      // Opciones de Titular (multi-selección con conteos, "Sin titular" al final)
      this.titularOptionsCache = extractTitularOptions(this.stockCache, this.historyCache);

      this.allTropasCache = [...new Set(this.allFaenas.map(f => String(f.tropa || '')).filter(Boolean))]
        .sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0));

      this.finishedTropasCache = this.allTropasCache.filter(tropa => {
        const members = this.allFaenas.filter(f => String(f.tropa || '') === tropa);
        return members.length > 0 && members.every(f => isTerminalCarcassStatus(f.status));
      });

      this.updateView();
    } catch (e) {
      console.error('Error loading faena stock:', e);
    } finally {
      if (!silent) this.ui.hideLoading();
    }
  }

  /**
   * Fuerza una sincronización delta selectiva del módulo de Faena (solo faenas_detalle, achuras y configs).
   */
  async syncFaenaNow(uid) {
    if (this.state.isSyncingFaena) return;
    this.state.isSyncingFaena = true;
    this.updateView();
    try {
      const result = await SyncService.syncFaena(uid, { force: true });
      this.state.lastFaenaSyncAt = await SyncService.getFaenaLastSyncTime().catch(() => Date.now());
      await this.loadFaenas(uid, true);

      const synced = (result?.faenasCount || 0) + (result?.achurasCount || 0);
      if (synced > 0) {
        ToastService.success(`Sincronización completa: ${synced} registro(s) actualizado(s).`);
      } else {
        ToastService.info('Stock de Faena al día (sin cambios nuevos en la nube).');
      }
    } catch (e) {
      console.error('Error en syncFaenaNow:', e);
      ToastService.error(`Error al sincronizar Faena: ${e.message || e}`);
    } finally {
      this.state.isSyncingFaena = false;
      this.updateView();
    }
  }

  toggleTab(tab) {
    this.state.activeTab = tab;
    this.state.selectedIds.clear();
    this.state.selectedAchuraIds.clear();
    this.updateView();
  }

  toggleSelection(id) {
    if (this.state.selectedIds.has(id)) {
      this.state.selectedIds.delete(id);
    } else {
      this.state.selectedIds.add(id);
    }
    this._autoSuggestPrice();
    this.updateView();
  }

  selectAll(ids) {
    ids.forEach(id => this.state.selectedIds.add(id));
    this._autoSuggestPrice();
    this.updateView();
  }

  clearSelection() {
    this.state.selectedIds.clear();
    this.state.categoryPriceInputs = {};
    this.updateView();
  }

  toggleAchuraSelection(id) {
    if (this.state.selectedAchuraIds.has(id)) {
      this.state.selectedAchuraIds.delete(id);
    } else {
      this.state.selectedAchuraIds.add(id);
    }
    this.updateView();
  }

  selectAllAchuras(ids) {
    ids.forEach(id => this.state.selectedAchuraIds.add(id));
    this.updateView();
  }

  clearAchurasSelection() {
    this.state.selectedAchuraIds.clear();
    this.updateView();
  }

  setDestination(val) {
    this.state.destinationInput = val;
  }

  setCategoryPrice(cat, val) {
    this.state.categoryPriceInputs = { ...this.state.categoryPriceInputs, [cat]: val };
  }

  _autoSuggestPrice() {
    const selectedItems = this.allFaenas.filter(f => this.state.selectedIds.has(f.id));
    const newPrices = { ...this.state.categoryPriceInputs };
    selectedItems.forEach(item => {
      const cat = item.standardizedCategory || 'OTRO';
      if (!newPrices[cat] && this.categoryPrices[cat]) {
        newPrices[cat] = String(this.categoryPrices[cat]);
      }
    });
    this.state.categoryPriceInputs = newPrices;
  }

  toggleSort() {
    this.state.sortOrder = this.state.sortOrder === 'asc' ? 'desc' : 'asc';
    this.updateView();
  }

  setStockSearch(val) {
    this.state.stockSearch = val;
    this.debouncedStockSearch(val);
  }

  setCategoryFilter(cat) {
    this.state.categoryFilter = cat;
    this.state.selectedIds.clear();
    this.updateView();
  }

  setTropaFilter(tropa) {
    this.state.tropaFilter = tropa;
    this.state.selectedIds.clear();
    this.updateView();
  }

  setCamaraFilter(camara) {
    this.state.camaraFilter = camara;
    this.state.selectedIds.clear();
    this.updateView();
  }

  toggleTitularFilter(titular) {
    const current = new Set(this.state.selectedTitulares || []);
    if (current.has(titular)) {
      current.delete(titular);
    } else {
      current.add(titular);
    }
    this.state.selectedTitulares = Array.from(current);
    this.state.selectedIds.clear();
    this.updateView();
  }

  setSelectedTitulares(titulares) {
    this.state.selectedTitulares = Array.isArray(titulares) ? [...titulares] : [];
    this.state.selectedIds.clear();
    this.updateView();
  }

  clearAllStockFilters() {
    this.state.categoryFilter = 'ALL';
    this.state.camaraFilter = 'ALL';
    this.state.tropaFilter = 'ALL';
    this.state.selectedTitulares = [];
    this.state.stockSearch = '';
    this.updateView();
  }

  /**
   * Procesa un código escaneado (pistola USB o ingreso manual) con feedback de estado equivalente a Fabrica KMP.
   */
  submitBarcodeScan(rawCode) {
    const code = String(rawCode || '').trim();
    if (!code) return;

    const match = findCarcassByScanCode(this.allFaenas, code);
    if (!match) {
      ToastService.warning(`No se encontró ninguna media res para el código "${code}".`);
      return;
    }

    const status = String(match.status || 'AVAILABLE').toUpperCase();
    const label = `Tr. ${match.tropa || '-'} · Garrón #${match.garron || '-'} (${(Number(match.kg) || 0).toFixed(1)} kg)`;

    if (status === 'AVAILABLE') {
      if (this.state.selectedIds.has(match.id)) {
        ToastService.info(`Ya estaba seleccionada: ${label}`);
      } else {
        this.state.selectedIds.add(match.id);
        this._autoSuggestPrice();
        this.updateView();
        ToastService.success(`Seleccionada: ${label}`);
      }
      return;
    }

    if (status === 'DRAFT') {
      ToastService.warning(`${label} ya está en borrador para "${match.destination || 'Destino'}".`);
    } else if (status === 'DISPATCHED') {
      ToastService.warning(`${label} ya fue despachada a "${match.destination || 'Destino'}".`);
    } else if (status === 'RECEIVED') {
      ToastService.warning(`${label} ya fue recibida en sucursal "${match.destinationButcheryName || match.destination || 'Sucursal'}".`);
    } else if (status === 'CONSUMED') {
      ToastService.warning(`${label} ya fue marcada como consumida (histórico).`);
    } else {
      const meta = getCarcassStatusMeta(status);
      ToastService.warning(`${label} no está disponible (Estado: ${meta.label}).`);
    }
  }

  async moveSelectedToCamara(uid, camaraId) {
    if (this.state.selectedIds.size === 0 || !camaraId) return;

    this.ui.showLoading();
    try {
      const selectedItems = this.allFaenas.filter(i => this.state.selectedIds.has(i.id));
      const recordsInfo = selectedItems.map(item => ({
        id: item.id,
        fromCamaraId: item.camaraId || null
      }));

      await this.travelRepository.moveFaenasToCamara(uid, recordsInfo, camaraId);

      this.state.selectedIds.clear();
      await this.loadFaenas(uid, true);
      ToastService.success(`${recordsInfo.length} media(s) res(es) trasladada(s) a ${camaraId}.`);
    } catch (e) {
      console.error(e);
      ToastService.error(`Error al mover a cámara: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  /**
   * Marca las medias reses seleccionadas como CONSUMED sin generar despacho ni cuenta corriente.
   */
  async markSelectedAsConsumed(uid, reason) {
    if (!this.canMarkAsConsumed()) {
      ToastService.error('Solo Administradores o Supervisores pueden marcar medias reses como consumidas.');
      return;
    }
    if (this.state.selectedIds.size === 0) return;

    const selectedItems = this.stockCache.filter(i => this.state.selectedIds.has(i.id));
    if (selectedItems.length === 0) {
      ToastService.warning('No hay medias reses disponibles seleccionadas.');
      return;
    }

    this.ui.showLoading();
    try {
      const operator = this.userRole || 'ADMIN';
      const result = await this.travelRepository.markCarcassesAsConsumed(uid, selectedItems, reason, operator);
      this.state.selectedIds.clear();
      this.state.categoryPriceInputs = {};
      await this.loadFaenas(uid, true);
      ToastService.success(
        `${result.consumedCount} media(s) res(es) marcada(s) como consumidas sin generar despacho ni cuenta corriente.`
      );
    } catch (e) {
      console.error('Error marcando como consumidas:', e);
      ToastService.error(`Error al marcar como consumidas: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  /**
   * Marca lotes de achuras seleccionados como consumidos (availableQuantity = 0) sin generar deuda.
   */
  async markAchurasAsConsumed(uid, lotIds, reason) {
    if (!this.canMarkAsConsumed()) {
      ToastService.error('Solo Administradores o Supervisores pueden marcar achuras como consumidas.');
      return;
    }
    const idSet = new Set(lotIds || Array.from(this.state.selectedAchuraIds));
    const targetLots = this.achurasItems.filter(l => idSet.has(l.id) && (Number(l.availableQuantity) || 0) > 0);
    if (targetLots.length === 0) {
      ToastService.warning('Selecciona al menos un lote de achuras con stock disponible.');
      return;
    }

    this.ui.showLoading();
    try {
      const result = await this.travelRepository.markAchurasAsConsumed(uid, targetLots, reason);
      this.state.selectedAchuraIds.clear();
      await this.loadFaenas(uid, true);
      ToastService.success(
        `${result.consumedLotsCount} lote(s) (${result.totalJuegos} juegos) marcado(s) como consumidos sin generar deuda.`
      );
    } catch (e) {
      console.error('Error marcando achuras como consumidas:', e);
      ToastService.error(`Error al marcar achuras como consumidas: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  async dispatchSelected(uid) {
    if (this.state.selectedIds.size === 0) return;
    const dest = this.state.destinationInput.trim();
    if (!dest) {
      ToastService.warning('Debes ingresar un Destino / Cliente para despachar las reses.');
      return;
    }

    const selectedItems = this.allFaenas.filter(i => this.state.selectedIds.has(i.id));
    const byCategory = {};
    selectedItems.forEach(item => {
      const cat = item.standardizedCategory || 'OTRO';
      if (!byCategory[cat]) byCategory[cat] = { items: [], kg: 0 };
      byCategory[cat].items.push(item);
      byCategory[cat].kg += item.kg || 0;
    });

    for (const cat of Object.keys(byCategory)) {
      const price = parseFloat(this.state.categoryPriceInputs[cat]);
      if (isNaN(price) || price <= 0) {
        ToastService.warning(`Debes ingresar un precio válido para la categoría ${cat}.`);
        return;
      }
      byCategory[cat].price = price;
      byCategory[cat].subtotal = byCategory[cat].kg * price;
    }

    const totalDebt = Object.values(byCategory).reduce((s, c) => s + c.subtotal, 0);
    const totalKg = selectedItems.reduce((s, i) => s + (i.kg || 0), 0);
    const catSummary = Object.entries(byCategory)
      .map(([cat, d]) => `${cat}: ${d.kg.toFixed(1)} kg × $${d.price} = $${d.subtotal.toLocaleString()}`)
      .join('\n');

    if (this.userRole === 'OPERARIO') {
      if (!confirm(`¿Confirmar PREPARACIÓN (Borrador) de ${selectedItems.length} piezas a "${dest}"?\n(Un administrador deberá validarlo luego)`)) return;
      this.ui.showLoading();
      try {
        const idsArray = Array.from(this.state.selectedIds);
        const draftPrices = {};
        for (const cat of Object.keys(byCategory)) {
          draftPrices[cat] = byCategory[cat].price;
        }
        await this.travelRepository.prepareFaenas(uid, idsArray, {
          status: 'DRAFT',
          destination: dest,
          draftPrices,
          draftDate: Date.now()
        });

        this.state.selectedIds.clear();
        this.state.destinationInput = '';
        this.state.categoryPriceInputs = {};
        await this.loadFaenas(uid, true);
        ToastService.success(`Borrador guardado para "${dest}" (${idsArray.length} piezas).`);
      } catch (e) {
        console.error(e);
        ToastService.error(`Error al guardar borrador: ${e.message}`);
      } finally {
        this.ui.hideLoading();
      }
      return;
    }

    if (!confirm(`¿Confirmar SALIDA DEFINITIVA de ${selectedItems.length} piezas a "${dest}"?\n\n${catSummary}\n\nTOTAL: $${totalDebt.toLocaleString()}`)) return;

    this.ui.showLoading();
    try {
      const [allClients, priceLists, rawProducts, providers] = await Promise.all([
        this.clientRepository.getClients(),
        this.clientRepository.getPriceLists(),
        this.clientRepository.getRawMaterialProducts(),
        this.clientRepository.getProviders()
      ]);

      const matchedClient = allClients.find(c => c.name.toLowerCase() === dest.toLowerCase());

      if (matchedClient) {
        const txs = await this.clientRepository.getTransactions(matchedClient.id);
        const account = new ClientAccount(matchedClient, txs);
        const blockStatus = account.getBlockingStatus();
        if (blockStatus.isBlocked) {
          alert(`🚫 DESPACHO DENEGADO\n\nEl cliente "${matchedClient.name}" tiene su cuenta suspendida por superar los límites financieros establecidos.\n\nMotivo: ${blockStatus.reason}`);
          this.ui.hideLoading();
          return;
        }
      }

      const clientId = matchedClient ? matchedClient.id : `CUST_${Date.now()}`;
      const isNewClient = !matchedClient;
      let shouldLinkClient = false;

      let priceListId = matchedClient ? matchedClient.priceListId : null;
      if (!priceListId) {
        const matchedPriceList = priceLists.find(pl =>
          pl.id.toLowerCase() === dest.toLowerCase() ||
          pl.name.toLowerCase() === dest.toLowerCase()
        );
        if (matchedPriceList) {
          priceListId = matchedPriceList.id;
          shouldLinkClient = true;
        }
      }

      const breakout = selectedItems.map(item => {
        const cat = item.standardizedCategory || 'OTRO';
        const price = byCategory[cat].price;
        return { id: item.id, garron: item.garron, weight: item.kg, price, total: (item.kg || 0) * price };
      });

      const customerTransaction = {
        clientId,
        type: 'DEBT',
        amount: totalDebt,
        description: `Despacho de ${selectedItems.length} reses (${totalKg.toFixed(1)} kg) a "${dest}"`,
        breakout,
        date: Date.now()
      };

      let providerToUpdate = { id: Date.now() + Math.floor(Math.random() * 1000), balance: totalDebt };
      let isNewProvider = true;
      let providerTransaction = null;
      const rawMaterialBatches = [];

      if (priceListId) {
        const matchedProvider = providers.find(p =>
          p.name.toLowerCase() === 'frigorifico pampa' && p.priceListId === priceListId
        );

        let providerId;
        if (matchedProvider) {
          providerId = Number(matchedProvider.id);
          const currentBalance = parseFloat(matchedProvider.balance) || 0.0;
          providerToUpdate = {
            ...matchedProvider,
            balance: currentBalance + totalDebt
          };
          isNewProvider = false;
        } else {
          providerId = Date.now() + Math.floor(Math.random() * 1000);
          providerToUpdate = {
            id: providerId,
            name: 'frigorifico pampa',
            cuit: '30-71549281-8',
            contact: '',
            address: '',
            balance: totalDebt,
            priceListId
          };
          isNewProvider = true;
        }

        providerTransaction = {
          clientId: String(providerId),
          type: 'DEBT',
          amount: totalDebt,
          description: `Compra por despacho de ${selectedItems.length} reses (${totalKg.toFixed(1)} kg) de Frigorífico Pampa`,
          date: Date.now(),
          priceListId,
          createdAt: Date.now(),
          updatedAt: Date.now()
        };

        for (const item of selectedItems) {
          const cat = item.standardizedCategory || 'OTRO';
          const price = byCategory[cat].price;

          let rawMaterialProductId = 1781795650161;
          const itemCat = (item.standardizedCategory || item.category || '').toLowerCase();

          if (itemCat) {
            let match = rawProducts.find(p => p.name.toLowerCase().includes(itemCat));
            if (match) {
              rawMaterialProductId = Number(match.id);
            } else if (itemCat.includes('novillo') || itemCat.includes('novillito')) {
              match = rawProducts.find(p => p.name.toLowerCase().includes('novillo'));
              if (match) rawMaterialProductId = Number(match.id);
            } else if (itemCat.includes('vaquillona') || itemCat.includes('vaq')) {
              match = rawProducts.find(p => p.name.toLowerCase().includes('vaquillona') || p.name.toLowerCase().includes('vaq'));
              if (match) rawMaterialProductId = Number(match.id);
            } else if (itemCat.includes('ternera') || itemCat.includes('ternero') || itemCat.includes('ter')) {
              match = rawProducts.find(p => p.name.toLowerCase().includes('ternera') || p.name.toLowerCase().includes('ternero'));
              if (match) rawMaterialProductId = Number(match.id);
            } else if (itemCat.includes('vaca')) {
              match = rawProducts.find(p => p.name.toLowerCase().includes('vaca') || p.name.toLowerCase().includes('vacuna'));
              if (match) rawMaterialProductId = Number(match.id);
            } else {
              match = rawProducts.find(p => p.name.toLowerCase().includes('vacuna') || p.name.toLowerCase() === 'res');
              if (match) rawMaterialProductId = Number(match.id);
            }
          }

          const batchId = Date.now() + Math.floor(Math.random() * 1000);
          rawMaterialBatches.push({
            id: batchId,
            rawMaterialProductId,
            providerId,
            tropaNumber: `${item.tropa} / Garrón ${item.garron}`,
            initialWeight: item.kg,
            currentWeight: item.kg,
            costPerKg: price,
            date: Date.now(),
            priceListId,
            isReportUploaded: false
          });
        }
      }

      const now = Date.now();
      const carcassesToUpdate = selectedItems.map(item => {
        const cat = item.standardizedCategory || 'OTRO';
        const price = byCategory[cat].price;
        const updatedMovements = [...(item.movements || [])];
        updatedMovements.push({
          id: `MOV_DISP_${item.id}_${now}`,
          type: 'DISPATCH',
          typeLabel: 'Salida / Despacho',
          to: dest,
          date: now,
          timestamp: now,
          price
        });
        return {
          id: item.id,
          dispatchPrice: price,
          movements: updatedMovements
        };
      });

      await this.travelRepository.executeUnifiedDispatch(uid, {
        clientId,
        destName: dest,
        priceListId,
        isNewClient,
        shouldLinkClient,
        providerToUpdate,
        isNewProvider,
        customerTransaction,
        providerTransaction,
        rawMaterialBatches,
        carcassesToUpdate
      });

      this.state.selectedIds.clear();
      this.state.destinationInput = '';
      this.state.categoryPriceInputs = {};

      await this.loadFaenas(uid, true);
      ToastService.success(`Despacho confirmado: ${selectedItems.length} piezas a "${dest}".`);
    } catch (e) {
      console.error(e);
      ToastService.error(`Error al despachar: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  async dispatchAchuras(uid, quantity, destination) {
    if (!quantity || quantity <= 0) return ToastService.warning('Ingresa una cantidad válida de achuras.');
    if (!destination) return ToastService.warning('Selecciona un cliente/destino.');

    const pricePerUnit = parseFloat(this.state.categoryPriceInputs['ACHURAS']) || 0;
    if (pricePerUnit <= 0) return ToastService.warning('Debes configurar el precio de Achuras (en Configuración o ingresarlo aquí).');

    const totalAvailable = this.achurasItems.reduce((s, i) => s + (i.availableQuantity || 0), 0);
    if (quantity > totalAvailable) {
      return ToastService.warning(`Stock insuficiente. Tienes ${totalAvailable} juegos disponibles.`);
    }

    const totalDebt = quantity * pricePerUnit;

    if (!confirm(`¿Confirmar SALIDA de ${quantity} juegos de achuras a "${destination}" por $${totalDebt.toLocaleString()}?`)) return;

    this.ui.showLoading();
    try {
      await this.travelRepository.consumeAchuras(uid, quantity);

      const clientId = await this.clientRepository.saveClient({ name: destination });
      const transaction = {
        clientId,
        type: 'DEBT',
        amount: totalDebt,
        description: `Despacho de ${quantity} juegos de Achuras`,
        date: Date.now()
      };
      await this.clientRepository.addTransaction(transaction);

      this.state.destinationInput = '';
      await this.loadFaenas(uid, true);
      ToastService.success('Achuras despachadas con éxito.');
    } catch (e) {
      console.error(e);
      ToastService.error(`Error al despachar achuras: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  async confirmDraftGroup(groupItems, destination, draftPrices) {
    if (this.userRole !== 'ADMIN') {
      ToastService.error('Solo Administradores pueden confirmar despachos.');
      return;
    }
    this.state.selectedIds.clear();
    groupItems.forEach(i => this.state.selectedIds.add(i.id));
    this.state.destinationInput = destination || '';

    if (draftPrices) {
      this.state.categoryPriceInputs = { ...draftPrices };
    } else {
      this._autoSuggestPrice();
    }
    this.state.activeTab = 'STOCK';
    this.updateView();
  }

  /**
   * Cancela un borrador completo en una sola operación en lote (evita N confirmaciones / N batches).
   */
  async revertDraftGroup(uid, groupItems) {
    if (this.userRole !== 'ADMIN') return;
    if (!Array.isArray(groupItems) || groupItems.length === 0) return;
    if (!confirm(`¿Revertir TODO este borrador (${groupItems.length} piezas) y devolverlo al stock disponible?`)) return;

    this.ui.showLoading();
    try {
      const ids = groupItems.map(i => i.id);
      await this.travelRepository.prepareFaenas(uid, ids, {
        status: 'AVAILABLE',
        destination: null,
        draftPrices: null,
        draftDate: null
      });
      await this.loadFaenas(uid, true);
      ToastService.success(`Borrador revertido: ${ids.length} pieza(s) devuelta(s) a Stock Disponible.`);
    } catch (e) {
      console.error(e);
      ToastService.error(`Error al revertir borrador: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  /**
   * Retira una media res individual de un borrador y la devuelve a Stock Disponible.
   */
  async removeCarcassFromDraft(uid, id) {
    if (this.userRole !== 'ADMIN') return;
    if (!confirm('¿Retirar esta media res del borrador y devolverla a Stock Disponible?')) return;
    this.ui.showLoading();
    try {
      await this.travelRepository.prepareFaenas(uid, [id], {
        status: 'AVAILABLE',
        destination: null,
        draftPrices: null,
        draftDate: null
      });
      await this.loadFaenas(uid, true);
      ToastService.success('Media res devuelta a Stock Disponible.');
    } catch (e) {
      console.error(e);
      ToastService.error(`Error al retirar del borrador: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  async verifyMasterPin(pin) {
    const expectedPin = await fetchMasterPin(db);
    return String(pin || '').trim() === String(expectedPin || '').trim();
  }

  /**
   * Anula un despacho confirmado (DISPATCHED -> AVAILABLE) con ajuste automático en cuenta corriente.
   */
  async revertDispatchedCarcass(uid, item, reason) {
    if (this.userRole !== 'ADMIN') {
      ToastService.error('Solo un Administrador puede anular despachos confirmados.');
      return;
    }
    if (!item || item.status !== 'DISPATCHED') {
      ToastService.warning('Solo se pueden anular medias reses en estado Despachada (no recibidas en sucursal).');
      return;
    }

    this.ui.showLoading();
    try {
      const res = await this.travelRepository.revertDispatchedCarcasses(uid, [item], reason, this.userRole || 'ADMIN');
      await this.loadFaenas(uid, true);
      const refundNote = res.refundsCreated > 0 ? ' y se registró la devolución en cuenta corriente' : '';
      ToastService.success(`Despacho anulado: Garrón #${item.garron} volvió a Stock Disponible${refundNote}.`);
    } catch (e) {
      console.error('Error anulando despacho:', e);
      ToastService.error(`Error al anular despacho: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  async editCarcassCategory(id, newCategory, comment) {
    this.ui.showLoading();
    try {
      const item = this.allFaenas.find(f => f.id === id);
      if (!item) throw new Error('No se encontró el garrón seleccionado.');

      const oldCategory = item.standardizedCategory || item.category || 'OTRO';
      const commentObj = {
        date: Date.now(),
        oldCategory,
        newCategory,
        comment
      };

      const updatedComments = [...(item.comments || []), commentObj];

      await this.travelRepository.updateFaenaCategory(id, newCategory, updatedComments);
      await this.loadFaenas(this.currentUid, true);
      ToastService.success(`Categoría actualizada a ${newCategory}.`);
    } catch (e) {
      console.error(e);
      ToastService.error(`Error al editar la categoría: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  setHistoryFilter(key, value) {
    if (key === 'search') {
      this.state.historyFilters[key] = value;
      this.debouncedHistorySearch(value);
    } else {
      this.state.historyFilters[key] = value;
      this.updateView();
    }
  }

  _applySearchAndSort(list, searchStr) {
    let result = [...list];

    const queryNorm = normalizeFaenaSearchText(searchStr);
    if (queryNorm) {
      result = result.filter(f => {
        const haystack = [
          f.tropa,
          f.garron,
          f.kg != null ? String(f.kg) : '',
          f.barcode,
          f.titularNombre,
          f.vendedorNombre,
          f.faenaNro,
          f.dte,
          f.camaraId,
          f.category,
          f.standardizedCategory,
          f.destination,
          f.destinationButcheryName
        ]
          .filter(Boolean)
          .map(normalizeFaenaSearchText)
          .join(' ');
        return haystack.includes(queryNorm);
      });
    }

    result.sort((a, b) => {
      const g1 = parseInt(a.garron, 10) || 0;
      const g2 = parseInt(b.garron, 10) || 0;
      return this.state.sortOrder === 'asc' ? g1 - g2 : g2 - g1;
    });

    return result;
  }

  async changeCarcassDestination(carcassId, newDestination, newPrice) {
    this.ui.showLoading();
    try {
      const allClients = await this.clientRepository.getClients();
      const matchedClient = allClients.find(c => c.name.toLowerCase() === newDestination.toLowerCase());

      if (matchedClient) {
        const txs = await this.clientRepository.getTransactions(matchedClient.id);
        const account = new ClientAccount(matchedClient, txs);
        const blockStatus = account.getBlockingStatus();
        if (blockStatus.isBlocked) {
          alert(`🚫 REASIGNACIÓN DENEGADA\n\nEl cliente de destino "${matchedClient.name}" tiene su cuenta suspendida por superar los límites financieros establecidos.\n\nMotivo: ${blockStatus.reason}`);
          this.ui.hideLoading();
          return;
        }
      }

      await this.travelRepository.updateCarcassDestination(this.currentUid, carcassId, newDestination, newPrice);
      await this.loadFaenas(this.currentUid, true);
      ToastService.success(`Destino reasignado a "${newDestination}".`);
    } catch (e) {
      console.error(e);
      ToastService.error(`Error al reasignar el destino: ${e.message}`);
    } finally {
      this.ui.hideLoading();
    }
  }

  updateView() {
    let stock = this.stockCache || [];
    let drafts = this.draftCache || [];
    let history = this.historyCache || [];

    const allTropas = this.allTropasCache || [];
    const finishedTropas = this.finishedTropasCache || [];

    // Apply multi-select Titular filter across Stock, Drafts and History
    if (this.state.selectedTitulares && this.state.selectedTitulares.length > 0) {
      stock = filterFaenaByTitulares(stock, this.state.selectedTitulares);
      drafts = filterFaenaByTitulares(drafts, this.state.selectedTitulares);
      history = filterFaenaByTitulares(history, this.state.selectedTitulares);
    }

    // Apply history filters
    if (this.state.historyFilters.destination) {
      const q = normalizeFaenaSearchText(this.state.historyFilters.destination);
      history = history.filter(f => normalizeFaenaSearchText(f.destination).includes(q));
    }
    if (this.state.historyFilters.date) {
      history = history.filter(f => {
        if (!f.dispatchDate) return false;
        const dateStr = new Date(f.dispatchDate).toISOString().split('T')[0];
        return dateStr === this.state.historyFilters.date;
      });
    }

    // Apply tropa filter
    if (this.state.tropaFilter !== 'ALL') {
      stock = stock.filter(f => String(f.tropa || '') === this.state.tropaFilter);
      drafts = drafts.filter(f => String(f.tropa || '') === this.state.tropaFilter);
      history = history.filter(f => String(f.tropa || '') === this.state.tropaFilter);
    }

    // Apply general search and sort
    stock = this._applySearchAndSort(stock, this.state.stockSearch);
    drafts = this._applySearchAndSort(drafts, this.state.stockSearch);
    history = this._applySearchAndSort(history, this.state.historyFilters.search);

    // Apply category filter
    if (this.state.categoryFilter !== 'ALL') {
      stock = stock.filter(f => f.standardizedCategory === this.state.categoryFilter);
      drafts = drafts.filter(f => f.standardizedCategory === this.state.categoryFilter);
      history = history.filter(f => f.standardizedCategory === this.state.categoryFilter);
    }

    // Apply camara filter
    if (this.state.camaraFilter !== 'ALL') {
      stock = stock.filter(f => (f.camaraId || '') === this.state.camaraFilter);
      drafts = drafts.filter(f => (f.camaraId || '') === this.state.camaraFilter);
    }

    // Unassigned and camera occupancies from full active stock
    const unassignedCount = (this.stockCache || []).filter(f => !f.camaraId).length;
    const camaraOccupancy = {};
    (this.stockCache || []).forEach(f => {
      if (f.camaraId) {
        camaraOccupancy[f.camaraId] = (camaraOccupancy[f.camaraId] || 0) + 1;
      }
    });

    const faenaStockSummary = this.getStockSummary.execute({
      stockItems: stock,
      draftItems: drafts,
      achurasItems: this.achurasItems,
      selectedIds: this.state.selectedIds,
      categoryPriceInputs: this.state.categoryPriceInputs
    });

    const options = {
      state: this.state,
      stockItems: stock,
      draftItems: drafts,
      historyItems: history,
      achurasItems: this.achurasItems,
      totalCounts: {
        stock: (this.stockCache || []).length,
        drafts: (this.draftCache || []).length,
        history: (this.historyCache || []).length,
        achuras: this.achurasItems.reduce((s, a) => s + (Number(a.availableQuantity) || 0), 0)
      },
      faenaStockSummary,
      allTropas,
      finishedTropas,
      titularOptions: this.titularOptionsCache || [],
      canMarkAsConsumed: this.canMarkAsConsumed(),
      userRole: this.userRole,
      clients: this.clients,
      onTabSwitch: this.toggleTab.bind(this),
      onToggleSelection: this.toggleSelection.bind(this),
      onSelectAll: this.selectAll.bind(this),
      onClearSelection: this.clearSelection.bind(this),
      onToggleAchuraSelection: this.toggleAchuraSelection.bind(this),
      onSelectAllAchuras: this.selectAllAchuras.bind(this),
      onClearAchurasSelection: this.clearAchurasSelection.bind(this),
      onDestinationInput: this.setDestination.bind(this),
      onDispatch: () => { this.dispatchSelected(this.currentUid); },
      onMarkAsConsumed: (reason) => { this.markSelectedAsConsumed(this.currentUid, reason); },
      onMarkAchurasAsConsumed: (lotIds, reason) => { this.markAchurasAsConsumed(this.currentUid, lotIds, reason); },
      onDispatchAchuras: (qty, dest) => { this.dispatchAchuras(this.currentUid, qty, dest); },
      onFilterChange: this.setHistoryFilter.bind(this),
      onToggleSort: this.toggleSort.bind(this),
      onStockSearch: this.setStockSearch.bind(this),
      onBarcodeScan: this.submitBarcodeScan.bind(this),
      onCategoryChange: this.setCategoryFilter.bind(this),
      onTropaChange: this.setTropaFilter.bind(this),
      onTitularToggle: this.toggleTitularFilter.bind(this),
      onTitularesChange: this.setSelectedTitulares.bind(this),
      onClearAllFilters: this.clearAllStockFilters.bind(this),
      onCategoryPriceInput: this.setCategoryPrice.bind(this),
      onSyncFaena: () => { this.syncFaenaNow(this.currentUid); },
      camarasList: this.camarasList,
      camaraOccupancy,
      unassignedCount,
      categoryPrices: this.categoryPrices,
      travels: this.travels || [],
      onCamaraChange: this.setCamaraFilter.bind(this),
      onMoveToCamara: (camaraId) => this.moveSelectedToCamara(this.currentUid, camaraId),
      onConfirmDraft: (groupItems, dest, prices) => this.confirmDraftGroup(groupItems, dest, prices),
      onRevertDraftGroup: (groupItems) => this.revertDraftGroup(this.currentUid, groupItems),
      onRemoveDraftItem: (id) => this.removeCarcassFromDraft(this.currentUid, id),
      onVerifyMasterPin: (pin) => this.verifyMasterPin(pin),
      onRevertDispatchedCarcass: (item, reason) => this.revertDispatchedCarcass(this.currentUid, item, reason),
      onEditCategory: (id, newCategory, comment) => this.editCarcassCategory(id, newCategory, comment),
      onUpdateDestination: (carcassId, newDestination, newPrice) => this.changeCarcassDestination(carcassId, newDestination, newPrice),
      onSaveManualBatch: (payload) => this.saveManualStockBatch(payload)
    };

    this.ui.renderFaenaConsumption(options);
  }

  /**
   * Guarda un lote completo de medias reses ingresadas manualmente al stock.
   * @param {{ headerData: Object, items: Array<Object> }} payload
   */
  async saveManualStockBatch(payload) {
    const { headerData, items } = payload;
    this.ui.showLoading();
    try {
      if (headerData.tropa) {
        const tropaExists = await this.travelRepository.checkIfTropaExists(this.currentUid, headerData.tropa);
        if (tropaExists) {
          const proceed = confirm(`⚠️ La tropa "${headerData.tropa}" ya tiene registros en el sistema. ¿Deseas continuar agregando estas medias reses?`);
          if (!proceed) {
            this.ui.hideLoading();
            return;
          }
        }
      }

      const travelIdToSave = headerData.travelId || 'UNMATCHED';
      const detailRecords = items.map(item => ({
        travelId: travelIdToSave,
        isOrphan: travelIdToSave === 'UNMATCHED',
        fileName: 'MANUAL_ENTRY',
        tropa: headerData.tropa,
        garron: item.garron,
        half: item.half,
        category: item.category,
        standardizedCategory: item.category,
        kg: item.kg,
        status: 'AVAILABLE',
        camaraId: item.camaraId || null,
        producerCuit: headerData.producerCuit || '',
        producerName: headerData.producerName || 'Productor Directo',
        titularNombre: headerData.titularNombre || headerData.producerName || '',
        pdfDate: headerData.dateStr
      }));

      await this.travelRepository.saveFaenaDetalle(this.currentUid, detailRecords);

      if (headerData.createAchuras && headerData.headsCount > 0) {
        await this.travelRepository.addAchurasBatch(this.currentUid, headerData.tropa, Date.now(), headerData.headsCount);
      }

      this.state.activeTab = 'STOCK';
      await this.loadFaenas(this.currentUid, true);
      ToastService.success(`Lote de ${detailRecords.length} medias reses (Tropa ${headerData.tropa}) ingresado a stock.`);
    } catch (e) {
      console.error('Error guardando ingreso manual:', e);
      ToastService.error('Error al guardar ingreso manual de medias reses: ' + e.message);
    } finally {
      this.ui.hideLoading();
    }
  }
}
