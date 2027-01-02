import { applyBrandContrast, bindPrivatePaymentVoucher, DEFAULT_PUBLIC_HOME_CONTENT, getAdminData, getContrastSafeColor, getContrastText, getHeroMediaType, getPlatformSubscriptionSettings, getPromotionVideoEmbedUrl, getPromotionVideoFileUrl, getPublicData, normalizeCanvaCatalogUrl, normalizeHeroMediaUrl, normalizePromotionMediaUrl, normalizePublicHomeContent, normalizePublicImageUrl, normalizePublicLink, postAction, sendCourierInvitationEmail, uploadPrivatePaymentVoucher, uploadRegistrationVoucher } from './api.js?v=20270105r3';
import { applySeasonalPresentation, getSeasonalExperience, normalizeSeasonalMode, normalizeSeasonalPresentation } from './seasonal.js?v=20270105r3';
import { requestLocalCashDrawer, tryPrintViaLocalBridge } from './hardware-bridge.js?v=20261231r46';
import { isValidEan13, renderEan13Svg } from './barcode-labels.mjs?v=20261228r12';
import { loadStoreTheme } from './store-theme.js?v=20270105r3';

const $ = selector => document.querySelector(selector);
const TOKEN_KEY = 'ntw-admin-session-v3';
const REFRESH_TOKEN_KEY = 'ntw-admin-refresh-v1';
const state = { token: sessionStorage.getItem(TOKEN_KEY) || '', data: null, registrationVouchers: [], masterProPaymentContent: null, demo: false, posItems: [], posCategory: 'all', posSoundEnabled: true, receipt: null, cashSessionId: '', selectedLocationId: sessionStorage.getItem('ntw-pos-location') || '', fulfillmentLocationId: sessionStorage.getItem('ntw-pos-fulfillment-location') || '', privateVisible: true, barcodeLabelCategory: 'all', barcodeLabelQuery: '', barcodeLabelSelected: new Set(), barcodeLabelCopies: new Map(), receptionCart: [] };
let sessionRedirectStarted = false;
let recoveryToken = '';
let settingsPreviewFile = null;
let settingsPreviewLogoUrl = '';
let settingsPreviewTextureFile = null;
let settingsPreviewTextureUrl = '';
let settingsPreviewHeroFile = null;
let settingsPreviewHeroUrl = '';
let settingsPreviewBannerFile = null;
let settingsPreviewBannerUrl = '';
let settingsPreviewSideFile = null;
let settingsPreviewSideUrl = '';
let suggestedLogoPalette = null;
let scannerStream = null;
let scannerTimer = 0;
let scannerDetector = null;
let scannerTargetId = '';
let scannerBusy = false;
let pickupMap = null;
let pickupMapMarker = null;
let pickupMapPromise = null;
let posAudioContext = null;
let posAudioUnavailableNotified = false;
let masterProPaymentContentPromise = null;
let money = value => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(value) || 0);

function esc(value = '') { return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }
function colorLuminance(hex) {
  const match = String(hex || '').match(/^#?([0-9a-f]{6})$/i);
  if (!match) return 0;
  const channels = match[1].match(/.{2}/g).map(value => parseInt(value, 16) / 255).map(value =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  );
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrastRatio(first, second) {
  const values = [colorLuminance(first), colorLuminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}
function rgbToHsl(red, green, blue) {
  const [r, g, b] = [red, green, blue].map(value => value / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let hue = 0;
  let saturation = 0;
  const lightness = (max + min) / 2;
  if (delta) {
    saturation = delta / (1 - Math.abs(2 * lightness - 1));
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue = (hue * 60 + 360) % 360;
  }
  return [hue, saturation, lightness];
}
function hslToHex(hue, saturation, lightness) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const section = hue / 60;
  const second = chroma * (1 - Math.abs(section % 2 - 1));
  const [red, green, blue] = section < 1 ? [chroma, second, 0]
    : section < 2 ? [second, chroma, 0]
      : section < 3 ? [0, chroma, second]
        : section < 4 ? [0, second, chroma]
          : section < 5 ? [second, 0, chroma] : [chroma, 0, second];
  const offset = lightness - chroma / 2;
  return `#${[red, green, blue].map(value => Math.round((value + offset) * 255).toString(16).padStart(2, '0')).join('')}`;
}
async function suggestPaletteFromLogo(file) {
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Selecciona una imagen PNG, JPG o WebP para extraer su paleta.');
  }
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 48;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Este navegador no permite analizar la imagen.');
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const colors = new Map();
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] < 100) continue;
    const channels = [pixels[index], pixels[index + 1], pixels[index + 2]];
    if (Math.max(...channels) < 28) continue;
    const key = channels.map(value => Math.round(value / 32)).join(',');
    const color = colors.get(key) || { count: 0, channels: channels.map(value => Math.round(value / 32) * 32) };
    color.count += 1;
    colors.set(key, color);
  }
  const dominant = [...colors.values()].sort((first, second) => second.count - first.count)[0];
  if (!dominant) throw new Error('No se encontraron colores visibles en el PNG.');
  const [hue, saturation] = rgbToHsl(...dominant.channels);
  const primary = hslToHex(hue, Math.min(0.32, Math.max(0.16, saturation * 0.4)), 0.13);
  const accentSaturation = Math.min(0.48, Math.max(0.22, saturation * 0.52));
  let accent = '#C8F169';
  for (let lightness = 0.54; lightness <= 0.86; lightness += 0.02) {
    const candidate = hslToHex(hue, accentSaturation, lightness);
    if (contrastRatio(candidate, primary) >= 3 && contrastRatio(candidate, getContrastText(candidate)) >= 4.5) {
      accent = candidate;
      break;
    }
  }
  return { primary, accent };
}
function palettePassesContrast(palette) {
  const primaryInk = getContrastText(palette.primary);
  const accentInk = getContrastText(palette.accent);
  return contrastRatio(palette.primary, primaryInk) >= 4.5
    && contrastRatio(palette.accent, accentInk) >= 4.5
    && contrastRatio(palette.primary, palette.accent) >= 3;
}
function applySuggestedPalette(palette, label) {
  if (!palettePassesContrast(palette)) {
    throw new Error('La paleta no alcanza el contraste mínimo; elige otra combinación.');
  }
  const form = $('#settings-form');
  form.elements.primaryColor.value = palette.primary;
  form.elements.accentColor.value = palette.accent;
  $('#logo-palette-status').textContent = `${label}: fondo ${palette.primary} · acento ${palette.accent} · contraste validado.`;
  syncSettingsPreview();
}
function showBrandLogo(container, logoUrl, initials, storeName) {
  if (!container) return;
  container.replaceChildren();
  container.classList.toggle('has-logo-image', Boolean(logoUrl));
  if (!logoUrl) {
    container.textContent = initials || 'NTW';
    return;
  }
  const image = document.createElement('img');
  image.src = normalizePublicImageUrl(logoUrl);
  image.alt = `Logo de ${storeName || 'la tienda'}`;
  image.addEventListener('error', () => {
    container.replaceChildren(document.createTextNode(initials || 'NTW'));
    container.classList.remove('has-logo-image');
  }, { once: true });
  container.append(image);
}
function toast(text) {
  const node = $('#toast');
  node.textContent = text;
  node.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 2800);
}
function fmtDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat('es-CO', { dateStyle: 'short' }).format(date);
}
function calendarDate(value) {
  const raw = String(value || '');
  const isoDate = raw.match(/^\d{4}-\d{2}-\d{2}/);
  if (isoDate) return isoDate[0];
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
function localDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function getToken() { return state.token; }
window.addEventListener('ntw-admin-session-refreshed', event => {
  state.token = event.detail.token;
});
window.addEventListener('ntw-admin-session-expired', event => {
  state.token = '';
  showLogin(event.detail.message);
});
async function mutate(payload) {
  return postAction({ ...payload, token: getToken() });
}
function activeTab(name) {
  document.querySelectorAll('.admin-tab[data-tab]').forEach(button => {
    const active = button.dataset.tab === name;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  const content = $('.admin-content');
  const loading = $('#admin-tab-loading');
  if (content) content.classList.add('admin-content-transitioning');
  if (loading) loading.classList.remove('hidden');
  clearTimeout(activeTab.transitionTimer);
  activeTab.transitionTimer = setTimeout(() => {
  document.querySelectorAll('.admin-section').forEach(section => section.classList.toggle('active', section.id === `tab-${name}`));
  if (name === 'pos') renderPosProducts();
  if (name === 'deliveries') renderDeliveryView();
  if (name === 'inventory') renderStockView();
  if (name === 'finances') renderFinanceOverview();
  if (name === 'team') renderTeam();
    if (loading) loading.classList.add('hidden');
    if (content) content.classList.remove('admin-content-transitioning');
  }, 120);
}
function updateAdminNavGroups() {
  document.querySelectorAll('.admin-nav-group').forEach(group => {
    const hasVisibleItem = [...group.querySelectorAll('.admin-nav-item')]
      .some(item => !item.hidden && !item.classList.contains('hidden'));
    group.classList.toggle('hidden', !hasVisibleItem);
  });
}
function applySettingsPane(pane) {
  document.querySelectorAll('.settings-tabs [data-settings-pane]').forEach(button => {
    button.classList.toggle('active', button.dataset.settingsPane === pane);
  });
  document.querySelectorAll('#tab-settings > [data-settings-pane]').forEach(node => {
    node.classList.toggle('hidden', !node.dataset.settingsPane.split(/\s+/).includes(pane));
  });
  const settingsForm = $('#settings-form');
  if (!settingsForm) return;
  settingsForm.classList.toggle('hidden', !settingsForm.dataset.settingsPane.split(/\s+/).includes(pane));
  const paymentFields = new Set([
    'paymentProvider', 'paymentAccount', 'paymentInstructions', 'paymentReceiptWhatsapp',
    'paymentQrUrl', 'paymentManualEnabled', 'paymentFeePercent', 'paymentFeeFixedCop', 'paymentLink'
  ]);
  settingsForm.querySelectorAll(':scope > *').forEach(node => {
    if (!node.dataset.settingsContent) {
      if (node.classList.contains('hidden')) {
        node.dataset.settingsContent = 'locked';
      } else if (node.id === 'settings-note' || node.matches('button[type="submit"]')) {
        node.dataset.settingsContent = 'shared';
      } else {
        const names = [...node.querySelectorAll('[name]')].map(control => control.getAttribute('name'));
        node.dataset.settingsContent = names.some(name => paymentFields.has(name)) ? 'payments' : 'visual';
      }
    }
    const content = node.dataset.settingsContent;
    node.classList.toggle('hidden', content === 'locked' || (content !== 'shared' && content !== pane));
  });
}
function currentData() { return state.data || { products: [], sales: [], clients: [], leads: [], quotes: [], supplierMappings: [], supplierQuoteSnapshotsReady: false, payments: [], movements: [], cashMovements: [], promotions: [], deliveryZones: [], pickupPoints: [], locations: [], locationInventory: {}, transfers: [], couriers: [], deliveries: [], suppliers: [], ecosystems: [], registeredCompanies: [], memberships: [], membershipReports: [], membershipEvents: [], purchaseRelationships: [], ecosystemNotifications: [], config: {} }; }
function currentRegistrationVouchers() {
  if (Array.isArray(state.registrationVouchers)) return state.registrationVouchers;
  console.error('La lista de comprobantes de registro no está disponible; se volverá a cargar.');
  state.registrationVouchers = [];
  return state.registrationVouchers;
}
function renderCashSession() {
  const locations = (currentData().locations || []).filter(location => location.active);
  if (!locations.some(location => location.id === state.selectedLocationId)) {
    state.selectedLocationId = locations.find(location => location.isDefault)?.id || locations[0]?.id || '';
  }
  if (!locations.some(location => location.id === state.fulfillmentLocationId)) {
    state.fulfillmentLocationId = state.selectedLocationId;
  }
  const options = locations.map(location => `<option value="${esc(location.id)}">${esc(location.label)}</option>`).join('');
  ['#cash-location', '#pos-location'].forEach(selector => {
    const select = $(selector);
    if (!select) return;
    select.innerHTML = options || '<option value="">No hay sedes activas</option>';
    select.value = state.selectedLocationId;
    select.disabled = !locations.length;
  });
  const fulfillmentSelect = $('#pos-fulfillment-location');
  if (fulfillmentSelect) {
    fulfillmentSelect.innerHTML = options || '<option value="">No hay sedes activas</option>';
    fulfillmentSelect.value = state.fulfillmentLocationId;
    fulfillmentSelect.disabled = !locations.length;
  }
  const open = (currentData().cashSessions || []).find(session =>
    session.status === 'open' && session.locationId === state.selectedLocationId
  );
  state.cashSessionId = open?.id || '';
  const selectedLocation = locations.find(location => location.id === state.selectedLocationId);
  $('#cash-status').textContent = open
    ? `Caja abierta · ${selectedLocation?.label || ''} · ${fmtDate(open.openedAt)}`
    : `Caja cerrada · ${selectedLocation?.label || 'Selecciona una sede'}`;
  const posCashState = $('#pos-cash-state');
  if (posCashState) {
    posCashState.textContent = open
      ? `Abierta · ${selectedLocation?.label || ''}`
      : `Cerrada · ${selectedLocation?.label || 'Selecciona una sede'}`;
    posCashState.classList.toggle('is-open', Boolean(open));
    posCashState.classList.toggle('is-closed', !open);
    $('#pos-cash-dot')?.classList.toggle('is-open', Boolean(open));
    $('#pos-cash-dot')?.classList.toggle('is-closed', !open);
    $('#pos-open-cash').textContent = open ? 'Administrar caja →' : 'Abrir caja →';
  }
  $('#pos-cash-guard')?.classList.toggle('hidden', Boolean(open));
  const submitSaleButton = $('#pos-form')?.querySelector('button[type="submit"]');
  if (submitSaleButton) submitSaleButton.disabled = !open || !state.selectedLocationId;
  $('#cash-open').disabled = Boolean(open) || !state.selectedLocationId;
  $('#cash-close').disabled = !open;
  $('#cash-opening').disabled = Boolean(open);
  $('#cash-closing').disabled = !open;
  const movementForm = $('#cash-movement-form');
  if (movementForm) {
    movementForm.querySelector('button[type="submit"]').disabled = !open;
    movementForm.querySelectorAll('input, select').forEach(control => { control.disabled = !open; });
  }
  if (!open) {
    $('#cash-expected').textContent = money(0);
    $('#cash-difference').textContent = money(0);
    $('#cash-reconciliation-breakdown').textContent = 'Abre una caja para ver su conciliación de efectivo.';
    $('#cash-movement-status').textContent = 'Los movimientos manuales requieren una caja abierta.';
    $('#cash-movement-clear-pending').hidden = true;
    return;
  }
  const reconciliation = open.reconciliation;
  if (!reconciliation || !Number.isFinite(Number(reconciliation.expectedCash))) {
    throw new Error('No se pudo obtener el arqueo de la caja abierta desde Supabase.');
  }
  const expected = Number(reconciliation.expectedCash);
  $('#cash-expected').textContent = money(expected);
  $('#cash-closing').value = String(expected);
  $('#cash-difference').textContent = money((Number($('#cash-closing').value) || 0) - expected);
  $('#cash-reconciliation-breakdown').textContent =
    `Base ${money(open.openingCash)} · Ventas en efectivo ${money(reconciliation.cashSales)} · Entradas manuales ${money(reconciliation.manualCashIn)} · Salidas manuales ${money(reconciliation.manualCashOut)} · El esperado descuenta los gastos en efectivo registrados.`;
  const pendingStorageKey = `ntw-cash-movement-pending:${open.id}`;
  const pendingRaw = sessionStorage.getItem(pendingStorageKey);
  if (pendingRaw) {
    let pending;
    try { pending = JSON.parse(pendingRaw); } catch {
      movementForm.querySelector('button[type="submit"]').disabled = true;
      $('#cash-movement-status').textContent = 'El intento pendiente no se puede leer. Revisa el historial antes de limpiar la clave local.';
      $('#cash-movement-clear-pending').hidden = false;
      return;
    }
    if (!pending || typeof pending !== 'object' || !pending.idempotencyKey) {
      movementForm.querySelector('button[type="submit"]').disabled = true;
      $('#cash-movement-status').textContent = 'El intento pendiente está incompleto. Revisa el historial antes de limpiar la clave local.';
      $('#cash-movement-clear-pending').hidden = false;
      return;
    }
    movementForm.elements.type.value = pending.type;
    movementForm.elements.amount.value = String(pending.amount);
    movementForm.elements.reason.value = pending.reason;
    $('#cash-movement-status').textContent =
      'Hay un movimiento cuya confirmación está pendiente. Reintenta con los mismos datos para consultar su resultado.';
    $('#cash-movement-clear-pending').hidden = false;
  } else {
    $('#cash-movement-status').textContent = 'No registres aquí compras ni gastos que ya se guardan desde Finanzas.';
    $('#cash-movement-clear-pending').hidden = true;
  }
}
function expectedCashForSession(sessionId) {
  const session = (currentData().cashSessions || []).find(row => row.id === sessionId);
  const expected = Number(session?.reconciliation?.expectedCash);
  if (!session || !Number.isFinite(expected)) {
    throw new Error('No se pudo determinar el efectivo esperado de la sesión.');
  }
  return expected;
}
function updateBarcodeLabelStatus() {
  const selected = [...state.barcodeLabelSelected];
  const copies = selected.reduce((total, sku) => total + (Number(state.barcodeLabelCopies.get(sku)) || 1), 0);
  $('#barcode-label-status').textContent = selected.length
    ? `${selected.length} productos · ${copies} etiquetas preparadas.`
    : 'Selecciona productos con un EAN-13 válido.';
  $('#barcode-label-print').disabled = selected.length === 0;
}
function renderBarcodeLabelProducts() {
  const products = currentData().products || [];
  const categories = [...new Set(products.map(product => String(product.category || '').trim() || 'Sin categoría'))]
    .sort((first, second) => first.localeCompare(second, 'es'));
  const categorySelect = $('#barcode-label-category');
  if (state.barcodeLabelCategory !== 'all' && !categories.includes(state.barcodeLabelCategory)) {
    state.barcodeLabelCategory = 'all';
  }
  categorySelect.innerHTML = `<option value="all">Todas las categorías</option>${categories.map(category => `<option value="${esc(category)}">${esc(category)}</option>`).join('')}`;
  categorySelect.value = state.barcodeLabelCategory;
  const query = state.barcodeLabelQuery.trim().toLocaleLowerCase('es');
  const visible = products.filter(product => {
    const category = String(product.category || '').trim() || 'Sin categoría';
    const matchesCategory = state.barcodeLabelCategory === 'all' || category === state.barcodeLabelCategory;
    const searchable = `${product.name} ${product.sku} ${product.barcode || ''}`.toLocaleLowerCase('es');
    return matchesCategory && (!query || searchable.includes(query));
  });
  $('#barcode-label-products').innerHTML = visible.length ? visible.map(product => {
    const barcode = String(product.barcode || '').trim();
    const valid = isValidEan13(barcode);
    const selected = valid && state.barcodeLabelSelected.has(product.sku);
    const copies = Number(state.barcodeLabelCopies.get(product.sku)) || 1;
    return `<article class="barcode-label-option ${valid ? '' : 'barcode-label-option-invalid'}">
      <input type="checkbox" data-label-select="${esc(product.sku)}" aria-label="Seleccionar ${esc(product.name)}" ${selected ? 'checked' : ''} ${valid ? '' : 'disabled'}>
      <span class="barcode-label-product-copy"><b>${esc(product.name)}</b><small>${esc(product.sku)} · ${valid ? esc(barcode) : 'Requiere EAN-13 válido'}</small></span>
      <label>Copias<input type="number" min="1" max="200" step="1" value="${copies}" data-label-copies="${esc(product.sku)}" aria-label="Cantidad de etiquetas para ${esc(product.name)}" ${valid ? '' : 'disabled'}></label>
    </article>`;
  }).join('') : '<p class="form-note">No hay productos para este filtro.</p>';
  updateBarcodeLabelStatus();
}
function exportStore(format) {
  const data = currentData();
  const rows = data.products.map(product => ({
    SKU: product.sku,
    Codigo_Barras: product.barcode,
    Nombre: product.name,
    Marca: product.brand,
    Categoria: product.category,
    Variantes: product.variants,
    Puffs: product.puffs || '',
    ABV_Volumen: product.abvOrVolume,
    Garantia_Meses: product.warrantyMonths,
    Notas_Garantia: product.warrantyNotes,
    Serial_IMEI_Interno: product.serialOrImei,
    Lote_Interno: product.lotCode,
    Stock: product.stock,
    Stock_Minimo: product.minStock,
    Precio_Proveedor: product.cost,
    Precio_Mayorista: product.wholesale,
    Precio_Detal: product.retail,
    Precio_Sugerido_Reventa: product.resale,
    Estado: product.status
  }));
  const sheet = XLSX.utils.json_to_sheet(rows);
  const slug = data.config.slug || 'tienda';
  const date = new Date().toISOString().slice(0, 10);
  if (format === 'csv') {
    const blob = new Blob([XLSX.utils.sheet_to_csv(sheet)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${slug}-inventario-${date}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    return;
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Inventario');
  XLSX.writeFile(workbook, `${slug}-inventario-${date}.xlsx`);
}
function exportAdminReport(kind) {
  const data = currentData();
  let rows = [];
  let name = kind;
  if (kind === 'sales') {
    rows = data.sales.map(sale => ({
      Fecha: sale.date,
      Venta: sale.id,
      Cliente: sale.customer,
      Metodo: sale.method,
      Estado: sale.paymentStatus,
      Total: sale.total,
      Ganancia: sale.profit
    }));
    const now = new Date();
    const todaysSales = data.sales.filter(sale => new Date(sale.date).toDateString() === now.toDateString());
    rows.push({
      Fecha: now.toLocaleDateString('es-CO'),
      Venta: 'TOTAL DEL DÍA',
      Cliente: '',
      Metodo: '',
      Estado: '',
      Total: todaysSales.reduce((sum, sale) => sum + Number(sale.total || 0), 0),
      Ganancia: todaysSales.reduce((sum, sale) => sum + Number(sale.profit || 0), 0)
    });
  } else if (kind === 'expenses') {
    rows = (data.expenses || []).map(expense => ({
      Fecha: expense.date,
      Categoria: expense.category,
      Proveedor: expense.vendor,
      Metodo: expense.method,
      Monto: expense.amount,
      Nota: expense.note
    }));
  } else if (kind === 'deliveries') {
    rows = (data.deliveries || []).map(delivery => ({
      Pedido: delivery.trackingCode,
      Cliente: delivery.customerName,
      Telefono: delivery.customerPhone,
      Estado: delivery.status,
      Pago: delivery.paymentStatus,
      Tarifa: delivery.finalFee ?? delivery.estimatedFee,
      Fecha: delivery.createdAt
    }));
  }
  if (!rows.length) return toast('No hay datos para exportar.');
  const sheet = XLSX.utils.json_to_sheet(rows);
  const csv = XLSX.utils.sheet_to_csv(sheet);
  const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${data.config.slug || 'tienda'}-${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
function renderDashboard() {
  const data = currentData();
  const today = new Date().toDateString();
  const monthStart = new Date();
  monthStart.setDate(monthStart.getDate() - 30);
  const todaysSales = data.sales.filter(sale => new Date(sale.date).toDateString() === today);
  const gross = todaysSales.reduce((sum, sale) => sum + Number(sale.total || 0), 0);
  const profit = todaysSales.reduce((sum, sale) => sum + Number(sale.profit || 0), 0);
  const owed = data.clients.reduce((sum, client) => sum + Number(client.balance || 0), 0);
  const alerts = data.products.filter(product => product.status !== 'Oculto' && Number(product.stock) <= Number(product.minStock));
  const stockValue = data.products.reduce((sum, product) => sum + Number(product.stock || 0) * Number(product.cost || 0), 0);
  const stockAvailable = data.products.filter(product => Number(product.stock) > Number(product.minStock)).length;
  const stockMinimum = data.products.filter(product => Number(product.stock) > 0 && Number(product.stock) <= Number(product.minStock)).length;
  const stockOut = data.products.filter(product => Number(product.stock) <= 0).length;
  const stockUncontrolled = data.products.filter(product => Number(product.minStock) <= 0).length;
  const openDeliveries = (data.deliveries || []).filter(delivery => !['entregado', 'cancelado'].includes(delivery.status)).length;
  const monthExpenses = (data.expenses || []).filter(expense => {
    const date = new Date(`${expense.date}T00:00:00`);
    const now = new Date();
    return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
  }).reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
  const todayKey = calendarDate(new Date());
  const overdue = data.clients.filter(client => Number(client.balance) > 0 && calendarDate(client.dueDate) && calendarDate(client.dueDate) < todayKey).reduce((sum, client) => sum + Number(client.balance), 0);
  const recentSales = data.sales.filter(sale => new Date(sale.date).getTime() >= monthStart.getTime());
  const unitsSold = recentSales.reduce((sum, sale) => sum + (sale.products || []).reduce((items, product) => items + Number(product.quantity || 0), 0), 0);
  const currentStock = data.products.reduce((sum, product) => sum + Math.max(0, Number(product.stock) || 0), 0);
  const rotation = unitsSold + currentStock > 0 ? Math.round(unitsSold / (unitsSold + currentStock) * 100) : 0;
  const allSales = data.sales.reduce((sum, sale) => sum + Number(sale.total || 0), 0);
  const allProfit = data.sales.reduce((sum, sale) => sum + Number(sale.profit || 0), 0);
  const margin = allSales > 0 ? Math.round(allProfit / allSales * 100) : 0;
  const averageTicket = todaysSales.length ? gross / todaysSales.length : 0;
  $('#metrics').innerHTML = `<article class="metric-card flow-card-income"><span>Ingresos del día</span><strong>${money(gross)}</strong></article>
    <article class="metric-card flow-card-income"><span>Ganancia neta estimada · hoy</span><strong>${money(profit)}</strong></article>
    <article class="metric-card flow-card-income"><span>Ticket promedio · hoy</span><strong>${money(averageTicket)}</strong></article>
    <article class="metric-card"><span>Rotación estimada · 30 días</span><strong>${rotation}%</strong><small>${unitsSold} unidades vendidas</small></article>
    <article class="metric-card ${alerts.length ? 'alert flow-card-expense' : 'flow-card-investment'}"><span>Stock bajo</span><strong>${alerts.length}</strong></article>
    <article class="metric-card flow-card-expense"><span>Cartera por cobrar</span><strong>${money(owed)}</strong></article>
    <article class="metric-card ${overdue ? 'alert' : ''}"><span>Cartera vencida</span><strong>${money(overdue)}</strong></article>
    <article class="metric-card flow-card-investment"><span>Margen bruto registrado</span><strong>${margin}%</strong></article>`;
  if ($('#dashboard-today-sales')) $('#dashboard-today-sales').textContent = money(gross);
  if ($('#dashboard-today-count')) $('#dashboard-today-count').textContent = `${todaysSales.length} ventas completadas`;
  if ($('#dashboard-stock-total')) $('#dashboard-stock-total').textContent = `${data.products.length} productos`;
  if ($('#dashboard-stock-value')) $('#dashboard-stock-value').textContent = `${money(stockValue)} en inventario`;
  if ($('#dashboard-open-deliveries')) $('#dashboard-open-deliveries').textContent = String(openDeliveries);
  if ($('#dashboard-credit-balance')) $('#dashboard-credit-balance').textContent = money(owed);
  if ($('#dashboard-team-count')) $('#dashboard-team-count').textContent = String((data.team || []).length);
  if ($('#dashboard-month-expenses')) $('#dashboard-month-expenses').textContent = money(monthExpenses);
  const canManageFinance = ['owner', 'admin'].includes(data.role);
  document.querySelectorAll('.admin-tab[data-tab="finances"], #tab-finances, [data-open-tab="finances"]')
    .forEach(node => node.classList.toggle('hidden', !canManageFinance));
  if ($('#dashboard-stock-donut')) {
    const total = Math.max(1, stockAvailable + stockMinimum + stockOut + stockUncontrolled);
    const available = stockAvailable / total * 100;
    const minimum = available + stockMinimum / total * 100;
    const out = minimum + stockOut / total * 100;
    $('#dashboard-stock-donut').style.setProperty('--stock-conic', `conic-gradient(#5fcf92 0 ${available}%, #f6c85f ${available}% ${minimum}%, #ef6b73 ${minimum}% ${out}%, #94a3b8 ${out}% 100%)`);
    $('#dashboard-stock-donut').innerHTML = `<span><b>${data.products.length}</b><small>productos</small></span>`;
  }
  renderFinanceOverview();
  renderStockView();
  renderExpenses();
  renderTeam();
  $('#low-stock').innerHTML = alerts.length ? alerts.map(product => `<div class="low-alert"><b>${esc(product.name)} · ${esc(product.sku)}</b><span>Stock ${product.stock} / mínimo ${product.minStock}</span></div>`).join('') : '<p class="form-note">No hay productos por debajo del mínimo.</p>';
  $('#recent-sales').innerHTML = todaysSales.slice(0, 8).map(sale => `<tr class="flow-row-income"><td>${fmtDate(sale.date)}</td><td>${esc(sale.id)}</td><td>${esc(sale.customer)}</td><td>${esc(sale.type)}</td><td><span class="flow-amount flow-income">${money(sale.total)}</span></td><td><span class="flow-badge flow-income">${esc(sale.paymentStatus)}</span></td></tr>`).join('') || '<tr><td colspan="6">Todavía no hay ventas hoy.</td></tr>';
  if (!state.privateVisible) {
    document.querySelectorAll('.private-currency').forEach(node => {
      node.dataset.originalValue = node.dataset.originalValue || node.textContent;
      node.textContent = '••••••';
    });
  }
}
async function renderSubscriptionStatus() {
  const panel = $('#subscription-status-panel');
  if (!panel) return;
  const data = currentData();
  const isMaster = data.masterAccount === true;
  panel.closest('[data-master-settings]')?.classList.toggle('hidden', !isMaster);
  panel.classList.toggle('hidden', !isMaster);
  if (!isMaster) return;
  try {
    const settings = await getPlatformSubscriptionSettings();
    $('#subscription-plan-name').textContent = data.plan === 'pro' ? 'Pro permanente' : 'Estándar';
    $('#subscription-billing-cycle').textContent = data.billingCycle === 'annual'
      ? `Anual · ${money(settings.annualPrice)}`
      : data.billingCycle === 'monthly'
        ? `Mensual · ${money(settings.monthlyPrice)}`
        : 'No configurado';
    $('#subscription-period-end').textContent = data.currentPeriodEnd
      ? fmtDate(data.currentPeriodEnd)
      : data.planExpiresAt ? fmtDate(data.planExpiresAt) : 'Sin vencimiento';
    $('#subscription-trial-grace').textContent = data.trialEndsAt
      ? `Prueba hasta ${fmtDate(data.trialEndsAt)}`
      : data.graceUntil ? `Gracia hasta ${fmtDate(data.graceUntil)}`
        : `${settings.trialDays} días prueba · ${settings.graceDays} días gracia`;
    $('#subscription-plan-status').textContent = data.planStatus || 'active';
    $('#subscription-status-note').textContent = 'Los cobros reales se activan solo con un proveedor externo conectado, webhook firmado e idempotencia.';
  } catch (error) {
    $('#subscription-status-note').textContent = `No se pudo cargar el estado de suscripción: ${error.message}`;
  }
}
function stockClass(product) {
  if (Number(product.stock) <= 0) return 'danger';
  if (Number(product.stock) <= Number(product.minStock)) return 'warn';
  return '';
}
function renderFinanceOverview() {
  const data = currentData();
  const period = $('#dashboard-finance-period')?.value || '30';
  const now = new Date();
  const days = period === '7' ? 7 : period === 'month'
    ? now.getDate()
    : 30;
  const buckets = Array.from({ length: Math.min(days, 30) }, (_, index) => {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    date.setDate(now.getDate() - (Math.min(days, 30) - 1 - index));
    return date;
  });
  const salesByDay = buckets.map(date => data.sales
    .filter(sale => new Date(sale.date).toDateString() === date.toDateString())
    .reduce((sum, sale) => sum + Number(sale.total || 0), 0));
  const expensesByDay = buckets.map(date => (data.expenses || [])
    .filter(expense => expense.date === calendarDate(date))
    .reduce((sum, expense) => sum + Number(expense.amount || 0), 0));
  const purchasesByDay = buckets.map(date => (data.purchases || [])
    .filter(purchase => calendarDate(purchase.createdAt) === calendarDate(date))
    .reduce((sum, purchase) => sum + Number(purchase.totalCost || 0), 0));
  const max = Math.max(1, ...salesByDay, ...expensesByDay, ...purchasesByDay);
  if ($('#dashboard-finance-chart')) {
    $('#dashboard-finance-chart').innerHTML = buckets.map((date, index) => `
      <div class="finance-bar-group" title="${esc(fmtDate(date))}">
        <span class="finance-bar sales" style="height:${Math.round(salesByDay[index] / max * 100)}%"></span>
        <span class="finance-bar expense" style="height:${Math.round(expensesByDay[index] / max * 100)}%"></span>
        <span class="finance-bar investment" style="height:${Math.round(purchasesByDay[index] / max * 100)}%"></span>
      </div>`).join('');
  }
  const methods = ['Efectivo', 'Nequi', 'Bancolombia', 'Crédito'];
  if ($('#dashboard-payment-methods')) {
    $('#dashboard-payment-methods').innerHTML = methods.map(method => {
      const total = data.sales.filter(sale => sale.method === method).reduce((sum, sale) => sum + Number(sale.total || 0), 0);
      return `<div><span>${esc(method)}</span><strong class="private-currency">${money(total)}</strong></div>`;
    }).join('');
  }
  const net = data.sales.reduce((sum, sale) => sum + Number(sale.total || 0), 0)
    - (data.expenses || []).reduce((sum, expense) => sum + Number(expense.amount || 0), 0);
  if ($('#finance-metrics')) {
    $('#finance-metrics').innerHTML = `<article class="metric-card flow-card-income"><span>Ingresos</span><strong class="private-currency">${money(data.sales.reduce((sum, sale) => sum + Number(sale.total || 0), 0))}</strong></article>
      <article class="metric-card flow-card-expense"><span>Gastos</span><strong class="private-currency">${money((data.expenses || []).reduce((sum, expense) => sum + Number(expense.amount || 0), 0))}</strong></article>
      <article class="metric-card flow-card-investment"><span>Inversión en mercancía</span><strong class="private-currency">${money((data.purchases || []).reduce((sum, purchase) => sum + Number(purchase.totalCost || 0), 0))}</strong></article>
      <article class="metric-card"><span>Utilidad neta</span><strong class="private-currency">${money(net)}</strong></article>`;
  }
}
function renderStockView() {
  const filter = $('#inventory-stock-filter')?.value || 'all';
  const query = $('#inventory-search')?.value.trim().toLocaleLowerCase('es') || '';
  const products = currentData().products.filter(product => {
    const matchesQuery = `${product.sku} ${product.name} ${product.brand}`.toLocaleLowerCase('es').includes(query);
    const stock = Number(product.stock) || 0;
    const minimum = Number(product.minStock) || 0;
    const state = minimum <= 0 ? 'uncontrolled'
      : stock <= 0 ? 'out'
      : stock <= minimum ? 'minimum'
      : 'available';
    return matchesQuery && (filter === 'all' || state === filter);
  });
  if ($('#inventory-stock-rows')) {
    $('#inventory-stock-rows').innerHTML = products.map(product => {
      const stock = Number(product.stock) || 0;
      const minimum = Number(product.minStock) || 0;
      const state = minimum <= 0 ? 'Sin control' : stock <= 0 ? 'Agotado' : stock <= minimum ? 'Mínimo' : 'Disponible';
      const flow = state === 'Agotado' ? 'expense' : state === 'Mínimo' ? 'investment' : 'income';
      return `<tr class="flow-row-${flow}"><td><b>${esc(product.name)}</b><br><small>${esc(product.sku)}</small></td><td>${stock}</td><td>${minimum}</td><td><span class="flow-badge flow-${flow}">${esc(state)}</span></td><td><div class="row-actions"><button class="small-action" type="button" data-adjust-stock="${esc(product.sku)}" data-stock="${stock}">Ajustar</button><button class="small-action" type="button" data-edit-product="${esc(product.sku)}">Editar</button></div></td></tr>`;
    }).join('') || '<tr><td colspan="5">No hay productos para este filtro.</td></tr>';
  }
}
function renderExpenses() {
  const expenses = currentData().expenses || [];
  if ($('#expense-rows')) {
    $('#expense-rows').innerHTML = expenses.map(expense => `<tr class="${expense.category === 'mercancia' ? 'flow-row-investment' : 'flow-row-expense'}"><td>${fmtDate(expense.date)}</td><td><span class="flow-badge ${expense.category === 'mercancia' ? 'flow-investment' : 'flow-expense'}">${esc(expense.category)}</span></td><td>${esc(expense.vendor || '—')}</td><td>${esc(expense.method)}</td><td class="private-currency flow-amount ${expense.category === 'mercancia' ? 'flow-investment' : 'flow-expense'}">${money(expense.amount)}</td><td>${esc(expense.note || '')}</td><td><div class="row-actions"><button class="small-action" type="button" data-edit-expense="${esc(expense.id)}">Editar</button><button class="small-action" type="button" data-delete-expense="${esc(expense.id)}">Eliminar</button></div></td></tr>`).join('') || '<tr><td colspan="7">Sin gastos registrados.</td></tr>';
  }
}
function renderTeam() {
  const team = currentData().team || [];
  const canManage = ['owner', 'admin'].includes(currentData().role);
  if ($('#team-rows')) {
    $('#team-rows').innerHTML = team.map(member => `<tr><td>${esc(member.email || member.userId)}</td><td><select data-team-role="${esc(member.userId)}" aria-label="Rol del usuario" ${canManage ? '' : 'disabled'}><option value="owner" ${member.role === 'owner' ? 'selected' : ''}>Propietario</option><option value="admin" ${member.role === 'admin' ? 'selected' : ''}>Administrador</option><option value="staff" ${member.role === 'staff' ? 'selected' : ''}>Vendedor</option></select></td><td>${fmtDate(member.createdAt)}</td><td>${canManage ? `<button class="small-action" type="button" data-remove-team-member="${esc(member.userId)}">Retirar</button>` : '—'}</td></tr>`).join('') || '<tr><td colspan="4">Sin miembros visibles.</td></tr>';
  }
}
function renderInventory() {
  const query = $('#inventory-search').value.trim().toLocaleLowerCase('es');
  const products = currentData().products.filter(product => `${product.sku} ${product.barcode || ''} ${product.name} ${product.brand} ${product.category}`.toLocaleLowerCase('es').includes(query));
  const locations = (currentData().locations || []).filter(location => location.active);
  $('#inventory-rows').innerHTML = products.map(product => {
    const profit = Number(product.wholesale) - Number(product.cost);
    const margin = Number(product.wholesale) > 0 ? Math.round(profit / Number(product.wholesale) * 100) : 0;
    const byLocation = locations.map(location => `${esc(location.label)}: ${Number(currentData().locationInventory?.[location.id]?.[product.sku]) || 0}`).join('<br>');
    return `<tr class="${Number(product.stock) <= 0 ? 'flow-row-expense' : Number(product.stock) <= Number(product.minStock) ? 'flow-row-investment' : 'flow-row-income'}"><td><div class="product-cell">${product.image ? `<img class="thumb" src="${esc(product.image)}" alt="">` : '<span class="thumb">NTW</span>'}<span><b>${esc(product.name)}</b><small>${esc(product.sku)} · ${esc(product.brand)}</small></span></div></td><td><span class="stock-pill ${stockClass(product)}">${Number(product.stock)} / mín. ${Number(product.minStock)}</span></td><td>${byLocation || '—'}</td><td><span class="flow-amount flow-investment">${money(product.cost)}</span></td><td>${money(product.wholesale)}</td><td><span class="flow-amount flow-income">${money(profit)}</span></td><td>${margin}%</td><td><span class="status-pill ${product.status === 'Agotado' ? 'sold' : product.status === 'Oculto' ? 'hidden-status' : ''}">${esc(product.status)}</span></td><td><div class="row-actions"><button class="small-action" data-edit-product="${esc(product.sku)}">Editar</button><button class="small-action" data-status-product="${esc(product.sku)}" data-next-status="${product.status === 'Activo' ? 'Agotado' : 'Activo'}">${product.status === 'Activo' ? 'Agotar' : 'Activar'}</button><button class="small-action" data-hide-product="${esc(product.sku)}" data-next-status="${product.status === 'Oculto' ? 'Activo' : 'Oculto'}">${product.status === 'Oculto' ? 'Mostrar' : 'Ocultar'}</button><button class="small-action" data-delete-product="${esc(product.sku)}">Borrar</button></div></td></tr>`;
  }).join('') || '<tr><td colspan="9">No hay productos que coincidan.</td></tr>';
}

function receptionProductQuery() {
  const query = $('#reception-sku').value.trim().toLocaleLowerCase('es');
  return currentData().products.find(product =>
    product.sku === query
    || product.barcode === query
    || product.name.toLocaleLowerCase('es').includes(query)
  );
}

function renderReceptionOptions() {
  const products = currentData().products || [];
  $('#reception-product-options').innerHTML = products.map(product =>
    `<option value="${esc(product.sku)}">${esc(product.name)} · ${esc(product.barcode || product.sku)}</option>`
  ).join('');
  const locations = (currentData().locations || []).filter(location => location.active);
  const selected = $('#reception-location').value;
  $('#reception-location').innerHTML = locations.map(location =>
    `<option value="${esc(location.id)}">${esc(location.label)}</option>`
  ).join('');
  if (locations.some(location => location.id === selected)) $('#reception-location').value = selected;
  else if (locations.some(location => location.id === state.selectedLocationId)) {
    $('#reception-location').value = state.selectedLocationId;
  }
}

function renderReceptionCart() {
  $('#reception-cart-rows').innerHTML = state.receptionCart.map((item, index) => {
    const units = item.packCount * item.unitsPerPack;
    const serialCount = item.serials.length;
    return `<tr class="flow-row-investment"><td><b>${esc(item.name)}</b><small>${esc(item.sku)}</small></td><td><span class="flow-badge flow-investment">Entrada · ${item.unitsPerPack === 1 ? 'Unidad' : `Caja × ${item.unitsPerPack}`}</span></td><td>${units}</td><td><span class="flow-amount flow-investment">${money(item.purchaseTotal)}</span></td><td>${esc(item.lotCode || 'Sin lote')}${serialCount ? `<br><small>${serialCount} serial(es)</small>` : ''}</td><td><button class="small-action" type="button" data-remove-reception="${index}">Quitar</button></td></tr>`;
  }).join('') || '<tr><td colspan="6">El carrito de recepción está vacío.</td></tr>';
  $('#reception-confirm').disabled = state.receptionCart.length === 0;
}

function addReceptionItem() {
  const product = receptionProductQuery();
  if (!product) {
    toast('Busca primero un SKU existente. Para alta rápida usa el formulario completo de producto.');
    return;
  }
  const packCount = Number($('#reception-pack-count').value);
  const unitsPerPack = Number($('#reception-units-per-pack').value);
  const purchaseTotal = Number($('#reception-total-cost').value);
  const serials = $('#reception-serials').value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  if (!Number.isInteger(packCount) || packCount < 1 || ![1,10,15,100].includes(unitsPerPack)) {
    toast('Ingresa una presentación y cantidad válidas.');
    return;
  }
  if (!Number.isFinite(purchaseTotal) || purchaseTotal < 0) {
    toast('Ingresa un costo total válido.');
    return;
  }
  const duplicateSerial = serials.find(serial => state.receptionCart.some(item => item.serials.includes(serial)));
  if (duplicateSerial) {
    toast(`El serial ${duplicateSerial} ya está en este carrito.`);
    return;
  }
  state.receptionCart.push({
    sku: product.sku,
    name: product.name,
    packCount,
    unitsPerPack,
    purchaseTotal,
    lotCode: $('#reception-lot').value.trim(),
    serials
  });
  $('#reception-sku').value = '';
  $('#reception-pack-count').value = '1';
  $('#reception-units-per-pack').value = '1';
  $('#reception-total-cost').value = '0';
  $('#reception-lot').value = '';
  $('#reception-serials').value = '';
  renderReceptionCart();
}
function renderCredit() {
  const data = currentData();
  const clients = data.clients;
  $('#credit-rows').innerHTML = clients.map(client => `<tr><td><span class="status-pill ${client.kind === 'empresa' ? 'active' : ''}">${client.kind === 'empresa' ? 'Empresa' : 'Cliente'}</span></td><td><b>${esc(client.name)}</b><br><small>${esc(client.notes || '')}</small></td><td>${esc(client.phone)}</td><td>${money(client.limit)}</td><td class="${client.balance > 0 ? 'text-debt' : ''}">${money(client.balance)}</td><td>${fmtDate(client.dueDate)}</td><td><div class="row-actions"><button class="small-action" data-payment="${esc(client.id)}">Registrar abono</button><button class="small-action" data-remind="${esc(client.id)}">WhatsApp</button></div></td></tr>`).join('') || '<tr><td colspan="7">No hay clientes registrados.</td></tr>';
  $('#lead-rows').innerHTML = (data.leads || []).map(lead => `<tr><td><b>${esc(lead.name)}</b></td><td>${esc(lead.phone)}</td><td>${esc(lead.notes || '—')}</td><td>${esc(lead.source)}</td><td>${fmtDate(lead.createdAt)}</td><td><button class="small-action" data-edit-lead="${esc(lead.id)}">Editar nota</button></td></tr>`).join('') || '<tr><td colspan="6">Aún no hay contactos de la vitrina.</td></tr>';
  const leadsById = new Map((data.leads || []).map(lead => [lead.id, lead]));
  $('#quote-rows').innerHTML = (data.quotes || []).map(quote => {
    const lead = leadsById.get(quote.leadId);
    const items = quote.items.map(item => `${Number(item.quantity)} × ${item.name}${item.variant ? ` (${item.variant})` : ''}`).join(', ');
    const name = quote.customerName || lead?.name || 'Sin registro';
    const phone = quote.customerPhone || lead?.phone || '';
    return `<tr><td><b>${esc(quote.number)}</b>${quote.reference ? `<br><small>${esc(quote.reference)}</small>` : ''}</td><td>${esc(name)}${phone ? `<br><small>${esc(phone)}</small>` : ''}</td><td>${esc(quote.saleType)}</td><td>${esc(items)}</td><td>${money(quote.total)}</td><td><select data-quote-status="${esc(quote.id)}" aria-label="Estado de cotización"><option value="pendiente" ${quote.status === 'pendiente' ? 'selected' : ''}>Pendiente</option><option value="enviada_whatsapp" ${quote.status === 'enviada_whatsapp' ? 'selected' : ''}>Enviada por WhatsApp</option><option value="convertida" ${quote.status === 'convertida' ? 'selected' : ''}>Convertida</option></select></td><td>${fmtDate(quote.createdAt)}</td></tr>`;
  }).join('') || '<tr><td colspan="7">Aún no hay cotizaciones.</td></tr>';
  $('#payment-rows').innerHTML = data.payments.slice(0, 12).map(payment => `<tr><td>${fmtDate(payment.date)}</td><td>${esc(payment.client)}</td><td>${money(payment.amount)}</td><td>${esc(payment.method)}${payment.reference ? `<small>Ref. ${esc(payment.reference)}</small>` : ''}${payment.voucherUrl ? `<a class="small-action" href="${esc(payment.voucherUrl)}" target="_blank" rel="noopener noreferrer">Voucher ↗</a>` : ''}</td><td>${money(payment.remaining)}</td><td><select data-payment-status="${esc(payment.id)}" ${['owner','admin'].includes(data.role) && payment.status === 'pendiente_verificacion' ? '' : 'disabled'}><option value="pendiente_verificacion" ${payment.status === 'pendiente_verificacion' ? 'selected' : ''}>Pendiente verificación</option><option value="conciliado" ${payment.status === 'conciliado' ? 'selected' : ''}>Conciliado</option><option value="anulado" ${payment.status === 'anulado' ? 'selected' : ''}>Anulado</option></select></td></tr>`).join('') || '<tr><td colspan="6">Sin abonos registrados.</td></tr>';
}
function renderLocationTransfers() {
  const form = $('#location-transfer-form');
  if (!form) return;
  const locations = (currentData().locations || []).filter(location => location.active);
  const locationOptions = '<option value="">Selecciona una sede</option>' + locations.map(location => `<option value="${esc(location.id)}">${esc(location.label)}</option>`).join('');
  ['sourceLocation','destinationLocation'].forEach(name => {
    const select = form.elements[name];
    const previous = select.value;
    select.innerHTML = locationOptions;
    if (locations.some(location => location.id === previous)) select.value = previous;
  });
  const productSelect = form.elements.sku;
  const previousSku = productSelect.value;
  productSelect.innerHTML = '<option value="">Selecciona un producto</option>' + currentData().products.map(product => `<option value="${esc(product.sku)}">${esc(product.name)} · ${esc(product.sku)}</option>`).join('');
  if (currentData().products.some(product => product.sku === previousSku)) productSelect.value = previousSku;
  const labels = new Map(locations.map(location => [location.id, location.label]));
  const canApprove = ['owner','admin'].includes(currentData().role);
  $('#location-transfer-rows').innerHTML = (currentData().transfers || []).map(transfer => {
    const actions = transfer.status === 'requested' && canApprove
      ? `<button class="small-action" data-approve-transfer="${esc(transfer.id)}">Aprobar / despachar</button>`
      : transfer.status === 'in_transit'
        ? `<button class="small-action" data-receive-transfer="${esc(transfer.id)}">Confirmar recepción</button>` : '';
    return `<tr><td>${fmtDate(transfer.requestedAt)}<br><span class="status-pill">${esc(transfer.status)}</span></td><td>${esc(labels.get(transfer.sourceLocationId) || 'Sede')} → ${esc(labels.get(transfer.destinationLocationId) || 'Sede')}</td><td>${transfer.items.map(item => `${esc(item.name)} × ${item.quantity}`).join('<br>')}</td><td>${money(transfer.totalValue)}</td><td>${actions}</td></tr>`;
  }).join('') || '<tr><td colspan="5">Sin traslados registrados.</td></tr>';
}
function renderUpcomingItems() {
  const form = $('#upcoming-item-form');
  if (!form) return;
  const locations = (currentData().locations || []).filter(location => location.active);
  const selected = form.elements.destinationLocation.value;
  form.elements.destinationLocation.innerHTML = '<option value="">Sin sede asignada</option>' + locations.map(location => `<option value="${esc(location.id)}">${esc(location.label)}</option>`).join('');
  if (locations.some(location => location.id === selected)) form.elements.destinationLocation.value = selected;
  const labels = new Map(locations.map(location => [location.id, location.label]));
  $('#upcoming-item-rows').innerHTML = (currentData().upcomingItems || []).map(item =>
    `<tr><td><b>${esc(item.name)}</b><small>${esc(item.brand)} · ${esc(item.category)}</small>${item.posterUrl ? `<img class="thumb" src="${esc(item.posterUrl)}" alt="">` : ''}${item.mediaUrl ? `<a class="small-action" href="${esc(item.mediaUrl)}" target="_blank" rel="noopener noreferrer">Abrir ${item.mediaType} ↗</a>` : ''}</td><td>${item.expectedDate ? fmtDate(item.expectedDate) : 'Por confirmar'}</td><td>${esc(labels.get(item.destinationLocationId) || '—')}</td><td>${item.active && item.showInStorefront ? 'Visible' : 'Oculto'}</td><td><button class="small-action" data-edit-upcoming="${esc(item.id)}">Editar</button><button class="small-action" data-delete-upcoming="${esc(item.id)}">Eliminar</button></td></tr>`
  ).join('') || '<tr><td colspan="5">Sin próximos ingresos publicados.</td></tr>';
}
function renderHistory() {
  const movements = currentData().movements;
  const types = [...new Set(movements.map(item => item.type).filter(Boolean))];
  const filter = $('#movement-filter');
  const current = filter.value;
  filter.innerHTML = '<option value="">Todos los tipos</option>' + types.map(type => `<option>${esc(type)}</option>`).join('');
  filter.value = types.includes(current) ? current : '';
  const query = $('#movement-search').value.trim().toLocaleLowerCase('es');
  const shown = movements.filter(item => (!filter.value || item.type === filter.value) && `${item.sku} ${item.product} ${item.detail} ${item.type}`.toLocaleLowerCase('es').includes(query));
  $('#movement-rows').innerHTML = shown.map(item => {
    const quantity = Number(item.quantity) || 0;
    const flow = /compra|ingreso|entrada/i.test(item.type) ? 'investment'
      : quantity < 0 || /salida|ajuste|merma|devol/i.test(item.type) ? 'expense'
        : 'income';
    const label = flow === 'investment' ? 'Inversión' : flow === 'expense' ? 'Salida' : 'Ingreso';
    return `<tr class="flow-row-${flow === 'income' ? 'income' : flow === 'expense' ? 'expense' : 'investment'}"><td>${fmtDate(item.date)}</td><td><span class="flow-badge flow-${flow === 'income' ? 'income' : flow === 'expense' ? 'expense' : 'investment'}">${esc(label)} · ${esc(item.type)}</span></td><td>${esc(item.sku)}</td><td>${esc(item.product)}</td><td><span class="flow-amount flow-${flow === 'income' ? 'income' : flow === 'expense' ? 'expense' : 'investment'}">${quantity < 0 ? '' : '+'}${quantity}</span></td><td>${esc(item.detail)}</td></tr>`;
  }).join('') || '<tr><td colspan="6">Sin movimientos para este filtro.</td></tr>';
  renderSalesHistory();
  $('#cash-session-rows').innerHTML = (currentData().cashSessions || []).map(session => {
    const difference = Number(session.difference || 0);
    const differenceFlow = difference > 0 ? 'income' : difference < 0 ? 'expense' : 'investment';
    return `<tr><td><span class="status-pill ${session.status === 'open' ? '' : 'hidden-status'}">${session.status === 'open' ? 'Abierta' : 'Cerrada'}</span></td><td>${money(session.openingCash)}</td><td>${session.closingCash == null ? '—' : money(session.closingCash)}</td><td><span class="flow-amount flow-income">${session.expectedCash == null ? '—' : money(session.expectedCash)}</span></td><td><span class="flow-amount flow-${differenceFlow}">${session.difference == null ? '—' : money(session.difference)}</span></td><td>${fmtDate(session.openedAt)}</td></tr>`;
  }).join('') || '<tr><td colspan="6">Todavía no hay sesiones de caja.</td></tr>';
  const cashLocations = new Map((currentData().locations || []).map(location => [location.id, location.label]));
  $('#cash-movement-rows').innerHTML = (currentData().cashMovements || []).map(movement =>
    `<tr class="${movement.type === 'entrada' ? 'flow-row-income' : 'flow-row-expense'}"><td>${fmtDate(movement.createdAt)}</td><td><span class="flow-badge ${movement.type === 'entrada' ? 'flow-income' : 'flow-expense'}">${movement.type === 'entrada' ? 'Entrada' : 'Salida'}</span></td><td><span class="flow-amount ${movement.type === 'entrada' ? 'flow-income' : 'flow-expense'}">${money(movement.amount)}</span></td><td>${esc(movement.reason)}</td><td>${esc(cashLocations.get(movement.locationId) || '—')}</td><td>${esc(String(movement.cashSessionId || '').slice(0, 8))}</td></tr>`
  ).join('') || '<tr><td colspan="6">Todavía no hay entradas o retiros manuales.</td></tr>';
}
function renderSalesHistory() {
  const query = ($('#sales-search')?.value || '').trim().toLocaleLowerCase('es');
  const sales = currentData().sales.filter(sale =>
    !query || `${sale.id} ${sale.customer} ${sale.method} ${sale.paymentStatus}`.toLocaleLowerCase('es').includes(query)
  );
  const locations = new Map((currentData().locations || []).map(location => [location.id, location.label]));
  $('#sales-rows').innerHTML = sales.map(sale => {
    const crossLocation = sale.locationId && sale.fulfillmentLocationId && sale.locationId !== sale.fulfillmentLocationId;
    const fulfillmentOptions = sale.fulfillmentStatus === 'pendiente_despacho'
      ? [['pendiente_despacho','Pendiente despacho'],['listo_retiro','Listo para retiro']]
      : sale.fulfillmentStatus === 'listo_retiro'
        ? [['listo_retiro','Listo para retiro'],['entregado','Entregado']]
        : [[sale.fulfillmentStatus,'Entregado']];
    const fulfillment = crossLocation
      ? `<small>${esc(locations.get(sale.locationId) || 'Sede')} → ${esc(locations.get(sale.fulfillmentLocationId) || 'Sede')}</small><select data-sale-fulfillment="${esc(sale.id)}" ${sale.fulfillmentStatus === 'entregado' ? 'disabled' : ''}>${fulfillmentOptions.map(([value,label]) => `<option value="${value}" ${sale.fulfillmentStatus === value ? 'selected' : ''}>${label}</option>`).join('')}</select>`
      : esc(locations.get(sale.locationId) || '—');
    return `<tr class="flow-row-income"><td>${fmtDate(sale.date)}</td><td>${esc(sale.id)}</td><td>${esc(sale.customer)}</td><td>${esc(sale.method)} · ${esc(sale.paymentStatus)}</td><td><span class="flow-amount flow-income">${money(sale.total)}</span></td><td><span class="flow-amount flow-income">${money(sale.profit)}</span></td><td>${fulfillment}</td><td><button class="small-action" data-receipt="${esc(sale.id)}">Recibo</button></td></tr>`;
  }).join('') || '<tr><td colspan="8">Sin ventas para esta búsqueda.</td></tr>';
}
function renderCreditSelect() {
  const clients = currentData().clients;
  $('#credit-client').innerHTML = '<option value="">Selecciona un cliente</option>' + clients.map(client => `<option value="${esc(client.id)}">${esc(client.name)} · saldo ${money(client.balance)}</option>`).join('');
}
function renderPosProducts() {
  const locationInventory = currentData().locationInventory?.[state.fulfillmentLocationId] || {};
  const products = currentData().products.filter(product =>
    product.status === 'Activo' && product.availabilityMode !== 'descontinuado'
  );
  const categories = [...new Set(products.map(product => String(product.category || '').trim() || 'Sin categoría'))]
    .sort((first, second) => first.localeCompare(second, 'es'));
  if (state.posCategory !== 'all' && !categories.includes(state.posCategory)) state.posCategory = 'all';
  $('#pos-category-filters').innerHTML = [
    `<button type="button" class="pos-category-chip ${state.posCategory === 'all' ? 'selected' : ''}" data-pos-category="all" aria-pressed="${state.posCategory === 'all'}">Todos</button>`,
    ...categories.map(category => `<button type="button" class="pos-category-chip ${state.posCategory === category ? 'selected' : ''}" data-pos-category="${esc(category)}" aria-pressed="${state.posCategory === category}">${esc(category)}</button>`)
  ].join('');
  const query = $('#pos-sku-entry').value.trim().toLocaleLowerCase('es');
  const visibleProducts = products.filter(product => {
    const category = String(product.category || '').trim() || 'Sin categoría';
    const matchesCategory = state.posCategory === 'all' || category === state.posCategory;
    const searchable = `${product.name} ${product.sku} ${product.barcode || ''} ${product.brand || ''} ${category} ${product.variants || ''}`.toLocaleLowerCase('es');
    return matchesCategory && (!query || searchable.includes(query));
  });
  $('#pos-result-count').textContent = query
    ? `${visibleProducts.length} ${visibleProducts.length === 1 ? 'resultado' : 'resultados'}`
    : `${visibleProducts.length} productos · Lector USB: Enter`;
  const old = $('#pos-product').value;
  const availableProducts = products.filter(product =>
    product.availabilityMode === 'bajo_pedido' || Number(locationInventory[product.sku]) > 0
  );
  $('#pos-product').innerHTML = '<option value="">Selecciona un producto</option>' + availableProducts.map(product => `<option value="${esc(product.sku)}">${esc(product.name)} · ${esc(product.sku)} · stock ${locationInventory[product.sku]}</option>`).join('');
  if (availableProducts.some(product => product.sku === old)) $('#pos-product').value = old;
  $('#pos-product-grid').innerHTML = visibleProducts.length ? visibleProducts.map(product => {
    const stock = Number(locationInventory[product.sku]) || 0;
    const stockMinimum = Number(product.minStock) || 0;
    const availabilityMode = product.availabilityMode || 'en_sede';
    const stockState = availabilityMode === 'bajo_pedido'
      ? 'on-order'
      : stock < 1
        ? 'out'
        : stockMinimum > 0 && stock <= stockMinimum
          ? 'low'
          : 'available';
    const price = Number($('#pos-type').value === 'Mayorista' ? product.wholesale : product.retail) || 0;
    const image = product.image
      ? `<img src="${esc(product.image)}" alt="" loading="lazy">`
      : `<span aria-hidden="true">${esc(String(product.name || product.sku).slice(0, 2).toLocaleUpperCase('es'))}</span>`;
    const details = [product.brand, product.puffs ? `${product.puffs} puffs` : '', product.abvOrVolume].filter(Boolean).join(' · ');
    const stockLabel = stockState === 'on-order'
      ? 'Bajo pedido'
      : stockState === 'out'
        ? 'Agotado'
        : stockState === 'low'
          ? `Stock bajo · ${stock} en sede`
          : `${stock} en sede`;
    return `<article class="pos-product-card ${stockState === 'out' ? 'out-of-stock' : ''}">
      <div class="pos-product-photo">${image}<span class="pos-product-stock ${stockState}">${stockLabel}</span></div>
      <div class="pos-product-copy"><h3>${esc(product.name)}</h3><p>${esc(details || product.category || 'Producto')}</p>
        <div class="pos-product-buy"><strong>${money(price)}</strong><button type="button" data-pos-add-product="${esc(product.sku)}" aria-label="Agregar ${esc(product.name)}" ${stockState === 'out' ? 'disabled' : ''}>+</button></div>
      </div>
    </article>`;
  }).join('') : `<div class="pos-empty-results"><strong>${query ? 'Sin coincidencias' : 'No hay productos para vender'}</strong><span>${query ? 'Prueba con otro nombre, SKU o categoría.' : 'Recibe productos o revisa el inventario de la sede seleccionada.'}</span><div class="pos-empty-actions"><button type="button" class="small-action" data-open-tab="inventory">Ir a inventario</button><button type="button" class="small-action" data-open-tab="inventory">Registrar recepción</button></div></div>`;
  renderPosLines();
}
function variantsFor(product) {
  return String(product.variants || '').split(',').map(value => value.trim()).filter(Boolean);
}
function addPosProduct(sku) {
  const product = currentData().products.find(item =>
    item.sku === sku && item.status === 'Activo' && item.availabilityMode !== 'descontinuado'
  );
  if (!product) return toast('Selecciona un producto activo.');
  const available = Number(currentData().locationInventory?.[state.fulfillmentLocationId]?.[product.sku]) || 0;
  if (available < 1 && product.availabilityMode !== 'bajo_pedido') {
    return toast('Este producto no tiene existencias en la sede de despacho seleccionada.');
  }
  const variant = variantsFor(product)[0] || 'Estándar';
  const existing = state.posItems.find(item => item.sku === product.sku && item.variant === variant);
  if (existing) {
    if (product.availabilityMode !== 'bajo_pedido' && existing.quantity >= available) return toast('No hay suficiente stock en la sede de despacho.');
    existing.quantity++;
  } else state.posItems.push({ sku: product.sku, variant, quantity: 1 });
  playPosTone(800, 0.1);
  $('#pos-sku-entry').value = '';
  $('#pos-product').value = product.sku;
  renderPosProducts();
}
function renderPosSoundToggle() {
  const button = $('#pos-sound-toggle');
  if (!button) return;
  button.textContent = state.posSoundEnabled ? '🔊' : '🔇';
  button.setAttribute('aria-label', state.posSoundEnabled ? 'Silenciar sonidos' : 'Activar sonidos');
  button.setAttribute('aria-pressed', String(state.posSoundEnabled));
  button.title = state.posSoundEnabled ? 'Silenciar sonidos del POS' : 'Activar sonidos del POS';
}
function playPosTone(frequency, duration) {
  if (!state.posSoundEnabled) return;
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) return;
  try {
    posAudioContext ||= new AudioContextConstructor();
    if (posAudioContext.state === 'suspended') {
      posAudioContext.resume().catch(error => console.warn('No se pudo reanudar el audio del POS.', error));
    }
    const oscillator = posAudioContext.createOscillator();
    const gain = posAudioContext.createGain();
    const start = posAudioContext.currentTime;
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(0.14, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
    oscillator.connect(gain);
    gain.connect(posAudioContext.destination);
    oscillator.start(start);
    oscillator.stop(start + duration);
  } catch (error) {
    if (!posAudioUnavailableNotified) {
      console.warn('No se pudo reproducir el sonido sintético del POS.', error);
      posAudioUnavailableNotified = true;
    }
  }
}
function openPosPayment() {
  if (!state.posItems.length) {
    playPosTone(200, 0.2);
    toast('Agrega por lo menos un producto antes de cobrar.');
    return;
  }
  const dialog = $('#pos-payment-dialog');
  if (dialog && !dialog.open) dialog.showModal();
}
function resetPosTicket({ confirmDiscard = false, hideReceipt = true } = {}) {
  if (confirmDiscard && state.posItems.length
    && !window.confirm('¿Descartar los productos del carrito e iniciar un ticket nuevo?')) return false;
  state.posItems = [];
  state.posCategory = 'all';
  $('#pos-sku-entry').value = '';
  $('#pos-customer').value = '';
  $('#pos-phone').value = '';
  $('#pos-sale-note').value = '';
  $('#payment-provider-profile').value = '';
  $('#payment-reference').value = '';
  $('#payment-voucher').value = '';
  $('#credit-client').value = '';
  $('#pos-method').value = 'Efectivo';
  $('#pos-method').dispatchEvent(new Event('change'));
  const dialog = $('#pos-payment-dialog');
  if (dialog.open) dialog.close();
  if (hideReceipt) {
    $('#receipt').classList.add('hidden');
    $('#receipt').replaceChildren();
  }
  renderPosProducts();
  return true;
}
function renderPosLines() {
  const products = currentData().products;
  $('#pos-cart-count').textContent = String(state.posItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0));
  $('#pos-lines').innerHTML = state.posItems.length ? state.posItems.map((item, index) => {
    const product = products.find(row => row.sku === item.sku);
    if (!product) return '';
    const variants = variantsFor(product);
    const quantityAvailable = Number(currentData().locationInventory?.[state.fulfillmentLocationId]?.[product.sku]) || 0;
    const unitPrice = Number($('#pos-type').value === 'Mayorista' ? product.wholesale : product.retail) || 0;
    return `<article class="pos-line" data-pos-index="${index}"><div class="pos-line-main"><span><b>${esc(product.name)}</b><small>${esc(product.sku)} · ${quantityAvailable} en sede</small></span><button type="button" class="pos-remove-item" data-pos-remove="${index}" aria-label="Quitar ${esc(product.name)}">×</button></div><div class="pos-line-controls"><select data-pos-variant aria-label="Variante de ${esc(product.name)}">${variants.map(variant => `<option ${variant === item.variant ? 'selected' : ''}>${esc(variant)}</option>`).join('') || '<option>Estándar</option>'}</select><div class="pos-quantity-control"><button type="button" data-pos-quantity-step="-1" aria-label="Reducir cantidad">−</button><input data-pos-quantity type="number" min="1" max="${quantityAvailable}" value="${item.quantity}" aria-label="Cantidad de ${esc(product.name)}"><button type="button" data-pos-quantity-step="1" aria-label="Aumentar cantidad">+</button></div><strong class="pos-line-subtotal">${money(unitPrice * Number(item.quantity || 0))}</strong></div></article>`;
  }).join('') : '<div class="pos-empty-cart"><span aria-hidden="true">＋</span><strong>Tu carrito está vacío</strong><small>Escanea un código o elige un producto del catálogo.</small></div>';
  calculatePosTotal();
}
function calculatePosTotal() {
  const type = $('#pos-type').value;
  const total = state.posItems.reduce((sum, item) => {
    const product = currentData().products.find(row => row.sku === item.sku);
    return sum + (product ? Number(type === 'Mayorista' ? product.wholesale : product.retail) * item.quantity : 0);
  }, 0);
  $('#pos-total').textContent = money(total);
  $('#pos-payment-total').textContent = money(total);
}
let wompiConfigCheckSequence = 0;
function refreshWompiConfigurationStatus(config = currentData().config || {}) {
  const status = $('#wompi-config-status');
  if (!status) return;
  const provider = $('#settings-form [name="paymentProvider"]')?.value || 'manual';
  const credentialsPanel = $('#store-wompi-credentials');
  const sequence = ++wompiConfigCheckSequence;
  credentialsPanel?.classList.toggle('hidden', provider !== 'wompi');
  if (provider !== 'wompi') {
    status.textContent = provider === 'bold'
      ? 'Bold abre un enlace externo; no recibe el total exacto del carrito ni confirma automáticamente el pago. La tienda debe verificarlo.'
      : 'La transferencia / QR manual queda pendiente hasta que la tienda confirme el ingreso. La prueba gratis y el cobro recurrente no están habilitados.';
    status.classList.remove('warning');
    return;
  }
  if (!config.storeId || !state.token) {
    status.textContent = 'Inicia sesión con un administrador de esta tienda para consultar su propia configuración Wompi.';
    status.classList.add('warning');
    return;
  }
  status.textContent = 'Validando la configuración de ventas de esta tienda…';
  status.classList.remove('warning');
  postAction({
    action: 'storePaymentConfigurationStatus',
    token: state.token,
    storeId: config.storeId
  })
    .then(result => {
      if (sequence !== wompiConfigCheckSequence) return;
      status.textContent = result.configured
        ? 'Credenciales de checkout guardadas para esta tienda. Configura la URL de eventos y valida en modo de prueba antes de operar; NTW no ha realizado un cobro real.'
        : 'Configura la clave pública, la firma de integridad y el secreto de eventos propios de esta tienda. No hay tokenización ni cobros recurrentes.';
      status.classList.toggle('warning', result.configured !== true);
      const webhook = $('#store-wompi-webhook-url');
      if (webhook) webhook.textContent = result.webhookUrl || 'No disponible';
    })
    .catch(error => {
      if (sequence !== wompiConfigCheckSequence) return;
      status.textContent = `No se pudo validar la configuración de Wompi: ${error.message}`;
      status.classList.add('warning');
    });
}

function renderSettings() {
  const form = $('#settings-form');
  const config = currentData().config || {};
  const homeContent = normalizePublicHomeContent(config.publicHomeContent);
  form.elements.storeName.value = config.storeName || '';
  form.elements.initials.value = config.initials || 'NTW';
  form.elements.adminEmail.value = config.adminEmail || '';
  form.elements.whatsapp.value = config.whatsapp || '';
  form.elements.pickupAddress.value = config.pickupAddress || '';
  form.elements.pickupLatitude.value = config.pickupLatitude || '';
  form.elements.pickupLongitude.value = config.pickupLongitude || '';
  const pickupLocationAvailable = config.pickupLocationAvailable !== false;
  const pickupLocationStatus = $('#pickup-location-status');
  pickupLocationStatus.textContent = pickupLocationAvailable
    ? 'El domicilio usa este punto como origen para calcular distancias y mostrar rutas.'
    : 'Aplica 20261228080000_courier_portal_profile_finance_tracking.sql para configurar el punto de recogida.';
  pickupLocationStatus.classList.toggle('warning', !pickupLocationAvailable);
  ['pickupAddress', 'pickupLatitude', 'pickupLongitude'].forEach(name => {
    form.elements[name].disabled = !pickupLocationAvailable;
  });
  $('#use-pickup-location').disabled = !pickupLocationAvailable;
  form.elements.currency.value = config.currency || 'COP';
  form.elements.logo.value = config.logo || '';
  form.elements.logoFile.value = '';
  form.elements.paletteSourceFile.value = '';
  form.elements.heroImageUrl.value = config.heroImageUrl || '';
  form.elements.heroMediaType.value = config.heroMediaType || getHeroMediaType(config.heroImageUrl);
  form.elements.heroImageFile.value = '';
  const seasonalPresentation = normalizeSeasonalPresentation(config.seasonalPresentation);
  form.elements.bannerImageUrl.value = seasonalPresentation.bannerUrl;
  form.elements.bannerImageFile.value = '';
  form.elements.seasonalTextMode.value = seasonalPresentation.textMode;
  form.elements.seasonalText.value = seasonalPresentation.text;
  form.elements.seasonalTextColor.value = seasonalPresentation.textColor;
  form.elements.seasonalTextStyle.value = seasonalPresentation.textStyle;
  form.elements.seasonalTextBold.checked = seasonalPresentation.textBold;
  form.elements.seasonalTextUnderline.checked = seasonalPresentation.textUnderline;
  form.elements.seasonalOverlayOpacity.value = String(seasonalPresentation.overlayOpacity);
  $('#seasonal-overlay-value').textContent = `${seasonalPresentation.overlayOpacity}%`;
  form.elements.sideImageUrl.value = seasonalPresentation.sideUrl;
  form.elements.sideImageFile.value = '';
  form.elements.sideMirror.checked = seasonalPresentation.sideMirror;
  form.elements.bannerFixed.checked = seasonalPresentation.bannerFixed;
  const heroImageAvailable = config.heroImageAvailable !== false;
  $('#hero-image-settings-status').textContent = heroImageAvailable
    ? 'Medio listo para guardar por URL o archivo. Para videos, elige YouTube/Vimeo o MP4/WebM.'
    : 'Aplica 20261226100000_store_hero_image.sql después de 20261226090000_public_storefront_content.sql para habilitar esta imagen.';
  $('#hero-image-settings-status').classList.toggle('warning', !heroImageAvailable);
  form.querySelectorAll('[data-hero-image]').forEach(control => { control.disabled = !heroImageAvailable; });
  form.elements.textureUrl.value = config.textureUrl || '';
  form.elements.textureFile.value = '';
  form.elements.headingFont.value = config.headingFont || 'sans';
  form.elements.instagramUrl.value = config.instagramUrl || '';
  form.elements.tiktokUrl.value = config.tiktokUrl || '';
  form.elements.facebookUrl.value = config.facebookUrl || '';
  form.elements.youtubeUrl.value = config.youtubeUrl || '';
  form.elements.footer.value = config.footer || '';
  form.elements.bannerTitle.value = config.bannerTitle || 'Tu tienda, a tu estilo.';
  form.elements.bannerSubtitle.value = config.bannerSubtitle || 'Productos seleccionados, precios claros y disponibilidad actualizada.';
  homeContent.features.forEach((feature, index) => {
    form.elements[`homeFeatureTitle${index + 1}`].value = feature.title;
    form.elements[`homeFeatureDescription${index + 1}`].value = feature.description;
  });
  form.elements.homeCtaLabel.value = homeContent.ctaLabel;
  form.elements.homeCtaAction.value = homeContent.ctaAction;
  renderMerchandisingProductOptions(homeContent.sections);
  form.elements.showUpcoming.checked = homeContent.sections.showUpcoming;
  form.elements.showFeatured.checked = homeContent.sections.showFeatured;
  form.elements.showPromotions.checked = homeContent.sections.showPromotions;
  form.elements.upcomingSkus.querySelectorAll('option').forEach(option => {
    option.selected = homeContent.sections.upcomingSkus.includes(option.value);
  });
  form.elements.featuredSkus.querySelectorAll('option').forEach(option => {
    option.selected = homeContent.sections.featuredSkus.includes(option.value);
  });
  form.elements.canvaCatalogUrl.value = homeContent.canvaCatalogUrl;
  form.elements.canvaCatalogMode.value = homeContent.canvaCatalogMode;
  const publicHomeContentAvailable = config.publicHomeContentAvailable !== false;
  const homeContentStatus = $('#public-home-content-status');
  homeContentStatus.textContent = publicHomeContentAvailable
    ? 'Edita la información pública que aparece antes del inicio de sesión.'
    : 'Aplica 20261226090000_public_storefront_content.sql en Supabase para habilitar el guardado de estas tarjetas y del botón principal.';
  homeContentStatus.classList.toggle('warning', !publicHomeContentAvailable);
  form.querySelectorAll('[data-home-content]').forEach(control => { control.disabled = !publicHomeContentAvailable; });
  const dynamicHomeContentAvailable = config.dynamicHomeContentAvailable === true;
  const dynamicContentStatus = $('#dynamic-home-content-status');
  dynamicContentStatus.textContent = dynamicHomeContentAvailable
    ? 'Los bloques se guardan por tienda en public_home_content y solo muestran productos activos de esta tienda.'
    : 'Aplica 20261226110000_store_dynamic_sections.sql para habilitar estos bloques y el enlace de Canva. El catálogo actual sigue funcionando.';
  dynamicContentStatus.classList.toggle('warning', !dynamicHomeContentAvailable);
  form.querySelectorAll('[data-dynamic-home-content]').forEach(control => { control.disabled = !dynamicHomeContentAvailable; });
  form.elements.requireCustomerDetails.checked = config.requireCustomerDetails === true;
  form.elements.theme.value = config.theme || 'oscuro';
  form.elements.seasonalMode.value = normalizeSeasonalMode(config.seasonalMode);
  form.elements.catalogLayout.value = config.catalogLayout || 'tarjetas-ntw';
  form.elements.storeLayout.value = config.storeLayout || 'cards';
  form.elements.primaryColor.value = config.primaryColor || '#334155';
  form.elements.accentColor.value = config.accentColor || '#C8F169';
  form.elements.paymentProvider.value = config.paymentProvider || 'manual';
  form.elements.paymentAccount.value = config.paymentAccount || '';
  form.elements.paymentInstructions.value = config.paymentInstructions || '';
  form.elements.paymentQrUrl.value = config.paymentQrUrl || '';
  form.elements.paymentManualEnabled.checked = config.paymentManualEnabled !== false;
  form.elements.paymentReceiptWhatsapp.checked = config.paymentReceiptWhatsapp !== false;
  form.elements.paymentFeePercent.value = String(Number(config.paymentFeePercent) || 0);
  form.elements.paymentFeeFixedCop.value = String(Number(config.paymentFeeFixedCop) || 0);
  form.elements.paymentLink.value = config.paymentLink || '';
  const hasPro = config.plan === 'pro' || config.masterAccount === true;
  document.querySelectorAll('#settings-form [data-pro-feature]').forEach(label => {
    label.querySelectorAll('input,select,textarea,button').forEach(control => { control.disabled = !hasPro; });
    label.classList.toggle('feature-locked', !hasPro);
  });
  refreshWompiConfigurationStatus(config);
  renderPlanOverview();
  renderSuppliers();
  document.querySelectorAll('[data-store-name]').forEach(node => { node.textContent = config.storeName || 'Nico the World'; });
  showBrandLogo(document.querySelector('.site-header .brand-mark'), config.logo, config.initials, config.storeName);
  document.querySelectorAll('[data-admin-login-mark]').forEach(mark => showBrandLogo(mark, config.logo, config.initials, config.storeName));
  document.documentElement.dataset.theme = config.theme || 'minimal';
  document.documentElement.style.setProperty('--brand-primary', config.primaryColor || '#334155');
  document.documentElement.style.setProperty('--brand-accent', config.accentColor || '#C8F169');
  applyBrandContrast(config.primaryColor || '#334155', config.accentColor || '#C8F169', config.theme || 'minimal');
  document.documentElement.dataset.brandFont = config.headingFont === 'rounded' ? 'rounded' : 'sans';
  syncSettingsPreview();
  renderChannelLinks();
}
function renderMerchandisingProductOptions(sections = {}) {
  const products = (currentData().products || []).filter(product => product.status === 'Activo');
  ['upcomingSkus', 'featuredSkus'].forEach(name => {
    const select = $('#settings-form').elements[name];
    const selected = new Set(sections[name] || [...select.selectedOptions].map(option => option.value));
    const options = products.map(product =>
      `<option value="${esc(product.sku)}" ${selected.has(product.sku) ? 'selected' : ''}>${esc(product.name)} · ${esc(product.sku)}</option>`
    );
    selected.forEach(sku => {
      if (!products.some(product => product.sku === sku)) {
        options.push(`<option value="${esc(sku)}" selected disabled>${esc(sku)} · no disponible en la tienda</option>`);
      }
    });
    select.innerHTML = options.join('');
  });
}
function renderPlanOverview() {
  const config = currentData().config || {};
  const isMaster = config.masterAccount === true;
  const isPro = config.plan === 'pro';
  const requestForm = $('#pro-membership-request-form');
  const requestPanel = $('#pro-membership-request');
  const now = new Date();
  const expiration = config.planExpiresAt ? new Date(config.planExpiresAt) : null;
  const hasFutureTerm = Boolean(expiration && Number.isFinite(expiration.getTime()) && expiration > now);
  const activeMembership = isPro && ['active', 'grace', 'past_due'].includes(config.planStatus)
    && (!expiration || (Number.isFinite(expiration.getTime()) && expiration > now));
  const expiredMembershipState = ['active', 'grace', 'past_due'].includes(config.planStatus)
    && expiration && Number.isFinite(expiration.getTime()) && expiration <= now;
  const reactivationOnly = config.planStatus === 'inactive' && config.wasPro === true && hasFutureTerm;
  const canRequest = !isMaster && !activeMembership && !reactivationOnly
    && config.planStatus !== 'pending_approval'
    && (expiredMembershipState
      || ['standard', 'expired', 'cancelled', 'inactive', 'pending_payment'].includes(config.planStatus));
  $('#current-plan-badge').textContent = isMaster ? 'NTW maestra · Pro' : isPro ? 'Pro' : 'Estándar';
  $('#current-plan-summary').textContent = isMaster
    ? 'Esta cuenta tiene acceso Pro sin paywall en nico-the-world. Puede administrar los planes, pero no acceder a productos, proveedores ni datos privados de otras tiendas.'
    : isPro
      ? `Pro activo${config.planExpiresAt ? ` hasta ${fmtDate(config.planExpiresAt)}` : ''}. Los límites y permisos se aplican en Supabase.`
      : expiredMembershipState
        ? `La vigencia Pro venció el ${fmtDate(config.planExpiresAt)}; inicia una nueva solicitud de pago para renovar.`
        : reactivationOnly
        ? `La cuenta padre desactivó los beneficios Pro; la vigencia pagada continúa hasta ${fmtDate(config.planExpiresAt)}. Solicita la reactivación al padre.`
        : config.planStatus === 'pending_approval'
          ? 'La solicitud Pro está pendiente de revisión por la cuenta padre; no vuelvas a pagar.'
          : config.planStatus === 'pending_payment'
            ? 'El pago Pro está pendiente de confirmación. Puedes reintentar el checkout con el mismo ciclo.'
            : config.planStatus === 'expired'
              ? `La membresía Pro venció${config.planExpiresAt ? ` el ${fmtDate(config.planExpiresAt)}` : ''}; inicia una nueva solicitud de pago para renovar.`
              : 'Plan Estándar activo. Puedes solicitar una membresía Pro desde este módulo; la activación requiere verificación de pago por la cuenta padre.';
  if (requestPanel) requestPanel.classList.toggle('hidden', !canRequest);
  if (requestForm && config.planStatus === 'pending_payment' && config.subscriptionPaymentProvider === 'wompi') {
    requestForm.elements.billingCycle.value = config.billingCycle || 'monthly';
    requestForm.elements.paymentProvider.value = 'wompi';
    requestForm.elements.billingCycle.disabled = true;
    requestForm.elements.paymentProvider.disabled = true;
    requestForm.querySelector('button[type="submit"]')?.replaceChildren(document.createTextNode('Reintentar checkout Wompi'));
  } else if (requestForm) {
    requestForm.elements.billingCycle.disabled = false;
    requestForm.elements.paymentProvider.disabled = false;
    requestForm.querySelector('button[type="submit"]')?.replaceChildren(document.createTextNode('Continuar con solicitud Pro'));
  }
  if (canRequest && requestForm?.elements.paymentProvider.value === 'manual_qr') {
    loadMasterProPaymentPresentation();
  }
  renderEcosystemStores();
  renderMemberships();
  renderMembershipReports();
  renderRegisteredCompanies();
  renderPurchaseRelationships();
  renderEcosystemNotifications();
}

function loadMasterProPaymentPresentation() {
  if (masterProPaymentContentPromise) return masterProPaymentContentPromise;
  masterProPaymentContentPromise = getPublicData('nico-the-world').then(data => {
    const content = data?.config?.publicHomeContent || {};
    state.masterProPaymentContent = content;
    const qr = content.proPaymentQr || '';
    const image = $('#pro-membership-qr-image');
    const instructions = $('#pro-membership-qr-instructions');
    if (image) {
      image.src = qr;
      image.hidden = !qr;
    }
    if (instructions) {
      instructions.textContent = content.proPaymentInstructions || (qr
        ? 'Realiza el pago con el QR y adjunta el comprobante. La cuenta padre lo revisará.'
        : 'La cuenta padre aún no ha publicado el QR. Solicita instrucciones antes de consignar.');
    }
  }).catch(error => {
    masterProPaymentContentPromise = null;
    console.error('No se pudo cargar el QR de membresía Pro de la cuenta padre:', error);
    const instructions = $('#pro-membership-qr-instructions');
    if (instructions) instructions.textContent = `No se pudo cargar el medio de pago Pro: ${error.message || error}`;
  });
  return masterProPaymentContentPromise;
}

function syncProMembershipPaymentFields() {
  const form = $('#pro-membership-request-form');
  if (!form) return;
  const manual = form.elements.paymentProvider.value === 'manual_qr';
  form.querySelectorAll('[data-pro-payment-manual]').forEach(node => {
    node.hidden = !manual;
  });
  if (manual) loadMasterProPaymentPresentation();
}
function renderRegisteredCompanies() {
  const list = $('#registered-company-list');
  const errorNode = $('#registered-company-error');
  if (!list) return;
  const data = currentData();
  const storeId = data.config?.storeId || '';
  const isMaster = data.config?.masterAccount === true;
  const crmError = data.crmErrors?.registeredCompanies || '';
  const reportStatus = $('#registered-company-report-status');
  if (reportStatus) reportStatus.textContent = '';
  if (errorNode) {
    errorNode.textContent = crmError ? `Error al consultar empresas registradas: ${crmError}` : '';
  }
  if (crmError) {
    console.error('No se pudieron cargar las empresas registradas:', crmError);
    list.innerHTML = '<p class="form-note text-debt">No se pudo consultar el registro de empresas.</p>';
    return;
  }
  const companies = (data.registeredCompanies || []).filter(store => store.sourceStoreId === storeId);
  list.innerHTML = companies.length ? companies.map(store => {
    const status = store.status === 'active' ? 'Activa'
      : store.status === 'pending' ? 'Pendiente'
        : store.status === 'suspended' ? 'Suspendida'
          : store.status === 'deleted' ? 'Eliminada' : 'Sin estado';
    const expiresAt = store.planExpiresAt ? new Date(store.planExpiresAt) : null;
    const isUnexpired = !expiresAt || (Number.isFinite(expiresAt.getTime()) && expiresAt > new Date());
    const activeMembership = store.plan === 'pro'
      && ['active', 'grace', 'past_due'].includes(store.planStatus)
      && isUnexpired;
    const pendingMembership = ['pending_payment', 'pending_approval'].includes(store.planStatus);
    const protectedPriorMembership = store.wasPro === true
      && store.planStatus === 'inactive'
      && expiresAt
      && Number.isFinite(expiresAt.getTime())
      && expiresAt > new Date();
    const hasMembershipHistory = store.plan === 'pro' || store.requestedPlan === 'pro' || store.wasPro === true;
    const billingCycle = store.billingCycle === 'annual' ? 'Anual'
      : store.billingCycle === 'monthly' ? 'Mensual' : '';
    const plan = hasMembershipHistory || pendingMembership
      ? `Pro${billingCycle ? ` · ${billingCycle}` : ''} · ${esc(store.planStatus || 'estado no disponible')}`
      : 'Estándar';
    const accountState = store.status === 'active' ? 'Activa'
      : store.status === 'pending' ? 'Pendiente'
        : store.status === 'suspended' ? 'Suspendida'
          : store.status === 'deleted' ? 'Eliminada' : 'Sin estado';
    const nextStatus = store.status === 'active' ? 'suspended' : 'active';
    const actionLabel = store.status === 'deleted' ? 'Restaurar cuenta'
      : nextStatus === 'active' ? 'Activar cuenta' : 'Desactivar cuenta';
    const standardActions = store.status === 'deleted'
      ? `<button class="small-action" data-ecosystem-status="active" data-ecosystem-store="${esc(store.storeId)}">Restaurar cuenta</button>`
      : `<button class="small-action" data-ecosystem-status="${esc(nextStatus)}" data-ecosystem-store="${esc(store.storeId)}">${actionLabel}</button><button class="small-action" data-ecosystem-status="deleted" data-ecosystem-store="${esc(store.storeId)}">Eliminar (reversible)</button>`;
    const openReportStatus = store.reportStatus || '';
    const reportActions = openReportStatus
      ? `<small>Reporte a cuenta padre: ${esc(openReportStatus)}.</small>`
      : `<button class="small-action" data-pro-report-action="review" data-pro-report-store="${esc(store.storeId)}">Reportar a cuenta padre</button><button class="small-action" data-pro-report-action="suspension" data-pro-report-store="${esc(store.storeId)}">Solicitar suspensión / baja</button>`;
    const lifecycleActions = activeMembership || protectedPriorMembership
      ? isMaster
        ? store.status === 'deleted'
          ? `<button class="small-action" data-ecosystem-status="active" data-ecosystem-store="${esc(store.storeId)}">Restaurar cuenta</button>`
          : `<button class="small-action" data-ecosystem-status="deleted" data-ecosystem-store="${esc(store.storeId)}">Eliminar cuenta (reversible)</button>`
        : reportActions
      : pendingMembership
        ? '<small>Solicitud Pro pendiente; solo la cuenta padre puede resolver el pago o la activación.</small>'
        : standardActions;
    return `<article class="ecosystem-store-card"><div><strong>${esc(store.name || store.slug)}</strong><small>${esc(store.slug)} · ${esc(store.ownerEmail || 'Correo pendiente')}</small><small>${plan} · Cuenta: ${accountState}</small></div><span class="status-pill ${accountState === 'Activa' ? 'active' : 'inactive'}">${accountState}</span><div class="ecosystem-store-actions">${lifecycleActions}</div></article>`;
  }).join('') : '<p class="form-note">No hay empresas registradas desde el enlace de esta tienda.</p>';
}
function renderEcosystemStores() {
  const stores = currentData().ecosystems || [];
  const list = $('#ecosystem-store-list');
  if (!list) return;
  const counts = { active: 0, pending: 0, suspended: 0, deleted: 0, unknown: 0 };
  stores.forEach(store => {
    if (Object.hasOwn(counts, store.status)) counts[store.status]++;
    else counts.unknown++;
  });
  const isQaStore = store =>
    /^Tienda QA Aislada$/i.test(String(store.name || '').trim())
    || /^store-[0-9a-f]{8}$/i.test(String(store.slug || '').trim());
  const hiddenQaStores = stores.filter(isQaStore);
  const operationalStores = stores.filter(store => !isQaStore(store));
  const storesWithMembers = operationalStores.filter(store => store.memberCount > 0);
  const memberlessStores = operationalStores.filter(store => store.memberCount === 0);
  const nonQaMemberlessStores = memberlessStores.filter(store => !hiddenQaStores.includes(store));
  const isRootAccount = currentData().config?.masterAccount === true;
  const disabledStores = stores.filter(store => store.storeActive === false).length;
  const unknownOperationalStores = stores.filter(store => store.storeActive == null).length;
  $('#ecosystem-store-summary').textContent = `${storesWithMembers.length} tienda(s) con filas de membresía · ${nonQaMemberlessStores.length} registro(s) sin miembros pendientes de revisión · ${hiddenQaStores.length} registro(s) QA ocultos · estados de todos los ${stores.length} registros hijos directos: ${counts.active} activos, ${counts.pending} pendientes, ${counts.suspended} suspendidos, ${counts.deleted} eliminados, ${counts.unknown} desconocidos · stores.active=false: ${disabledStores} · estado operativo no disponible: ${unknownOperationalStores}`;
  const renderStoreCard = store => {
    const expires = store.planExpiresAt ? new Date(store.planExpiresAt) : null;
    const daysLeft = expires && !Number.isNaN(expires.getTime())
      ? Math.max(0, Math.ceil((expires.getTime() - Date.now()) / 86400000))
      : null;
    const planExpired = expires && !Number.isNaN(expires.getTime()) && expires <= new Date();
    const validity = store.plan === 'pro'
      ? expires ? planExpired ? `Pro vencido ${fmtDate(store.planExpiresAt)}` : `Pro vence ${fmtDate(store.planExpiresAt)} · ${daysLeft} día(s)` : 'Pro sin fecha de vencimiento'
      : 'Estándar sin vencimiento';
    const paymentStatus = store.planStatus || 'sin_estado';
    const billing = store.billingCycle === 'annual' ? 'Anual'
      : store.billingCycle === 'monthly' ? 'Mensual'
        : 'Sin ciclo';
    const provider = store.paymentProvider ? String(store.paymentProvider) : 'Sin proveedor';
    const paymentReference = store.paymentReference ? String(store.paymentReference) : 'Sin referencia';
    const hasProMembership = store.plan === 'pro'
      || store.requestedPlan === 'pro'
      || store.wasPro === true
      || ['pending_payment', 'pending_approval'].includes(store.planStatus);
    const proLifecycleProtected = ['pending_payment', 'pending_approval'].includes(store.planStatus)
      || (store.plan === 'pro'
        && ['active', 'grace', 'past_due'].includes(store.planStatus)
        && (!store.planExpiresAt || new Date(store.planExpiresAt) > new Date()))
      || protectedPriorMembership;
    const membershipActive = store.plan === 'pro'
      && ['active', 'grace', 'past_due'].includes(store.planStatus)
      && (!store.planExpiresAt || new Date(store.planExpiresAt) > new Date());
    const protectedPriorMembership = store.wasPro === true
      && store.planStatus === 'inactive'
      && store.planExpiresAt
      && Number.isFinite(new Date(store.planExpiresAt).getTime())
      && new Date(store.planExpiresAt) > new Date();
    const state = store.status === 'active' ? 'Activo'
      : store.status === 'pending' ? 'Pendiente de aprobación'
        : store.status === 'suspended' ? 'Suspendido'
          : store.status === 'deleted' ? 'Eliminado (reversible)' : `Estado: ${esc(store.status || 'desconocido')}`;
    const nextStatus = store.status === 'active' ? 'suspended' : 'active';
    const action = store.status === 'deleted' ? 'Restaurar'
      : nextStatus === 'active' ? 'Aprobar / activar' : 'Suspender';
    const lineage = store.predatesHierarchy === true
      ? 'Alta anterior al corte · verificar origen'
      : store.predatesHierarchy === false
        ? 'Alta posterior al corte de jerarquía'
        : 'Origen de alta no confirmado';
    const parentSlug = store.parentStoreSlug || currentData().config?.slug || 'no disponible';
    const sourceLabel = store.sourceStoreSlug ? ` · Enlace de origen: ${esc(store.sourceStoreSlug)}` : '';
    const memberLabel = store.memberCount === 0
      ? 'Sin filas de membresía'
      : `${store.memberCount} fila(s) en store_members`;
    const created = store.createdAt ? ` · creada ${fmtDate(store.createdAt)}` : '';
    const operationalState = store.storeActive === false
      ? 'Deshabilitada en stores.active'
      : store.storeActive !== true
        ? 'Estado stores.active no disponible'
        : store.activeUntil && new Date(store.activeUntil) <= new Date()
          ? `Vigencia operativa vencida ${fmtDate(store.activeUntil)}`
          : store.activeUntil
            ? `Operativa hasta ${fmtDate(store.activeUntil)}`
            : 'Operativa sin vencimiento';
    const statusClass = store.status === 'active' ? 'active' : store.status === 'pending' ? 'hidden-status' : 'inactive';
    const vouchers = isRootAccount
      ? currentRegistrationVouchers().filter(voucher => voucher.storeId === store.storeId)
      : [];
    const voucherMarkup = vouchers.length
      ? vouchers.map(voucher => `<small>Comprobante: ${esc(voucher.originalName || voucher.reference || 'voucher')} · ${esc(voucher.status)} ${voucher.url ? `· <a href="${esc(voucher.url)}" target="_blank" rel="noopener">Abrir</a>` : ''}${voucher.status === 'pending_approval' ? ` · <button class="text-button" type="button" data-registration-voucher-status="approved" data-voucher-id="${esc(voucher.id)}">Aprobar comprobante</button><button class="text-button" type="button" data-registration-voucher-status="rejected" data-voucher-id="${esc(voucher.id)}">Rechazar</button>` : ''}</small>`).join('')
      : isRootAccount ? '<small>Comprobante: no adjunto</small>' : '';
    const membershipLabel = hasProMembership
      ? `Membresía Pro ${membershipActive ? 'activa' : `· ${esc(paymentStatus)}`}`
      : 'Sin membresía Pro activa';
    const paymentDetails = isRootAccount
      ? `<small>Pago: ${esc(paymentStatus)} · ${esc(billing)} · ${esc(provider)} · Referencia: ${esc(paymentReference)}</small>${voucherMarkup}`
      : `<small>${membershipLabel}</small>`;
    const canManageLifecycle = store.sourceStoreId === currentData().config?.storeId;
    const standardActions = `<button class="small-action" data-ecosystem-status="${esc(nextStatus)}" data-ecosystem-store="${esc(store.storeId)}">${action}</button>${store.status === 'pending' ? `<button class="small-action" data-ecosystem-status="deleted" data-ecosystem-store="${esc(store.storeId)}">Rechazar</button>` : ''}${store.status !== 'deleted' && store.status !== 'pending' ? `<button class="small-action" data-ecosystem-status="deleted" data-ecosystem-store="${esc(store.storeId)}">Eliminar (reversible)</button>` : ''}`;
    const lifecycleActions = proLifecycleProtected
      ? isRootAccount && canManageLifecycle && store.status !== 'deleted'
        ? `<button class="small-action" data-ecosystem-status="deleted" data-ecosystem-store="${esc(store.storeId)}">Eliminar cuenta (reversible)</button><small>Los beneficios Pro se gestionan en Clientes / CRM → Membresías.</small>`
        : '<small>Membresía de solo lectura; solo la cuenta padre puede cambiar sus beneficios.</small>'
      : canManageLifecycle
        ? standardActions
        : '<small>Solo lectura: esta empresa se registró desde otro enlace.</small>';
    return `<article class="ecosystem-store-card"><div><strong>${esc(store.name)}</strong><small>${esc(store.slug)} · Padre: ${esc(parentSlug)}${sourceLabel} · ${esc(validity)}${created}</small><small>${esc(memberLabel)} · ${esc(lineage)} · ${esc(operationalState)}</small>${paymentDetails}</div><span class="status-pill ${statusClass}">${state}</span><div class="ecosystem-store-actions">${lifecycleActions}</div></article>`;
  };
  const storeCards = storesWithMembers.map(renderStoreCard).join('');
  const unverifiedCards = nonQaMemberlessStores.map(renderStoreCard).join('');
  const qaCards = hiddenQaStores.map(renderStoreCard).join('');
  const registeredStoresMessage = storeCards
    ? storeCards
    : '<p class="form-note">No hay tiendas con miembros vinculados; los registros sin miembros se pueden revisar aparte.</p>';
  const reviewList = nonQaMemberlessStores.length
    ? `<details class="ecosystem-review-list"><summary>Registros sin miembros · revisar o desactivar (${nonQaMemberlessStores.length})</summary><p class="form-note">No se consideran negocios registrados por no tener filas en store_members. Se conservan y no se eliminan automáticamente.</p>${unverifiedCards}</details>`
    : '';
  const qaList = isRootAccount && qaCards
    ? `<details class="ecosystem-review-list qa-review-list"><summary>Diagnóstico raíz · registros QA ocultos (${hiddenQaStores.length})</summary><p class="form-note">Visible solo en esta vista interna. No forman parte del listado operativo y conservan sus acciones reversibles e historial.</p>${qaCards}</details>`
    : '';
  list.innerHTML = `${registeredStoresMessage}${reviewList}${qaList}`;
}

function renderMemberships() {
  const rows = $('#membership-rows');
  if (!rows) return;
  const eventRows = $('#membership-event-rows');
  const stores = currentData().memberships || [];
  const crmError = currentData().crmErrors?.memberships || '';
  const errorNode = $('#membership-error');
  if (errorNode) errorNode.textContent = crmError ? `Error al consultar membresías: ${crmError}` : '';
  if (crmError) {
    console.error('No se pudieron cargar las membresías maestras:', crmError);
    rows.innerHTML = `<tr><td colspan="7"><span class="text-debt">Error al consultar membresías:</span> ${esc(crmError)}</td></tr>`;
  } else rows.innerHTML = stores.map(store => {
    const status = store.planStatus || (store.plan === 'pro' ? 'active' : 'standard');
    const expiresAt = store.planExpiresAt ? new Date(store.planExpiresAt) : null;
    const isExpired = Boolean(expiresAt && Number.isFinite(expiresAt.getTime()) && expiresAt <= new Date());
    const effectiveStatus = ['active', 'grace', 'past_due'].includes(status) && isExpired ? 'expired' : status;
    const expires = store.planExpiresAt ? fmtDate(store.planExpiresAt) : 'Sin vencimiento';
    const wasPro = store.wasPro === true ? ' · Fue Pro' : '';
    const active = store.plan === 'pro'
      && ['active', 'grace', 'past_due'].includes(status)
      && (!expiresAt || !isExpired);
    const hasUnexpiredPriorMembership = store.wasPro === true
      && status === 'inactive'
      && store.planExpiresAt
      && new Date(store.planExpiresAt) > new Date();
    const paymentVerified = store.paymentProvider === 'manual_qr'
      ? store.voucherStatus === 'approved'
      : store.paymentStatus === 'reconciled';
    const canActivate = !active && store.ecosystemStatus !== 'deleted'
      && ((status === 'pending_approval' && paymentVerified) || hasUnexpiredPriorMembership);
    const action = active
      ? `<button class="small-action" data-membership-status="inactive" data-membership-store="${esc(store.storeId)}">Desactivar</button>`
      : canActivate
        ? `<button class="small-action" data-membership-status="active" data-membership-store="${esc(store.storeId)}">${status === 'pending_approval' ? 'Activar Pro' : 'Reactivar Pro'}</button>`
        : effectiveStatus === 'pending_payment'
          ? 'Esperando pago conciliado'
          : 'Requiere una nueva solicitud de pago';
    const payment = [
      store.paymentProvider ? `Pago: ${esc(store.paymentProvider)}` : '',
      store.paymentReference ? `Ref: ${esc(store.paymentReference)}` : '',
      store.paymentStatus ? esc(store.paymentStatus) : ''
    ].filter(Boolean).join(' · ');
    const vouchers = currentRegistrationVouchers().filter(voucher => voucher.storeId === store.storeId);
    const receipt = vouchers.length
      ? vouchers.map(voucher => `${esc(voucher.status)}${voucher.url ? ` · <a href="${esc(voucher.url)}" target="_blank" rel="noopener">Ver comprobante</a>` : ''}${voucher.status === 'pending_approval' ? ` · <button class="text-button" type="button" data-registration-voucher-status="approved" data-voucher-id="${esc(voucher.id)}">Aprobar</button><button class="text-button" type="button" data-registration-voucher-status="rejected" data-voucher-id="${esc(voucher.id)}">Rechazar</button>` : ''}`).join('<br>')
      : store.voucherStatus ? esc(store.voucherStatus) : 'Sin comprobante';
    const cycle = store.billingCycle === 'annual' ? 'Anual' : store.billingCycle === 'monthly' ? 'Mensual' : 'Sin ciclo';
    const accountState = store.ecosystemStatus === 'deleted' ? ' · Cuenta eliminada' : '';
    const membershipAction = store.ecosystemStatus === 'deleted'
      ? `${active ? action : 'Revisa Empresas registradas para restaurar la cuenta.'} · Cuenta eliminada`
      : action;
    return `<tr><td><b>${esc(store.companyName)}</b>${esc(wasPro)}${accountState}</td><td>${esc(store.ownerEmail || 'Sin correo visible')}</td><td>${esc(store.plan || 'standard')} · ${cycle} · ${esc(effectiveStatus)}</td><td>${payment || 'Sin pago conciliado'}</td><td>${receipt}</td><td>${esc(expires)}</td><td>${membershipAction}</td></tr>`;
  }).join('') || '<tr><td colspan="7">No hay membresías registradas.</td></tr>';
  if (!eventRows) return;
  const historyError = currentData().crmErrors?.membershipEvents || '';
  const historyErrorNode = $('#membership-event-error');
  if (historyErrorNode) {
    historyErrorNode.textContent = historyError
      ? `Error al consultar historial de pagos/activaciones: ${historyError}`
      : '';
  }
  if (historyError) {
    eventRows.innerHTML = `<tr><td colspan="7"><span class="text-debt">${esc(historyError)}</span></td></tr>`;
    return;
  }
  const events = currentData().membershipEvents || [];
  eventRows.innerHTML = events.map(event => `<tr>
    <td>${fmtDate(event.occurredAt)}</td>
    <td>${esc(event.companyName)}<br><small>${esc(event.ownerEmail)}</small></td>
    <td>${esc(event.eventType)}</td><td>${esc(event.status)}</td>
    <td>${esc(event.billingCycle || '—')}${event.amountCop ? ` · ${money(event.amountCop)}` : ''}</td>
    <td>${esc(event.paymentReference || '—')} · ${esc(event.paymentProvider || '')}</td>
    <td>${esc(event.actorEmail || 'Sistema')}</td>
  </tr>`).join('') || '<tr><td colspan="7">Todavía no hay eventos de pago o activación.</td></tr>';
}
function renderMembershipReports() {
  const list = $('#membership-report-list');
  if (!list) return;
  const data = currentData();
  const error = data.crmErrors?.membershipReports || '';
  const errorNode = $('#membership-report-error');
  if (errorNode) errorNode.textContent = error ? `Error al consultar reportes: ${error}` : '';
  if (error) {
    console.error('No se pudieron cargar los reportes Pro:', error);
    list.innerHTML = '<p class="form-note text-debt">No se pudieron consultar los reportes a la cuenta padre.</p>';
    return;
  }
  const reports = data.membershipReports || [];
  list.innerHTML = reports.length ? reports.map(report => `
    <article class="ecosystem-store-card">
      <div><strong>${esc(report.companyName || report.storeSlug || 'Empresa')}</strong>
        <small>${esc(report.ownerEmail || 'Correo no disponible')} · Origen: ${esc(report.originStoreSlug || 'no disponible')}</small>
        <small>Solicitud: ${esc(report.requestedAction)} · Membresía: ${esc(report.planStatus)} · Ciclo: ${esc(report.billingCycle || 'sin ciclo')}</small>
        <small>${esc(report.reason)} · ${fmtDate(report.createdAt)}</small></div>
      <span class="status-pill ${report.status === 'resolved' ? 'active' : 'hidden-status'}">${esc(report.status)}</span>
      <div class="ecosystem-store-actions">
        ${report.status === 'open' ? `<button class="small-action" data-pro-report-status="reviewing" data-pro-report-id="${esc(report.id)}">Tomar en revisión</button>` : ''}
        ${report.status !== 'resolved' ? `<button class="small-action" data-pro-report-status="resolved" data-pro-report-id="${esc(report.id)}">Resolver</button>` : ''}
      </div>
    </article>`).join('') : '<p class="form-note">No hay reportes Pro abiertos o recientes.</p>';
}
function renderPurchaseRelationships() {
  const list = $('#purchase-relationship-list');
  if (!list) return;
  const storeId = currentData().config?.storeId;
  const relationships = currentData().purchaseRelationships || [];
  list.innerHTML = relationships.length ? relationships.map(link => {
    const isSupplier = link.supplierStoreId === storeId;
    const state = link.status === 'active' ? 'Activo'
      : link.status === 'pending' ? 'Pendiente'
        : link.status === 'suspended' ? 'Suspendido' : 'Rechazado';
    const control = isSupplier && link.status === 'pending'
      ? `<button class="small-action" data-relationship-status="active" data-relationship-id="${esc(link.id)}">Aprobar</button><button class="small-action" data-relationship-status="rejected" data-relationship-id="${esc(link.id)}">Rechazar</button>`
      : isSupplier && link.status !== 'rejected'
        ? `<button class="small-action" data-relationship-status="${link.status === 'active' ? 'suspended' : 'active'}" data-relationship-id="${esc(link.id)}">${link.status === 'active' ? 'Suspender' : 'Reactivar'}</button>`
        : '';
    return `<article class="ecosystem-store-card"><div><strong>${isSupplier ? `Solicitud de ${esc(link.buyerName)}` : `Proveedor: ${esc(link.supplierName)}`}</strong><small>${isSupplier ? esc(link.buyerSlug) : esc(link.supplierSlug)}</small></div><span class="status-pill ${link.status === 'active' ? 'active' : 'hidden-status'}">${state}</span><div class="ecosystem-store-actions">${control}</div></article>`;
  }).join('') : '<p class="form-note">No hay solicitudes de vínculo mayorista.</p>';
}
function renderEcosystemNotifications() {
  const list = $('#ecosystem-notification-list');
  if (!list) return;
  const notifications = currentData().ecosystemNotifications || [];
  list.innerHTML = notifications.length ? notifications.map(item => {
    const payload = item.payload || {};
    const text = item.type === 'business_registered'
      ? `Nuevo negocio: ${payload.store_name || payload.store_slug || 'pendiente'} · ${payload.status || 'pendiente'}`
      : item.type === 'supplier_link_requested'
        ? `Solicitud mayorista de ${payload.store_name || payload.store_slug || 'un negocio'}`
        : item.type === 'person_registered'
          ? 'Se registró una nueva Persona para esta tienda.'
          : item.type === 'supplier_link_status_changed'
            ? `Respuesta de ${payload.store_name || payload.store_slug || 'un proveedor'}: ${payload.status || 'actualizado'}.`
            : item.type === 'business_status_changed'
              ? `Estado de ${payload.store_slug || 'un negocio'}: ${payload.status || 'actualizado'}.`
          : 'Aviso operativo del ecosistema.';
    return `<article class="ecosystem-store-card"><div><strong>${esc(text)}</strong><small>${fmtDate(item.createdAt)}</small></div>${item.readAt ? '<span class="status-pill hidden-status">Leído</span>' : `<button class="small-action" data-mark-notification-read="${esc(item.id)}">Marcar leído</button>`}</article>`;
  }).join('') : '<p class="form-note">No hay avisos nuevos.</p>';
}
function renderSuppliers() {
  const canManage = ['owner', 'admin'].includes(currentData().role);
  document.querySelectorAll('[data-tab="suppliers"], #tab-suppliers').forEach(node => node.classList.toggle('hidden', !canManage));
  if (!canManage) {
    if ($('#tab-suppliers').classList.contains('active')) activeTab('dashboard');
    return;
  }
  const suppliers = currentData().suppliers || [];
  const hasPro = currentData().config?.plan === 'pro' || currentData().config?.masterAccount === true;
  $('#supplier-capacity').textContent = `${suppliers.length} / ${hasPro ? '1.000' : '20'} proveedores`;
  $('#supplier-rows').innerHTML = suppliers.length ? suppliers.map(supplier => `<tr><td>${esc(supplier.name)}</td><td>${esc(supplier.contactName || '—')}</td><td>${esc(supplier.phone || '—')}</td><td>${esc(supplier.email || '—')}</td><td><span class="status-pill ${supplier.active ? 'active' : 'inactive'}">${supplier.active ? 'Activo' : 'Inactivo'}</span></td><td><button class="small-action" data-edit-supplier="${esc(supplier.id)}">Editar</button> <button class="small-action" data-delete-supplier="${esc(supplier.id)}">Eliminar</button></td></tr>`).join('') : '<tr><td colspan="6">Aún no hay proveedores registrados para esta tienda.</td></tr>';
  renderSupplierMappings();
  renderSupplierQuotes();
}
function renderSupplierMappings() {
  const data = currentData();
  const products = data.products || [];
  const storeId = data.config?.storeId || '';
  const relationships = (data.purchaseRelationships || []).filter(link =>
    link.buyerStoreId === storeId && link.status === 'active'
  );
  const mappings = data.supplierMappings || [];
  $('#supplier-mapping-product').innerHTML = `<option value="">Selecciona un producto</option>${products.map(product =>
    `<option value="${esc(product.sku)}">${esc(product.name)} · ${esc(product.sku)}</option>`
  ).join('')}`;
  $('#supplier-mapping-store').innerHTML = `<option value="">Selecciona una tienda vinculada</option>${relationships.map(link =>
    `<option value="${esc(link.supplierStoreId)}">${esc(link.supplierName)} · ${esc(link.supplierSlug)}</option>`
  ).join('')}`;
  $('#supplier-mapping-rows').innerHTML = mappings.length ? mappings.map(mapping => {
    const product = products.find(item => item.id === mapping.buyerProductId);
    const relation = relationships.find(item => item.supplierStoreId === mapping.supplierStoreId);
    const external = (data.suppliers || []).find(item => item.id === mapping.externalSupplierId);
    return `<tr><td>${esc(product?.name || 'Producto eliminado')}<small>${esc(product?.sku || '')}</small></td><td>${esc(relation?.supplierName || external?.name || 'Origen no disponible')}</td><td>${esc(mapping.supplierSku)}</td><td>${money(mapping.surcharge)}</td><td><span class="status-pill ${mapping.active ? 'active' : 'inactive'}">${mapping.active ? 'Activo' : 'Inactivo'}</span></td><td><button class="small-action" data-edit-supplier-mapping="${esc(mapping.id)}">Editar</button></td></tr>`;
  }).join('') : '<tr><td colspan="6">Todavía no hay SKU vinculados a tiendas proveedoras.</td></tr>';
  const quoteMappings = mappings.filter(mapping =>
    mapping.active && mapping.source === 'parent_supplier_stock'
    && relationships.some(link => link.supplierStoreId === mapping.supplierStoreId)
  );
  $('#supplier-quote-mapping').innerHTML = `<option value="">Selecciona un mapeo</option>${quoteMappings.map(mapping => {
    const product = products.find(item => item.id === mapping.buyerProductId);
    const supplier = relationships.find(item => item.supplierStoreId === mapping.supplierStoreId);
    return `<option value="${esc(mapping.id)}">${esc(product?.name || 'Producto')} · ${esc(supplier?.supplierName || 'Proveedor')} · ${esc(mapping.supplierSku)}</option>`;
  }).join('')}`;
}
function renderSupplierQuotes() {
  const data = currentData();
  const quotes = (data.quotes || []).filter(quote => quote.supplierSnapshot);
  const schemaReady = data.supplierQuoteSnapshotsReady !== false;
  $('#supplier-quote-schema-note').classList.toggle('hidden', schemaReady);
  $('#supplier-quote-form').querySelector('button[type=submit],button:not([type])').disabled = !schemaReady;
  $('#supplier-quote-rows').innerHTML = quotes.length ? quotes.map(quote => {
    const item = quote.items[0] || {};
    const snapshot = quote.supplierSnapshot;
    return `<tr><td>${esc(quote.number)}<small>${esc(quote.status)}</small></td><td>${esc(quote.customerName || 'Cliente')}<small>${esc(item.name || '')} · ${esc(item.variant || 'Estándar')}</small></td><td>${Number(item.quantity) || 0}</td><td>${money(item.unit_price)}</td><td>${money(quote.total)}</td><td>${money(snapshot.supplierUnitCost)}</td><td>${money(snapshot.surchargePerUnit)}</td><td>${money(snapshot.grossProfit)}</td><td><button class="small-action" data-share-supplier-quote="${esc(quote.id)}">Compartir</button></td></tr>`;
  }).join('') : '<tr><td colspan="9">Las cotizaciones vinculadas aparecerán aquí con su traza privada de proveedor y margen.</td></tr>';
}
function resetSupplierMappingForm() {
  const form = $('#supplier-mapping-form');
  form.reset();
  form.elements.active.checked = true;
  form.elements.surcharge.value = '0';
}
function supplierQuoteShareText(quote) {
  const item = quote.items[0] || {};
  return [
    `Cotización ${quote.number} · ${currentData().config.slug || ''}`,
    `${Number(item.quantity) || 0} × ${item.name || item.sku || 'Producto'}${item.variant && item.variant !== 'Estándar' ? ` · ${item.variant}` : ''}`,
    `Precio por unidad: ${money(item.unit_price)}`,
    `Total: ${money(quote.total)}`,
    quote.reference || 'Existencias sujetas a confirmación del proveedor; no reservadas.'
  ].filter(Boolean).join('\n');
}
function resetSupplierForm() {
  const form = $('#supplier-form');
  form.reset();
  form.elements.id.value = '';
  form.elements.active.checked = true;
}

function promotionText(promotion) {
  const tiers = (promotion.priceTiers || []).map(tier => `• ${Number(tier.quantity) || 1} x ${money(tier.price)}${tier.label ? ` · ${tier.label}` : ''}`).join('\n');
  return promotion.whatsappCopy?.trim() || `${promotion.promoTag ? `[${promotion.promoTag}] ` : ''}${promotion.title}${promotion.productName ? ` · ${promotion.productName}` : ''}\n${tiers}\n${currentData().config.slug || ''}`;
}
function activePromotionFor(product) {
  const now = Date.now();
  return (currentData().promotions || []).filter(promotion =>
    promotion.active && promotion.productId === product.id
    && (!promotion.startsAt || new Date(promotion.startsAt).getTime() <= now)
    && (!promotion.endsAt || new Date(promotion.endsAt).getTime() > now)
  );
}
function productShareMedia(product, type) {
  if (type === 'video' && product?.video) return product.video;
  return type === 'image' ? product?.image || '' : '';
}
function buildProductShareText(selectedProducts) {
  const config = currentData().config || {};
  const wholesaleBoxes = config.allowWholesaleBoxes !== false;
  const catalogUrl = new URL('../catalogo/', location.href);
  catalogUrl.searchParams.set('tienda', config.slug || 'nico-the-world');
  const lines = selectedProducts.map(product => {
    const promotions = activePromotionFor(product);
    const campaign = promotions.map(promotion => {
      const tiers = (promotion.priceTiers || []).map(tier =>
        `  ${Number(tier.quantity) || 1} x ${money(tier.price)}${tier.label ? ` · ${tier.label}` : ''}`
      ).join('\n');
      return `Promoción${promotion.promoTag ? ` · ${promotion.promoTag}` : ` · ${promotion.title}`}:${tiers ? `\n${tiers}` : ''}`;
    }).join('\n');
    const boxes = wholesaleBoxes ? [
      Number(product.stock) >= 10 && product.casePrice10 > 0 ? `Caja × 10: ${money(product.casePrice10)}` : '',
      Number(product.stock) >= 15 && product.casePrice15 > 0 ? `Caja × 15: ${money(product.casePrice15)}` : '',
      Number(product.stock) >= 100 && product.casePrice100 > 0 ? `Caja × 100: ${money(product.casePrice100)}` : ''
    ].filter(Boolean).join('\n') : '';
    const regularPrices = [
      config.allowRetailSales !== false ? `Detal regular: ${money(product.retail)}` : '',
      config.allowWholesaleBoxes !== false ? `Mayorista regular: ${money(product.wholesale)}` : '',
      config.allowWholesaleBoxes !== false && product.resale > 0 ? `Sugerido reventa: ${money(product.resale)}` : ''
    ].filter(Boolean).join(' · ');
    const description = String(product.description || '').trim();
    const capacity = `${product.name} ${description}`.match(/\b\d[\d.,]*\s*(?:k\s*)?(?:puffs?|ml|mah)\b/i)?.[0] || '';
    return [
      `${product.brand ? `${product.brand} · ` : ''}${product.name} · ${product.sku}`,
      capacity ? `Puffs / capacidad: ${capacity}` : '',
      description,
      regularPrices,
      campaign,
      boxes
    ].filter(Boolean).join('\n');
  });
  return `${lines.join('\n\n')}\n\n${catalogUrl.href}`;
}
function selectedShareProducts() {
  const form = $('#product-share-form');
  const scope = form.elements.scope.value;
  const activeProducts = (currentData().products || []).filter(product => product.status === 'Activo');
  if (scope === 'all') return activeProducts;
  if (scope === 'selected') {
    const ids = new Set([...form.elements.products.selectedOptions].map(option => option.value));
    return activeProducts.filter(product => ids.has(String(product.id)));
  }
  return activeProducts.filter(product => activePromotionFor(product).length);
}
function generateProductShare() {
  const products = selectedShareProducts();
  if (!products.length) throw new Error('No hay productos activos para el alcance seleccionado.');
  $('#product-share-form').elements.message.value = buildProductShareText(products);
  $('#product-share-status').textContent = `${products.length} producto(s) listos. Precios base y promocionales se muestran por separado.`;
  return products;
}
async function shareProductSelection() {
  const form = $('#product-share-form');
  const text = form.elements.message.value.trim();
  if (!text) throw new Error('Genera o escribe el texto que deseas compartir.');
  const products = selectedShareProducts();
  const mediaUrl = productShareMedia(products[0], form.elements.media.value);
  if (mediaUrl && navigator.share) {
    try {
      const response = await fetch(mediaUrl);
      if (!response.ok) throw new Error(`No se pudo leer el medio (${response.status}).`);
      const blob = await response.blob();
      const file = new File([blob], `${products[0].sku}.${blob.type.includes('video') ? 'mp4' : 'jpg'}`, { type: blob.type });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ title: products[0].name, text, files: [file] });
        return;
      }
    } catch (error) {
      if (error.name === 'AbortError') return;
      $('#product-share-status').textContent = `No se pudo adjuntar el archivo; compartiré el enlace del medio. ${error.message}`;
    }
    try {
      await navigator.share({ title: products[0]?.name || 'Catálogo', text, url: mediaUrl });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
      throw new Error(`El navegador no pudo compartir: ${error.message}`);
    }
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(`${text}${mediaUrl ? `\n${mediaUrl}` : ''}`)}`, '_blank', 'noopener,noreferrer');
}
function renderPromotionProductSelect(selected = '') {
  const select = $('#promotion-form').elements.productId;
  select.innerHTML = '<option value="">Promoción independiente</option>' + currentData().products.map(product =>
    `<option value="${esc(product.id || product.productId || '')}" ${String(product.id || product.productId || '') === selected ? 'selected' : ''}>${esc(product.name)} · ${esc(product.sku)}</option>`
  ).join('');
}
function renderPromotionTiers(tiers = [{ label: '', price: '' }]) {
  $('#promotion-tiers').innerHTML = tiers.map((tier, index) => `<div class="promotion-tier-row" data-tier-row><label>Unidades por oferta<input data-tier-quantity type="number" min="1" max="500" step="1" value="${esc(tier.quantity || 1)}"></label><label>Detalle (opcional)<input data-tier-label maxlength="60" value="${esc(tier.label || '')}" placeholder="unidad, combo, sabor…"></label><label>Precio total<input data-tier-price type="number" min="0" step="1" value="${esc(tier.price ?? '')}" placeholder="60000"></label><button class="small-action" type="button" data-remove-tier="${index}" aria-label="Quitar escala">×</button></div>`).join('');
}
function promotionMediaMarkup(promotion) {
  if (promotion.mediaType === 'video') {
    const embedUrl = getPromotionVideoEmbedUrl(promotion.mediaUrl);
    if (embedUrl) return `<iframe src="${esc(embedUrl)}" title="Video de ${esc(promotion.title)}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-presentation" allow="fullscreen"></iframe>`;
    const fileUrl = getPromotionVideoFileUrl(promotion.mediaUrl);
    if (fileUrl) return `<video src="${esc(fileUrl)}" controls playsinline preload="none"></video>`;
    const link = normalizePublicLink(promotion.mediaUrl);
    return link ? `<a class="promotion-video-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Abrir enlace de video ↗</a>` : '<span class="form-note">Enlace de video no válido.</span>';
  }
  const imageUrl = normalizePublicLink(promotion.mediaUrl);
  return imageUrl
    ? `<img src="${esc(imageUrl)}" alt="${esc(promotion.title)}" loading="lazy">`
    : '<span class="form-note">Enlace de imagen no válido.</span>';
}
function renderPromotions() {
  if (!$('#promotion-tiers').querySelector('[data-tier-row]')) renderPromotionTiers();
  renderPromotionProductSelect($('#promotion-form').elements.productId.value);
  const data = currentData();
  $('#promotion-list').innerHTML = (data.promotions || []).map(promotion => {
    const product = data.products.find(item => item.id === promotion.productId);
    const withName = { ...promotion, productName: product?.name || '' };
    const media = promotionMediaMarkup(promotion);
    const mediaUrl = normalizePublicLink(promotion.mediaUrl);
    return `<article class="promotion-admin-card"><div class="promotion-admin-media">${media}</div><div class="promotion-admin-copy"><span class="status-pill ${promotion.active ? '' : 'hidden-status'}">${promotion.active ? 'Activa' : 'Pausada'}</span><h3>${esc(promotion.title)}</h3>${promotion.promoTag ? `<p class="campaign-offer-badge">${esc(promotion.promoTag)}</p>` : ''}${product ? `<p>${esc(product.name)} · ${esc(product.sku)}</p>` : ''}<ul>${(promotion.priceTiers || []).map(tier => `<li>${Number(tier.quantity) || 1} x ${money(tier.price)}${tier.label ? ` · ${esc(tier.label)}` : ''}</li>`).join('')}</ul><small>${promotion.startsAt ? `Desde ${fmtDate(promotion.startsAt)}` : 'Sin fecha de inicio'} · ${promotion.endsAt ? `hasta ${fmtDate(promotion.endsAt)}` : 'sin vencimiento'}</small><div class="row-actions"><button class="small-action" data-edit-promotion="${esc(promotion.id)}">Editar</button><button class="small-action" data-promotion-copy="${esc(promotion.id)}">Copiar texto</button><button class="small-action" data-promotion-share="${esc(promotion.id)}">Compartir</button>${mediaUrl ? `<a class="small-action" href="${esc(mediaUrl)}" target="_blank" rel="noopener noreferrer">Abrir medio ↗</a>` : ''}<button class="small-action" data-delete-promotion="${esc(promotion.id)}">Borrar</button></div></div></article>`;
  }).join('') || '<div class="panel-card"><p class="form-note">Todavía no hay promociones seleccionadas.</p></div>';
}
function renderPurchaseHistory() {
  const form = $('#purchase-form');
  if (!form) return;
  const selectedSku = form.elements.sku.value;
  const selectedLocation = form.elements.locationId.value;
  const products = currentData().products || [];
  const locations = (currentData().locations || []).filter(location => location.active);
  form.elements.sku.innerHTML = '<option value="">Selecciona un producto</option>' + products.map(product =>
    `<option value="${esc(product.sku)}">${esc(product.name)} · ${esc(product.sku)}</option>`
  ).join('');
  if (products.some(product => product.sku === selectedSku)) form.elements.sku.value = selectedSku;
  form.elements.locationId.innerHTML = '<option value="">Selecciona una sede</option>' + locations.map(location =>
    `<option value="${esc(location.id)}">${esc(location.label)}</option>`
  ).join('');
  if (locations.some(location => location.id === selectedLocation)) form.elements.locationId.value = selectedLocation;
  else if (locations.length) form.elements.locationId.value = locations.find(location => location.isDefault)?.id || locations[0].id;
  const locationLabels = new Map(locations.map(location => [location.id, location.label]));
  $('#purchase-rows').innerHTML = (currentData().purchases || []).map(purchase =>
    `<tr class="flow-row-investment"><td>${fmtDate(purchase.createdAt)}</td><td>${esc(purchase.productName)} · ${esc(purchase.sku)}<small>${esc(locationLabels.get(purchase.locationId) || 'Sede')}</small>${purchase.supplier ? `<small>${esc(purchase.supplier)}</small>` : ''}</td><td><span class="flow-badge flow-investment">${esc(purchase.packLabel)} × ${purchase.packCount}</span></td><td>${purchase.receivedUnits}</td><td><span class="flow-amount flow-investment">${money(purchase.totalCost)}</span></td><td>${money(purchase.unitCost)}</td><td><span class="flow-badge flow-income">${purchase.inventoryImpact ? 'Entrada stock' : 'Sin impacto'}</span>${purchase.expenseId ? ' · gasto' : ''}</td></tr>`
  ).join('') || '<tr><td colspan="7">Aún no hay compras registradas.</td></tr>';
  updatePurchasePreview();
}
function updatePurchasePreview() {
  const form = $('#purchase-form');
  if (!form) return;
  const packs = Number(form.elements.packCount.value) || 0;
  const unitsPerPack = Number(form.elements.unitsPerPack.value) || 1;
  const totalCost = Number(form.elements.totalCost.value) || 0;
  const units = packs * unitsPerPack;
  $('#purchase-preview').textContent = units > 0
    ? `${packs} × ${unitsPerPack === 1 ? 'unidad' : `caja de ${unitsPerPack}`} = ${units} unidades · ${money(totalCost / units)} por unidad calculado.`
    : 'Ingresa una cantidad y costo válidos para calcular unidades y costo unitario.';
}
function renderProductShareOptions() {
  const select = $('#product-share-form')?.elements.products;
  if (!select) return;
  const selected = new Set([...select.selectedOptions].map(option => option.value));
  select.innerHTML = (currentData().products || []).filter(product => product.status === 'Activo').map(product =>
    `<option value="${esc(product.id)}" ${selected.has(String(product.id)) ? 'selected' : ''}>${esc(product.brand ? `${product.brand} · ` : '')}${esc(product.name)} · ${esc(product.sku)}</option>`
  ).join('');
}
function renderDeliveryView() {
  const courierPanel = new URL('../domicilios/', location.href);
  courierPanel.searchParams.set('tienda', currentData().config.slug || 'nico-the-world');
  $('#courier-panel-link').href = courierPanel.href;
  renderDeliveryZones();
  renderPickupPoints();
  renderCouriers();
  renderDeliveries();
}
function renderStoreProfile() {
  const form = $('#store-profile-form');
  const config = currentData().config || {};
  const canManage = ['owner', 'admin'].includes(currentData().role);
  const available = config.businessProfileAvailable !== false;
  document.querySelectorAll('[data-tab="profile"], #tab-profile').forEach(node => node.classList.toggle('hidden', !canManage));
  form.querySelectorAll('input,textarea,button').forEach(control => { control.disabled = !canManage || !available; });
  form.elements.storeName.value = config.storeName || '';
  form.elements.initials.value = config.initials || 'NTW';
  form.elements.whatsapp.value = config.whatsapp || '';
  form.elements.businessAddress.value = config.businessAddress || '';
  form.elements.businessDescription.value = config.businessDescription || '';
  form.elements.logo.value = config.logo || '';
  form.elements.logoFile.value = '';
  form.elements.instagramUrl.value = config.instagramUrl || '';
  form.elements.tiktokUrl.value = config.tiktokUrl || '';
  form.elements.facebookUrl.value = config.facebookUrl || '';
  form.elements.youtubeUrl.value = config.youtubeUrl || '';
  $('#store-profile-note').textContent = available
    ? canManage ? 'El perfil se guarda únicamente en la tienda activa.' : 'Solo propietarios y administradores pueden editar este perfil.'
    : 'Ejecuta la migración de perfil comercial antes de guardar.';
  $('#store-profile-note').classList.toggle('warning', !available || !canManage);
}
function renderPickupPoints() {
  const canManage = ['owner', 'admin'].includes(currentData().role);
  const form = $('#pickup-point-form');
  const available = currentData().config?.businessProfileAvailable !== false;
  form.querySelectorAll('input,button').forEach(control => { control.disabled = !canManage || !available; });
  document.querySelectorAll('[data-delivery-view="pickup-points"], #delivery-pickup-points-view')
    .forEach(node => node.classList.toggle('hidden', !canManage));
  $('#pickup-point-note').textContent = canManage
    ? available
      ? 'Las sedes pertenecen a la tienda activa y cada pedido conserva el punto que se le asignó.'
      : 'Ejecuta 20261228104446_store_pickup_profile_customer_tracking.sql antes de administrar sedes.'
    : 'Solo propietarios y administradores pueden modificar sedes.';
  $('#pickup-point-note').classList.toggle('warning', !available || !canManage);
  const pickupPoints = currentData().pickupPoints || [];
  $('#pickup-point-rows').innerHTML = available ? pickupPoints.map(point =>
    `<tr><td><b>${esc(point.label)}</b><br><small>${esc(point.neighborhood || 'Barrio no indicado')} · ${point.latitude == null ? 'Sin coordenadas' : `${point.latitude}, ${point.longitude}`}</small></td><td>${esc(point.address || '—')}</td><td>${esc(point.contactPhone || '—')}</td><td><span class="status-pill ${point.active ? '' : 'hidden-status'}">${point.active ? 'Activa' : 'Pausada'}</span></td><td>${point.isDefault ? 'Sí' : 'No'}</td><td><div class="row-actions"><button class="small-action" data-edit-pickup-point="${esc(point.id)}">Editar</button><button class="small-action" data-toggle-pickup-point="${esc(point.id)}">${point.active ? 'Pausar' : 'Activar'}</button><button class="small-action danger-action" data-delete-pickup-point="${esc(point.id)}">Eliminar</button></div></td></tr>`
  ).join('') || '<tr><td colspan="6">No hay puntos registrados; la tienda usará la dirección de recogida heredada mientras se crea una sede.</td></tr>'
    : '<tr><td colspan="6">La gestión de sedes estará disponible después de aplicar la migración.</td></tr>';
}
function loadPickupMap() {
  if (window.L) return Promise.resolve(window.L);
  if (pickupMapPromise) return pickupMapPromise;
  pickupMapPromise = new Promise((resolve, reject) => {
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    stylesheet.crossOrigin = 'anonymous';
    document.head.append(stylesheet);
    const script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.crossOrigin = 'anonymous';
    script.onload = () => window.L ? resolve(window.L) : reject(new Error('Leaflet no quedó disponible.'));
    script.onerror = () => reject(new Error('No se pudo cargar Leaflet. Revisa la conexión.'));
    document.head.append(script);
  }).catch(error => {
    pickupMapPromise = null;
    throw error;
  });
  return pickupMapPromise;
}
function setPickupMapPin(latitude, longitude, pan = true) {
  if (latitude == null || latitude === '' || longitude == null || longitude === '') {
    if (pickupMap && pickupMapMarker) pickupMap.removeLayer(pickupMapMarker);
    pickupMapMarker = null;
    return;
  }
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !window.L || !pickupMap) return;
  const coordinates = [lat, lng];
  if (!pickupMapMarker) {
    pickupMapMarker = window.L.marker(coordinates, { draggable: true }).addTo(pickupMap);
    pickupMapMarker.on('dragend', () => {
      const position = pickupMapMarker.getLatLng();
      $('#pickup-point-form').elements.latitude.value = position.lat.toFixed(7);
      $('#pickup-point-form').elements.longitude.value = position.lng.toFixed(7);
    });
  } else pickupMapMarker.setLatLng(coordinates);
  if (pan) pickupMap.setView(coordinates, Math.max(pickupMap.getZoom(), 14));
}
function renderDeliveryCoverageLayer(L) {
  if (!pickupMap) return;
  if (pickupMap.coverageLayer) pickupMap.removeLayer(pickupMap.coverageLayer);
  const zones = currentData().deliveryZones || [];
  const form = $('#pickup-point-form');
  const fallbackLat = Number(form?.elements.latitude?.value);
  const fallbackLng = Number(form?.elements.longitude?.value);
  const layers = [];
  zones.filter(zone => zone.active).forEach(zone => {
    const color = /^#[0-9a-f]{6}$/i.test(zone.color || '') ? zone.color : (zone.excluded ? '#ef4444' : '#22c55e');
    if (zone.polygonGeoJson) {
      try {
        const polygon = L.geoJSON(zone.polygonGeoJson, {
          style: { color, weight: 2, fillColor: color, fillOpacity: zone.excluded ? 0.28 : 0.14 }
        }).bindTooltip(`${zone.name} · ${money(zone.referencePrice)}${zone.excluded ? ' · Sin cobertura' : ''}`);
        layers.push(polygon);
      } catch {}
      return;
    }
    const lat = zone.centerLat == null ? (Number.isFinite(fallbackLat) ? fallbackLat : null) : zone.centerLat;
    const lng = zone.centerLng == null ? (Number.isFinite(fallbackLng) ? fallbackLng : null) : zone.centerLng;
    if (lat == null || lng == null || Number(zone.radiusKm) <= 0) return;
    const circle = L.circle([lat, lng], {
      radius: Number(zone.radiusKm) * 1000,
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: zone.excluded ? 0.28 : 0.12
    }).bindTooltip(`${zone.name} · ${money(zone.referencePrice)}${zone.excluded ? ' · Sin cobertura' : ''}`);
    layers.push(circle);
  });
  if (layers.length) pickupMap.coverageLayer = L.featureGroup(layers).addTo(pickupMap);
}
async function setupPickupMap() {
  const status = $('#pickup-map-status');
  try {
    const L = await loadPickupMap();
    const container = $('#pickup-point-map');
    if (!pickupMap) {
      pickupMap = L.map(container, { scrollWheelZoom: true, zoomControl: true }).setView([3.4516, -76.5320], 12);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap'
      }).addTo(pickupMap);
      pickupMap.on('click', event => {
        $('#pickup-point-form').elements.latitude.value = event.latlng.lat.toFixed(7);
        $('#pickup-point-form').elements.longitude.value = event.latlng.lng.toFixed(7);
        setPickupMapPin(event.latlng.lat, event.latlng.lng, false);
      });
    }
    const form = $('#pickup-point-form');
    if (form.elements.latitude.value && form.elements.longitude.value) {
      setPickupMapPin(form.elements.latitude.value, form.elements.longitude.value);
    }
    renderDeliveryCoverageLayer(L);
    window.setTimeout(() => pickupMap?.invalidateSize(), 50);
    status.textContent = 'Toca el mapa para ubicar la sede o arrastra el pin para ajustar.';
  } catch (error) {
    status.textContent = error.message;
    status.classList.add('warning');
  }
}
async function searchPickupAddress() {
  const input = $('#pickup-map-search');
  const status = $('#pickup-map-status');
  const query = input.value.trim();
  if (!query) {
    status.textContent = 'Escribe una dirección para buscar.';
    return;
  }
  status.textContent = 'Buscando dirección…';
  try {
    await setupPickupMap();
    const params = new URLSearchParams({ format: 'json', limit: '1', q: query, countrycodes: 'co' });
    const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) throw new Error('No se pudo consultar el mapa.');
    const results = await response.json();
    const result = Array.isArray(results) ? results[0] : null;
    if (!result) throw new Error('No encontramos esa dirección. Intenta con barrio, ciudad o referencias cercanas.');
    const latitude = Number(result.lat);
    const longitude = Number(result.lon);
    $('#pickup-point-form').elements.latitude.value = latitude.toFixed(7);
    $('#pickup-point-form').elements.longitude.value = longitude.toFixed(7);
    setPickupMapPin(latitude, longitude);
    status.textContent = `Ubicación encontrada: ${result.display_name}`;
  } catch (error) {
    status.textContent = error.message;
  }
}
function setDeliveryView(view) {
  document.querySelectorAll('[data-delivery-view]').forEach(button => {
    const selected = button.dataset.deliveryView === view;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-selected', String(selected));
  });
  document.querySelectorAll('.delivery-view').forEach(section => section.classList.toggle('active', section.id === `delivery-${view}-view`));
  if (view === 'pickup-points') setupPickupMap();
}
function resetPromotionForm() {
  const form = $('#promotion-form');
  form.reset();
  form.elements.id.value = '';
  form.elements.active.checked = true;
  form.elements.sortOrder.value = '0';
  $('#promotion-note').textContent = '';
  renderPromotionProductSelect();
  renderPromotionTiers();
  syncPromotionMediaGuidance();
}
function openPromotion(promotion) {
  if (!promotion) return resetPromotionForm();
  const form = $('#promotion-form');
  form.reset();
  form.elements.id.value = promotion.id;
  form.elements.title.value = promotion.title || '';
  form.elements.promoTag.value = promotion.promoTag || '';
  form.elements.promoVariant.value = promotion.promoVariant || '';
  form.elements.mediaType.value = promotion.mediaType || 'image';
  form.elements.mediaUrl.value = promotion.mediaUrl || '';
  form.elements.whatsappCopy.value = promotion.whatsappCopy || '';
  form.elements.active.checked = promotion.active;
  form.elements.sortOrder.value = String(promotion.sortOrder || 0);
  form.elements.startsAt.value = localDateTime(promotion.startsAt);
  form.elements.endsAt.value = localDateTime(promotion.endsAt);
  form.elements.mediaFile.value = '';
  renderPromotionProductSelect(promotion.productId);
  renderPromotionTiers(promotion.priceTiers);
  syncPromotionMediaGuidance();
  $('#promotion-note').textContent = 'Editando promoción existente.';
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function renderDeliveryZones() {
  $('#zone-rows').innerHTML = (currentData().deliveryZones || []).map(zone =>
    `<tr><td><b>${esc(zone.name)}</b><small>${zone.coverageType === 'excluded' ? 'Sin cobertura' : zone.coverageType === 'corridor' ? 'Corredor / congestión' : 'Franja por distancia'}</small></td><td><span class="coverage-color-dot" style="--coverage-color:${esc(zone.color || '#22c55e')}"></span><b>${money(zone.referencePrice)}</b></td><td>${Number(zone.distanceRatePerKm) > 0 ? `${money(zone.distanceRatePerKm)} / km · ${Number(zone.includedDistanceKm) || 0} km incluidos` : 'Sin recargo por distancia'}<small>Radio ${Number(zone.radiusKm) || 0} km · ajuste ${money(zone.courierAdjustment || 0)}</small></td><td>${esc(zone.description || 'Sujeto a confirmación')}</td><td><span class="status-pill ${zone.active ? '' : 'hidden-status'}">${zone.active ? 'Activa' : 'Pausada'}</span>${zone.excluded ? '<small>Zona roja · excluida</small>' : ''}</td><td><div class="row-actions"><button class="small-action" data-edit-zone="${esc(zone.id)}">Editar</button><button class="small-action" data-toggle-zone="${esc(zone.id)}">${zone.active ? 'Pausar' : 'Activar'}</button></div></td></tr>`
  ).join('') || '<tr><td colspan="6">No hay zonas configuradas.</td></tr>';
}
function renderCouriers() {
  $('#courier-rows').innerHTML = (currentData().couriers || []).map(courier =>
    `<tr><td><b>${esc(courier.name)}</b></td><td>${esc(courier.phone || '—')}</td><td>${esc(courier.vehicle || '—')}</td><td><small>${esc(courier.userId || 'Sin vincular')}</small></td><td><span class="status-pill ${courier.active ? '' : 'hidden-status'}">${courier.active ? 'Activo' : 'Pausado'}</span><small>${({ disponible: 'Disponible', en_ruta: 'En ruta', no_disponible: 'No disponible' })[courier.availabilityStatus] || 'Disponible'}</small></td><td><div class="row-actions"><button class="small-action" data-edit-courier="${esc(courier.id)}">Editar</button><button class="small-action" data-toggle-courier="${esc(courier.id)}">${courier.active ? 'Pausar' : 'Activar'}</button><button class="small-action" data-delete-courier="${esc(courier.id)}">Eliminar</button></div></td></tr>`
  ).join('') || '<tr><td colspan="6">No hay domiciliarios registrados.</td></tr>';
}
function deliveryTrackingUrl(code) {
  const base = new URL('../seguimiento/', location.href);
  base.searchParams.set('codigo', code);
  base.searchParams.set('tienda', currentData().config.slug || 'nico-the-world');
  return base.href;
}
function renderDeliveries() {
  const data = currentData();
  const statuses = ['pendiente', 'asignado', 'en_camino', 'entregado', 'cancelado'];
  const canManagePayments = ['owner', 'admin'].includes(data.role);
  $('#delivery-rows').innerHTML = (data.deliveries || []).map(delivery => {
    const zone = data.deliveryZones.find(item => item.id === delivery.zoneId);
    const courier = data.couriers.find(item => item.id === delivery.courierId);
    const settlementStatus = delivery.settlementStatus || 'unsettled';
    const settlementLabel = settlementStatus === 'settled' ? 'Pagado' : settlementStatus === 'pending_review' ? 'En revisión' : 'Pendiente';
    const settlementAction = delivery.status === 'entregado' && delivery.courierId
      ? `<button class="small-action" data-settle-delivery="${esc(delivery.id)}" data-next-settlement="${settlementStatus === 'settled' ? 'unsettled' : 'settled'}">${settlementStatus === 'settled' ? 'Reabrir' : 'Marcar pagado'}</button>`
      : '';
    const paymentStatus = delivery.paymentStatus || (delivery.paymentMethod === 'contra_entrega' ? 'cash_on_delivery' : 'pending');
    const paymentLabel = paymentStatus === 'paid' ? 'Pagado' : paymentStatus === 'cash_on_delivery' ? 'Contraentrega' : 'En espera';
    const pickupPoint = (data.pickupPoints || []).find(point => point.id === delivery.pickupPointId);
    return `<tr data-delivery-row="${esc(delivery.id)}"><td><a href="${esc(deliveryTrackingUrl(delivery.trackingCode))}" target="_blank" rel="noopener"><b>${esc(delivery.trackingCode)}</b></a><br><small>${fmtDate(delivery.createdAt)}</small></td><td><b>${esc(delivery.customerName)}</b><br><small>${esc(delivery.customerPhone)} · ${esc(delivery.address || 'Recoger en tienda')}${delivery.customerReference ? ` · ${esc(delivery.customerReference)}` : ''}</small></td><td>${delivery.fulfillmentType === 'pickup' ? 'Recoger' : 'Domicilio'}<br><small>${esc(zone?.name || '—')} · ${money(delivery.estimatedFee)}</small><br><small>Sede: ${esc(pickupPoint?.label || 'Predeterminada / heredada')}</small></td><td>${esc(delivery.paymentMethod === 'contra_entrega' ? 'Contra entrega' : 'Transferencia')}<br><small>Pedido ${money(delivery.orderTotal)}</small><select data-delivery-payment-status aria-label="Estado de pago" ${canManagePayments ? '' : 'disabled'}><option value="pending" ${paymentStatus === 'pending' ? 'selected' : ''}>En espera</option><option value="paid" ${paymentStatus === 'paid' ? 'selected' : ''}>Pagado</option><option value="cash_on_delivery" ${paymentStatus === 'cash_on_delivery' ? 'selected' : ''}>Contraentrega</option></select><small>${paymentLabel}</small></td><td><select data-delivery-courier aria-label="Domiciliario"><option value="">Sin asignar</option>${data.couriers.filter(item => item.active).map(item => `<option value="${esc(item.id)}" ${item.id === delivery.courierId ? 'selected' : ''} ${item.availabilityStatus === 'no_disponible' && item.id !== delivery.courierId ? 'disabled' : ''}>${esc(item.name)}${item.availabilityStatus === 'no_disponible' ? ' · No disponible' : ''}</option>`).join('')}</select>${courier ? `<small>${esc(courier.phone)}</small>` : ''}</td><td><select data-delivery-status aria-label="Estado">${statuses.map(status => `<option value="${status}" ${status === delivery.status ? 'selected' : ''}>${status.replace('_', ' ')}</option>`).join('')}</select></td><td><input data-delivery-fee type="number" min="0" step="500" value="${esc(delivery.finalFee ?? '')}" placeholder="${Number(delivery.estimatedFee)}"></td><td><span class="status-pill ${settlementStatus === 'settled' ? '' : 'hidden-status'}">${settlementLabel}</span>${settlementAction}</td><td><button class="small-action" data-save-delivery="${esc(delivery.id)}">Guardar</button></td></tr>`;
  }).join('') || '<tr><td colspan="10">Todavía no hay pedidos de domicilio.</td></tr>';
}
async function inspectHeroMediaResolution(file) {
  const form = $('#settings-form');
  const input = form.elements.heroImageFile;
  const submitButton = form.querySelector('button[type=submit],button:not([type])');
  const status = $('#hero-image-settings-status');
  const isCurrentFile = () => input.files[0] === file && !submitButton?.disabled;
  status.textContent = `Revisando resolución local de ${file.name}…`;
  status.classList.remove('warning');
  let source = '';
  let width;
  let height;
  try {
    source = URL.createObjectURL(file);
    if (file.type.startsWith('video/')) {
      const video = document.createElement('video');
      video.preload = 'metadata';
      ({ width, height } = await new Promise((resolve, reject) => {
        video.onloadedmetadata = () => resolve({ width: video.videoWidth, height: video.videoHeight });
        video.onerror = () => reject(new Error('El navegador no pudo leer los metadatos de resolución del video.'));
        video.src = source;
      }));
    } else {
      const image = new Image();
      ({ width, height } = await new Promise((resolve, reject) => {
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => reject(new Error('El navegador no pudo leer la resolución de la imagen.'));
        image.src = source;
      }));
    }
    if (!isCurrentFile()) return;
    const lowResolution = width < 1280;
    status.textContent = `${file.name} · ${width} × ${height}px · ${(file.size / (1024 * 1024)).toFixed(1)} MiB. ${
      lowResolution
        ? 'Resolución menor de 1280px: puede verse pixelado en un banner ancho; se puede guardar de todas formas.'
        : 'Resolución adecuada para un banner ancho.'
    } Se enviará el original, sin recorte ni compresión del cliente.`;
    status.classList.toggle('warning', lowResolution);
  } catch (error) {
    if (!isCurrentFile()) return;
    status.textContent = `${file.name}. No se pudo leer la resolución local (${error.message}); el guardado sigue habilitado.`;
    status.classList.add('warning');
  } finally {
    if (source) URL.revokeObjectURL(source);
  }
}
function syncSettingsPreview() {
  const form = $('#settings-form');
  const preview = $('#store-preview-frame');
  if (!form || !preview) return;
  const file = form.elements.logoFile.files[0] || null;
  if (file !== settingsPreviewFile) {
    if (settingsPreviewLogoUrl) URL.revokeObjectURL(settingsPreviewLogoUrl);
    settingsPreviewFile = file;
    settingsPreviewLogoUrl = file ? URL.createObjectURL(file) : '';
  }
  const logoUrl = settingsPreviewLogoUrl || normalizePublicImageUrl(form.elements.logo.value);
  const heroFile = form.elements.heroImageFile.files[0] || null;
  if (heroFile !== settingsPreviewHeroFile) {
    if (settingsPreviewHeroUrl) URL.revokeObjectURL(settingsPreviewHeroUrl);
    settingsPreviewHeroFile = heroFile;
    settingsPreviewHeroUrl = heroFile ? URL.createObjectURL(heroFile) : '';
  }
  const inputHeroImageUrl = settingsPreviewHeroUrl || String(form.elements.heroImageUrl.value || '').trim();
  const heroMediaType = heroFile?.type.startsWith('video/') ? 'video' : form.elements.heroMediaType.value;
  const heroPreview = $('#store-preview-hero-image');
  const heroVideoPreview = $('#store-preview-hero-video');
  const heroFramePreview = $('#store-preview-hero-frame');
  const heroPreviewStatus = $('#hero-image-preview-status');
  heroPreview.hidden = true;
  heroVideoPreview.hidden = true;
  heroFramePreview.hidden = true;
  heroPreview.removeAttribute('src');
  heroVideoPreview.pause();
  heroVideoPreview.removeAttribute('src');
  heroFramePreview.removeAttribute('src');
  if (inputHeroImageUrl && heroMediaType === 'video') {
    const embedUrl = getPromotionVideoEmbedUrl(inputHeroImageUrl);
    const fileUrl = settingsPreviewHeroUrl || getPromotionVideoFileUrl(inputHeroImageUrl);
    if (embedUrl && !settingsPreviewHeroUrl) {
      heroFramePreview.hidden = false;
      heroFramePreview.src = embedUrl;
      heroPreviewStatus.textContent = 'Vista previa del video de portada.';
      heroPreviewStatus.classList.remove('warning');
    } else if (fileUrl) {
      heroVideoPreview.hidden = false;
      heroVideoPreview.src = fileUrl;
      heroPreviewStatus.textContent = 'Video listo para la portada. La persistencia se confirma al guardar.';
      heroPreviewStatus.classList.remove('warning');
    } else {
      heroPreviewStatus.textContent = 'Enlace de video inválido. Usa YouTube, Vimeo o una URL HTTPS directa MP4/WebM.';
      heroPreviewStatus.classList.add('warning');
    }
  } else if (inputHeroImageUrl) {
    let safeHeroImageUrl = '';
    try {
      const heroImageUrl = new URL(normalizePublicImageUrl(inputHeroImageUrl), location.href);
      if (heroImageUrl.protocol === 'https:' || heroImageUrl.protocol === 'blob:' || heroImageUrl.origin === location.origin) {
        safeHeroImageUrl = heroImageUrl.href;
      }
    } catch { /* An invalid optional URL leaves the default device illustration in place. */ }
    if (!safeHeroImageUrl) {
      heroPreviewStatus.textContent = 'La imagen debe ser una URL HTTPS pública válida.';
      heroPreviewStatus.classList.add('warning');
    } else {
      heroPreview.hidden = false;
      heroPreview.src = safeHeroImageUrl;
      heroPreview.onload = () => {
        heroPreviewStatus.textContent = 'Vista previa de imagen lista. La persistencia se confirma al guardar.';
        heroPreviewStatus.classList.remove('warning');
      };
      heroPreview.onerror = () => {
        heroPreview.hidden = true;
        heroPreviewStatus.textContent = 'No se pudo cargar la imagen. Revisa el enlace o selecciona otro archivo.';
        heroPreviewStatus.classList.add('warning');
      };
    }
  } else {
    heroPreviewStatus.textContent = 'Se mostrará el dispositivo ilustrado predeterminado.';
    heroPreviewStatus.classList.remove('warning');
  }
  const bannerFile = form.elements.bannerImageFile.files[0] || null;
  if (bannerFile !== settingsPreviewBannerFile) {
    if (settingsPreviewBannerUrl) URL.revokeObjectURL(settingsPreviewBannerUrl);
    settingsPreviewBannerFile = bannerFile;
    settingsPreviewBannerUrl = bannerFile ? URL.createObjectURL(bannerFile) : '';
  }
  const sideFile = form.elements.sideImageFile.files[0] || null;
  if (sideFile !== settingsPreviewSideFile) {
    if (settingsPreviewSideUrl) URL.revokeObjectURL(settingsPreviewSideUrl);
    settingsPreviewSideFile = sideFile;
    settingsPreviewSideUrl = sideFile ? URL.createObjectURL(sideFile) : '';
  }
  const seasonalPresentation = normalizeSeasonalPresentation({
    bannerUrl: settingsPreviewBannerUrl || normalizePublicImageUrl(form.elements.bannerImageUrl.value),
    bannerMediaType: bannerFile?.type.startsWith('video/') ? 'video' : (/\.(mp4|webm)(?:[?#].*)?$/i.test(form.elements.bannerImageUrl.value) ? 'video' : 'image'),
    sideUrl: settingsPreviewSideUrl || normalizePublicImageUrl(form.elements.sideImageUrl.value),
    sideMirror: form.elements.sideMirror.checked,
    bannerFixed: form.elements.bannerFixed.checked,
    textMode: form.elements.seasonalTextMode.value,
    text: form.elements.seasonalText.value,
    textColor: form.elements.seasonalTextColor.value,
    textStyle: form.elements.seasonalTextStyle.value,
    textBold: form.elements.seasonalTextBold.checked,
    textUnderline: form.elements.seasonalTextUnderline.checked,
    overlayOpacity: Number(form.elements.seasonalOverlayOpacity.value)
  });
  applySeasonalPresentation(seasonalPresentation);
  const textureFile = form.elements.textureFile.files[0] || null;
  if (textureFile !== settingsPreviewTextureFile) {
    if (settingsPreviewTextureUrl) URL.revokeObjectURL(settingsPreviewTextureUrl);
    settingsPreviewTextureFile = textureFile;
    settingsPreviewTextureUrl = textureFile ? URL.createObjectURL(textureFile) : '';
  }
  const inputTextureUrl = settingsPreviewTextureUrl || normalizePublicImageUrl(form.elements.textureUrl.value);
  let safeTextureUrl = '';
  if (inputTextureUrl) {
    try {
      const textureUrl = new URL(inputTextureUrl, location.href);
      if (textureUrl.protocol === 'https:' || textureUrl.origin === location.origin) safeTextureUrl = textureUrl.href;
    } catch { /* An empty or malformed optional URL disables the preview texture. */ }
  }
  const theme = form.elements.theme.value || 'minimal';
  const seasonalMode = normalizeSeasonalMode(form.elements.seasonalMode.value);
  const seasonalPromotions = form.elements.showPromotions.checked ? currentData().promotions || [] : [];
  const seasonal = getSeasonalExperience(seasonalMode, seasonalPromotions);
  const primary = form.elements.primaryColor.value || '#334155';
  const accent = form.elements.accentColor.value || '#C8F169';
  const surfaces = theme === 'claro' ? ['#F5F7FA', '#FFFFFF', '#EEF2F7'] : ['#0F172A', '#1E293B', '#29364B'];
  const accentText = getContrastSafeColor(accent, surfaces);
  const primaryText = getContrastSafeColor(primary, surfaces);
  const accentRatio = Math.min(...surfaces.map(surface => contrastRatio(accentText, surface)));
  const primaryRatio = Math.min(...surfaces.map(surface => contrastRatio(primaryText, surface)));
  const brandPairRatio = contrastRatio(primary, accent);
  preview.dataset.theme = theme;
  preview.dataset.season = seasonal.id;
  preview.dataset.motif = seasonal.motif;
  preview.dataset.headingFont = form.elements.headingFont.value || 'sans';
  preview.dataset.textureEnabled = String(Boolean(safeTextureUrl));
  preview.style.setProperty('--preview-texture-image', safeTextureUrl ? `url(${JSON.stringify(safeTextureUrl)})` : 'none');
  preview.style.setProperty('--brand-primary', primary);
  preview.style.setProperty('--brand-accent', accent);
  preview.style.setProperty('--brand-accent-ink', accentText);
  preview.style.setProperty('--brand-primary-ink', primaryText);
  preview.style.setProperty('--brand-accent-text', accentText);
  preview.style.setProperty('--brand-primary-text', primaryText);
  document.documentElement.dataset.theme = theme;
  if (seasonal.id) document.documentElement.dataset.season = seasonal.id;
  else delete document.documentElement.dataset.season;
  if (seasonal.motif) document.body.dataset.motif = seasonal.motif;
  else delete document.body.dataset.motif;
  const ribbonText = $('#seasonal-ribbon-text');
  if (seasonalPresentation.textMode === 'automatic') {
    document.querySelectorAll('#seasonal-ribbon-text, #seasonal-preview .seasonal-ribbon-text').forEach(node => {
      node.textContent = seasonal.title || ribbonText.dataset.defaultText;
    });
  }
  if (seasonal.id) $('#seasonal-ribbon').dataset.season = seasonal.id;
  else delete $('#seasonal-ribbon').dataset.season;
  if (seasonal.id) $('#seasonal-preview').dataset.season = seasonal.id;
  else delete $('#seasonal-preview').dataset.season;
  const adminRibbon = $('#admin-seasonal-ribbon');
  adminRibbon.textContent = seasonal.title || '';
  adminRibbon.hidden = !seasonal.title;
  adminRibbon.classList.toggle('is-year-end', seasonal.isYearEndClose);
  applyBrandContrast(primary, accent, theme);
  $('#store-preview-name').textContent = form.elements.storeName.value || 'Mi tienda';
  $('#store-preview-title').textContent = form.elements.bannerTitle.value || 'Tu tienda, a tu estilo.';
  $('#store-preview-subtitle').textContent = form.elements.bannerSubtitle.value || 'Productos seleccionados, precios claros y disponibilidad actualizada.';
  const seasonalBadge = $('#store-preview-seasonal-badge');
  seasonalBadge.textContent = seasonal.label;
  seasonalBadge.hidden = !seasonal.label;
  const seasonalStatus = $('#seasonal-mode-status');
  seasonalStatus.textContent = seasonalMode === 'paused'
    ? 'Temporada pausada para esta tienda. La paleta base y las promociones se conservan.'
    : seasonal.isBlackFriday
      ? `${seasonal.label}. Se mantendrá solo mientras haya promociones vigentes.`
      : seasonal.label
        ? `${seasonal.label} activa según el calendario de America/Bogota.`
        : 'Modo automático activo en America/Bogota. Viernes Negro solo aparece en viernes/sábado y con promociones vigentes.';
  const previewFeatures = $('#store-preview-features');
  previewFeatures.innerHTML = [1, 2, 3, 4].map(index => {
    const fallback = DEFAULT_PUBLIC_HOME_CONTENT.features[index - 1];
    const title = form.elements[`homeFeatureTitle${index}`].value || fallback.title;
    const description = form.elements[`homeFeatureDescription${index}`].value || fallback.description;
    return `<article><b>${esc(title)}</b><span>${esc(description)}</span></article>`;
  }).join('');
  $('#store-preview-home-cta').textContent = form.elements.homeCtaLabel.value || DEFAULT_PUBLIC_HOME_CONTENT.ctaLabel;
  const logo = $('#store-preview-logo');
  logo.replaceChildren();
  const logoStatus = $('#logo-preview-status');
  if (logoUrl) {
    const image = document.createElement('img');
    image.src = logoUrl;
    image.alt = `Logo de ${form.elements.storeName.value || 'la tienda'}`;
    image.addEventListener('load', () => { logoStatus.textContent = 'Logo público cargado correctamente.'; }, { once: true });
    image.addEventListener('error', () => {
      logo.replaceChildren(document.createTextNode(form.elements.initials.value || 'NTW'));
      logoStatus.textContent = 'No se pudo cargar como imagen. Usa un enlace público directo o un enlace compartido de Drive.';
      logoStatus.classList.add('warning');
    }, { once: true });
    logo.append(image);
    logoStatus.textContent = 'Comprobando el logo público…';
    logoStatus.classList.remove('warning');
  } else {
    logo.textContent = form.elements.initials.value || 'NTW';
    logoStatus.textContent = 'Se mostrarán las siglas mientras no haya logo.';
    logoStatus.classList.remove('warning');
  }
  $('#store-preview-products').dataset.layout = form.elements.storeLayout.value || 'cards';
  const upcomingCount = form.elements.upcomingSkus.selectedOptions.length;
  const featuredCount = form.elements.featuredSkus.selectedOptions.length;
  $('#store-preview-merchandising').textContent = [
    form.elements.showUpcoming.checked && upcomingCount ? `Próximos ingresos · ${upcomingCount}` : '',
    form.elements.showFeatured.checked && featuredCount ? `Destacados · ${featuredCount}` : '',
    form.elements.showPromotions.checked ? 'Promociones activas' : ''
  ].filter(Boolean).join(' · ') || 'Sin bloques dinámicos visibles.';
  const contrastStatus = $('#palette-contrast-status');
  const ratios = [
    `texto/acento ${accentRatio.toFixed(1)}:1`,
    `texto/marca ${primaryRatio.toFixed(1)}:1`,
    `marca/acento ${brandPairRatio.toFixed(1)}:1`
  ];
  const contrastPasses = accentRatio >= 4.5 && primaryRatio >= 4.5 && brandPairRatio >= 3;
  contrastStatus.classList.toggle('warning', !contrastPasses);
  contrastStatus.classList.toggle('success', contrastPasses);
  contrastStatus.textContent = `${contrastPasses ? 'Contraste AA aprobado' : 'Contraste bajo: ajusta los colores'} · ${ratios.join(' · ')} (mínimo 4.5:1).`;
}
function formClearLogoFile(form) {
  form.elements.logoFile.value = '';
  if (settingsPreviewLogoUrl) URL.revokeObjectURL(settingsPreviewLogoUrl);
  settingsPreviewFile = null;
  settingsPreviewLogoUrl = '';
  suggestedLogoPalette = null;
  $('#apply-logo-palette').disabled = true;
  $('#logo-palette-status').textContent = 'Sube un logo PNG para sugerir una paleta derivada.';
}
function syncPromotionMediaGuidance() {
  const form = $('#promotion-form');
  const input = form.elements.mediaFile;
  const isVideo = form.elements.mediaType.value === 'video';
  input.accept = isVideo ? 'video/mp4,video/webm' : 'image/jpeg,image/png,image/webp,image/gif';
  input.disabled = false;
  form.elements.mediaUrl.placeholder = isVideo
    ? 'https://youtu.be/…, https://vimeo.com/… o URL MP4/WebM'
    : 'https://…';
  const file = input.files[0];
  const status = $('#promotion-media-status');
  const expectedTypes = isVideo ? ['video/mp4', 'video/webm'] : ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  const invalidFile = Boolean(file && !expectedTypes.includes(file.type));
  status.classList.toggle('warning', invalidFile);
  status.textContent = file
    ? invalidFile
      ? `Tipo de archivo no compatible con ${isVideo ? 'Video' : 'Imagen'}. Cambia el tipo o elige otro archivo.`
      : `${file.name} · ${(file.size / (1024 * 1024)).toFixed(1)} MiB. Listo para enviar a Storage; el servidor confirmará el límite y la persistencia.`
    : isVideo
      ? 'Sube MP4/WebM o pega un enlace HTTPS público de YouTube, Vimeo o MP4/WebM. Bucket store-media admite hasta 50 MiB.'
      : 'Sube JPG/PNG/WebP/GIF o pega una URL HTTPS pública. Sin límite fijo en el formulario.';
}
function stopBarcodeScanner() {
  if (scannerTimer) clearTimeout(scannerTimer);
  scannerTimer = 0;
  scannerStream?.getTracks().forEach(track => track.stop());
  scannerStream = null;
  scannerDetector = null;
  scannerBusy = false;
  const video = $('#barcode-video');
  if (video) video.srcObject = null;
}
function scannedSku(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 160) return '';
  try {
    const url = new URL(raw);
    const queryCode = ['sku', 'code', 'codigo', 'id'].map(key => url.searchParams.get(key)).find(Boolean);
    if (queryCode) return queryCode.trim();
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length) return decodeURIComponent(segments.at(-1)).trim();
  } catch {
    return raw;
  }
  return raw;
}
function useScannedSku(value) {
  const code = scannedSku(value);
  const target = document.getElementById(scannerTargetId);
  if (!target || !code) {
    $('#barcode-scanner-status').textContent = 'No se detectó un SKU válido. Intenta de nuevo o escríbelo.';
    return;
  }
  target.value = code;
  target.dispatchEvent(new Event('input', { bubbles: true }));
  target.dispatchEvent(new Event('change', { bubbles: true }));
  if (scannerTargetId === 'pos-sku-entry') {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }
  stopBarcodeScanner();
  $('#barcode-scanner-dialog').close();
  toast(`Código leído: ${code}`);
}
async function scanBarcodeFrame() {
  const dialog = $('#barcode-scanner-dialog');
  const video = $('#barcode-video');
  if (!scannerStream || !scannerDetector || !dialog.open) return;
  if (scannerBusy) {
    scannerTimer = setTimeout(scanBarcodeFrame, 180);
    return;
  }
  scannerBusy = true;
  try {
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      const detected = await scannerDetector.detect(video);
      if (detected.length) {
        useScannedSku(detected[0].rawValue);
        return;
      }
    }
  } catch {
    $('#barcode-scanner-status').textContent = 'No se pudo leer el cuadro de cámara. Puedes escribir el SKU manualmente.';
    stopBarcodeScanner();
    return;
  } finally {
    scannerBusy = false;
  }
  if (scannerStream && dialog.open) scannerTimer = setTimeout(scanBarcodeFrame, 180);
}
async function openBarcodeScanner(targetId) {
  scannerTargetId = targetId;
  const dialog = $('#barcode-scanner-dialog');
  const status = $('#barcode-scanner-status');
  $('#barcode-manual-value').value = '';
  status.textContent = 'Solicitando acceso a la cámara…';
  if (!dialog.open) dialog.showModal();
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    status.textContent = 'La cámara requiere HTTPS y permisos del navegador. Escribe el SKU abajo.';
    return;
  }
  if (!window.BarcodeDetector) {
    status.textContent = 'Este navegador no incluye lector de códigos. Escribe el SKU abajo o usa Chrome móvil.';
    return;
  }
  try {
    const supported = await window.BarcodeDetector.getSupportedFormats();
    const formats = ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf']
      .filter(format => supported.includes(format));
    if (!formats.length) {
      status.textContent = 'No hay formatos de código compatibles. Escribe el SKU abajo.';
      return;
    }
    scannerDetector = new window.BarcodeDetector({ formats });
    scannerStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    const video = $('#barcode-video');
    video.srcObject = scannerStream;
    await video.play();
    status.textContent = 'Apunta la cámara al código. El resultado se usará como SKU.';
    scanBarcodeFrame();
  } catch (error) {
    stopBarcodeScanner();
    status.textContent = error.name === 'NotAllowedError'
      ? 'Permite el uso de la cámara para escanear. También puedes escribir el SKU.'
      : 'No se pudo iniciar el escáner. Escribe el SKU o revisa el permiso de cámara.';
  }
}
function renderChannelLinks() {
  const config = currentData().config || {};
  const slug = String(config.slug || new URLSearchParams(location.search).get('tienda') || new URLSearchParams(location.search).get('store') || 'nico-the-world').trim().toLowerCase();
  const base = new URL('../', location.href);
  const storefront = new URL('./', base);
  const catalog = new URL('catalogo/', base);
  storefront.searchParams.set('tienda', slug);
  catalog.searchParams.set('tienda', slug);
  $('#channel-slug').textContent = slug;
  $('#storefront-url').textContent = storefront.href;
  $('#catalog-url').textContent = catalog.href;
  $('#storefront-preview').href = storefront.href;
  $('#catalog-preview').href = catalog.href;
}
function shareChannel(kind) {
  const url = kind === 'catalog' ? $('#catalog-url').textContent : $('#storefront-url').textContent;
  const label = kind === 'catalog' ? 'el catálogo' : 'la tienda en línea';
  const message = `Conoce ${currentData().config.storeName || 'nuestra tienda'}: ${label} ${url}`;
  const phone = String(currentData().config.whatsapp || '').replace(/\D/g, '');
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
}
async function refreshData() {
  state.data = await getAdminData(state.token);
  state.demo = Boolean(state.data.demo);
  renderReceptionOptions();
  renderReceptionCart();
  $('#demo-alert').classList.toggle('hidden', !state.demo);
  if (!['owner', 'admin'].includes(state.data.role) && $('#tab-finances').classList.contains('active')) {
    activeTab('dashboard');
  }
  renderDashboard();
  void renderSubscriptionStatus();
  const config = state.data.config || {};
  const posType = $('#pos-type');
  if (posType) {
    [...posType.options].forEach(option => {
      option.disabled = option.value === 'Detal' && config.allowRetailSales === false
        || option.value === 'Mayorista' && config.allowWholesaleBoxes === false;
      option.hidden = option.disabled;
    });
    if (posType.selectedOptions[0]?.disabled) {
      posType.value = config.allowRetailSales !== false ? 'Detal' : 'Mayorista';
      calculatePosTotal();
    }
  }
  if ($('#catalog-public-published')) $('#catalog-public-published').checked = config.catalogPublicPublished !== false;
  if ($('#allow-retail-sales')) $('#allow-retail-sales').checked = config.allowRetailSales !== false;
  if ($('#allow-wholesale-boxes')) $('#allow-wholesale-boxes').checked = config.allowWholesaleBoxes !== false;
  if ($('#show-wholesale-in-storefront')) {
    $('#show-wholesale-in-storefront').checked = config.showWholesaleInStorefront !== false;
    $('#show-wholesale-in-storefront').disabled = config.allowWholesaleBoxes === false;
  }
  if ($('#receipt-settings-form')) {
    const receipt = config.receiptSettings || {};
    const form = $('#receipt-settings-form');
    if (form.elements.header && !form.elements.header.value) form.elements.header.value = receipt.header || '';
    if (form.elements.footer && !form.elements.footer.value) form.elements.footer.value = receipt.footer || '';
    if (form.elements.whatsapp && !form.elements.whatsapp.value) form.elements.whatsapp.value = receipt.whatsapp || '';
    if (form.elements.includeTax) form.elements.includeTax.checked = receipt.includeTax === true;
    if (form.elements.paperWidth) form.elements.paperWidth.value = receipt.paperWidth || 'A4';
  }
  renderInventory();
  renderCredit();
  renderHistory();
  renderCreditSelect();
  renderPosProducts();
  renderSettings();
  renderStoreProfile();
  renderCashSession();
  renderPromotions();
  renderDeliveryView();
  renderPurchaseHistory();
  renderProductShareOptions();
  renderLocationTransfers();
  renderUpcomingItems();
  renderRegisteredCompanies();
  updateAdminNavGroups();
}
function openProduct(product) {
  const form = $('#product-form');
  form.reset();
  $('#product-note').textContent = '';
  $('#product-dialog-title').textContent = product ? 'Editar producto' : 'Nuevo producto';
  ['sku', 'barcode', 'name', 'brand', 'category', 'variants', 'puffs', 'abvOrVolume', 'warrantyMonths', 'warrantyNotes', 'serialOrImei', 'lotCode', 'stock', 'minStock', 'image', 'video', 'description', 'cost', 'wholesale', 'retail', 'resale', 'casePrice10', 'casePrice15', 'casePrice100', 'status'].forEach(key => {
    form.elements[key].value = product?.[key] ?? (key === 'status' ? 'Activo' : ['stock', 'minStock', 'warrantyMonths'].includes(key) || key.startsWith('casePrice') ? '0' : '');
  });
  form.elements.sku.readOnly = Boolean(product);
  $('#product-dialog').showModal();
}
async function withBusy(button, action) {
  button.disabled = true;
  try { await action(); } catch (error) {
    const message = error?.message || String(error);
    console.error('No se pudo completar la acción:', error);
    toast(message);
    if (button.closest('#onboarding-panel')) $('#onboarding-note').textContent = error.message;
    if (button.closest('#password-recovery-panel')) $('#password-reset-note').textContent = error.message;
    if (button.closest('#settings-form')) {
      $('#settings-note').textContent = `${error.message} Los cambios siguen en el formulario; puedes pegar una URL HTTPS pública o enlace compatible, o comprimir el archivo antes de reintentar.`;
      $('#hero-image-settings-status').textContent = error.message;
      $('#hero-image-settings-status').classList.add('warning');
      if (error.category === 'authentication' || error.category === 'auth_access_denied') {
        const note = $('#settings-note');
        const loginButton = document.createElement('button');
        loginButton.type = 'button';
        loginButton.className = 'text-button';
        loginButton.textContent = 'Volver a iniciar sesión';
        loginButton.addEventListener('click', () => {
          const entry = new URL('../ingreso/', location.href);
          entry.searchParams.set('acceso', 'login');
          entry.searchParams.set('tienda', currentData().config?.slug || 'nico-the-world');
          location.assign(entry.href);
        });
        note.append(' ', loginButton);
      }
    }
    if (button.closest('#store-profile-form')) $('#store-profile-note').textContent = error.message;
    if (button.closest('#pickup-point-form')) $('#pickup-point-note').textContent = error.message;
    if (button.closest('#product-form')) {
      $('#product-note').textContent = `${error.message} Los datos no se borraron; puedes conservar el producto y probar una URL pública de imagen.`;
    }
    if (button.closest('#promotion-form')) {
      $('#promotion-note').textContent = `${error.message} Los datos no se borraron; puedes pegar una URL HTTPS/embed compatible o comprimir el archivo antes de reintentar.`;
      $('#promotion-media-status').textContent = error.message;
      $('#promotion-media-status').classList.add('warning');
    }
    if (button.closest('#cash-movement-form')) $('#cash-movement-status').textContent = error.message;
    if (button.closest('#pro-membership-request-form')) {
      $('#pro-membership-request-status').textContent = `No se pudo completar la solicitud Pro: ${error.message}`;
      console.error('No se pudo iniciar o renovar la membresía Pro:', error);
    }
    if (button.closest('#membership-rows')) {
      $('#membership-error').textContent = `No se pudo actualizar la membresía: ${message}`;
    }
    if (button.closest('#membership-report-list')) {
      $('#membership-report-error').textContent = `No se pudo actualizar el reporte: ${message}`;
    }
    if (button.closest('#registered-company-list')) {
      $('#registered-company-error').textContent = `No se pudo reportar la empresa: ${message}`;
    }
  }
  finally { button.disabled = false; }
}
async function filePayload(file, kind = 'product') {
  if (!file) return '';
  if (['logo', 'texture'].includes(kind) && file.type !== 'image/png') {
    throw new Error('El logo y la textura deben ser PNG.');
  }
  if (kind === 'hero' && !['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'].includes(file.type)) {
    throw new Error('La portada admite imágenes JPG, PNG, WebP o GIF y videos MP4/WebM.');
  }
  if (kind === 'season-banner' && !/^image\/(jpeg|png|webp|gif)$/.test(file.type)
    && !['video/mp4', 'video/webm'].includes(file.type)) {
    throw new Error('El banner admite imágenes JPG, PNG, WebP o GIF y videos MP4/WebM.');
  }
  if (kind === 'season-side' && !/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
    throw new Error('El banner/adornos estacionales admiten JPG, PNG, WebP o GIF.');
  }
  if (kind === 'season-banner' && file.type.startsWith('video/') && file.size > 25 * 1024 * 1024) {
    throw new Error('El video del banner no puede superar 25 MiB.');
  }
  if (kind === 'product' && !/^image\/(jpeg|png|webp)$/.test(file.type)) {
    throw new Error('La foto del producto debe ser JPG, PNG o WebP.');
  }
  if (file.type === 'image/png') {
    const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    if ([137, 80, 78, 71, 13, 10, 26, 10].some((byte, index) => signature[index] !== byte)) throw new Error('El archivo no contiene una imagen PNG válida.');
  }
  return { name: file.name, type: file.type, file, kind };
}
async function uploadImage(file, kind = 'product') {
  const image = await filePayload(file, kind);
  if (!image) return '';
  const result = await mutate({ action: 'uploadImage', image });
  return result.imageUrl;
}
async function promotionMediaPayload(file, mediaType) {
  if (!file) return null;
  const allowed = mediaType === 'video'
    ? ['video/mp4', 'video/webm']
    : ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!allowed.includes(file.type)) {
    if (mediaType === 'video') throw new Error('Para subir video usa MP4/WebM; también puedes pegar un enlace HTTPS compatible.');
    throw new Error('Solo se pueden subir imágenes JPG, PNG, WebP o GIF.');
  }
  return { name: file.name, type: file.type, file, mediaType };
}
function sharePromotion(promotion) {
  const text = promotionText(promotion);
  if (navigator.share) {
    navigator.share({ title: promotion.title, text, url: promotion.mediaUrl }).catch(error => {
      if (error.name !== 'AbortError') toast('No se pudo abrir el menú para compartir.');
    });
  } else {
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text}\n${promotion.mediaUrl}`)}`, '_blank', 'noopener,noreferrer');
  }
}
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') { cell += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { row.push(cell.trim()); cell = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); cell = '';
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}
function normalizeHeader(value) {
  return String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
function mapImportRows(rows) {
  if (!rows.length) throw new Error('El archivo no contiene filas.');
  const keys = ['sku', 'name', 'brand', 'category', 'variants', 'stock', 'minStock', 'image', 'cost', 'wholesale', 'retail', 'resale', 'status', 'barcode', 'puffs', 'abvOrVolume', 'warrantyMonths', 'warrantyNotes', 'serialOrImei', 'lotCode'];
  const aliases = [
    ['idsku', 'sku', 'id'], ['nombre', 'name'], ['marca', 'brand'], ['categoria', 'category'],
    ['saboresvariantes', 'sabores', 'variantes', 'variants'], ['stock'], ['stockminimo', 'minimo', 'minstock'],
    ['imagenurl', 'imagen', 'image'], ['precioproveedor', 'costo', 'cost'], ['preciomayorista', 'mayorista', 'wholesale'],
    ['preciodetal', 'detal', 'retail'], ['preciosugeridoreventa', 'sugerido', 'resale'], ['estado', 'status'],
    ['codigobarras', 'barcode', 'ean'], ['puffs', 'caladas'], ['abvvolumen', 'volumen', 'tamano', 'abvorvolume'],
    ['garantiameses', 'warrantymonths'], ['notasgarantia', 'warrantynotes'],
    ['serialimei', 'serialimeiinterno', 'imei'], ['loteinterno', 'lote', 'lotcode']
  ];
  const normalized = rows[0].map(normalizeHeader);
  const headerRow = aliases.slice(0, 2).every(options => options.some(alias => normalized.includes(alias)));
  const dataRows = headerRow ? rows.slice(1) : rows;
  const columns = headerRow ? aliases.map(options => options.map(normalizeHeader).map(alias => normalized.indexOf(alias)).find(index => index >= 0) ?? -1) : keys.map((_, index) => index);
  return dataRows.filter(row => row.some(value => String(value).trim())).map(row => {
    const value = key => row[columns[keys.indexOf(key)]] ?? '';
    return {
      sku: String(value('sku')).trim(), name: String(value('name')).trim(), brand: String(value('brand')).trim(),
      category: String(value('category')).trim(), variants: String(value('variants')).trim(),
      stock: Number(value('stock')) || 0, minStock: Number(value('minStock')) || 0, image: String(value('image')).trim(),
      cost: Number(value('cost')) || 0, wholesale: Number(value('wholesale')) || 0,
      retail: Number(value('retail')) || 0, resale: Number(value('resale')) || 0,
      barcode: String(value('barcode')).trim(), puffs: Number(value('puffs')) || null,
      abvOrVolume: String(value('abvOrVolume')).trim(), warrantyMonths: Number(value('warrantyMonths')) || 0,
      warrantyNotes: String(value('warrantyNotes')).trim(), serialOrImei: String(value('serialOrImei')).trim(),
      lotCode: String(value('lotCode')).trim(), status: String(value('status') || 'Activo').trim()
    };
  }).filter(product => product.sku && product.name);
}
async function readImportFile(file) {
  if (!file) return null;
  if (file.name.toLowerCase().endsWith('.csv')) return parseCsv(await file.text());
  if (!window.XLSX) throw new Error('No se cargó el lector Excel. Usa un CSV o revisa tu conexión.');
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  return XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, defval: '' });
}
function receiptMarkup(sale) {
  const lines = sale.products || [];
  const observation = String(sale.observation || '').trim();
  const config = currentData().config || {};
  const logo = config.logo
    ? `<img src="${esc(config.logo)}" alt="">`
    : `<span class="brand-mark">${esc(config.initials || 'NTW')}</span>`;
  const taxLabel = sale.taxIdTypeSnapshot === 'cedula' || config.taxIdType === 'cedula' ? 'Cédula' : 'NIT';
  const taxId = sale.taxIdSnapshot || config.taxId || 'No registrado';
  const address = sale.addressSnapshot || config.mainAddress || config.pickupAddress || '';
  const voucherSupport = sale.paymentReferenceSnapshot
    ? `Soporte: ${esc(sale.paymentReferenceSnapshot)} · ${esc(sale.voucherStatusSnapshot || 'sin_soporte')}`
    : `Pago: ${esc(sale.method || '')} · ${esc(sale.paymentStatus || '')}`;
  return `<div class="receipt-brand">${logo}<div><b>${esc(config.storeName || 'Nico the World')}</b><small>${taxLabel}: ${esc(taxId)} · ${esc(address)}</small><small>${esc(config.whatsapp || '')}</small></div></div>
    <h3>Venta registrada ✓</h3><p><b>Factura ${esc(sale.invoiceNumber || sale.saleId || sale.id)}</b> · ${esc(sale.customer || 'Venta mostrador')}</p>
    ${lines.map(item => `<p>${esc(item.sku)} · ${esc(item.name)} · ${esc(item.variant)} · ${esc(item.packLabel || 'Unidad')}${item.promoTag ? ` · ${esc(item.promoTag)}` : ''} × ${item.quantity} = ${money(item.subtotal)}${item.discountAmount > 0 ? ` · descuento ${money(item.discountAmount)}` : ''}${item.warrantyMonthsSnapshot ? ` · Garantía ${Number(item.warrantyMonthsSnapshot)} meses` : ' · Sin garantía'}${item.warrantyNotesSnapshot ? ` (${esc(item.warrantyNotesSnapshot)})` : ''}</p>`).join('')}
    <p><b>Total ${money(sale.total)}</b></p>${observation ? `<p class="receipt-observation"><b>Observación</b><br>${esc(observation).replace(/\r?\n/g, '<br>')}</p>` : ''}<p>${voucherSupport}</p><p class="receipt-internal">Ganancia interna: ${money(sale.profit)}</p>
    <div class="receipt-actions"><button class="button button-outline" id="receipt-print">Imprimir recibo</button><button class="button button-outline" id="receipt-bridge-print">Imprimir en térmica ↗</button><button class="button button-outline" id="receipt-open-drawer">Abrir cajón ↗</button><button class="button button-outline" id="receipt-whatsapp">Enviar recibo por WhatsApp ↗</button></div>`;
}
function sendReceipt(sale) {
  const phone = String(sale.phone || '').replace(/\D/g, '');
  if (!phone) return toast('Esta venta no tiene teléfono. Edita el cliente para enviar el recibo.');
  const lines = (sale.products || []).map(item => `• ${item.sku} ${item.name} (${item.variant}) · ${item.packLabel || 'Unidad'}${item.promoTag ? ` · ${item.promoTag}` : ''} x${item.quantity} — ${money(item.subtotal)}${item.discountAmount > 0 ? ` · descuento ${money(item.discountAmount)}` : ''}${item.warrantyMonthsSnapshot ? ` · Garantía ${item.warrantyMonthsSnapshot} meses` : ' · Sin garantía'}${item.warrantyNotesSnapshot ? ` (${item.warrantyNotesSnapshot})` : ''}`);
  const text = `Comprobante ${sale.saleId || sale.id} · ${sale.customer}\n${lines.join('\n')}\nTOTAL: ${money(sale.total)}\nGracias por tu compra.`;
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
}
async function login(email, password) {
  const result = await postAction({ action: 'login', email, password });
  if (result.accountType !== 'business') {
    throw new Error('Esta cuenta es Cliente y no tiene acceso al panel. Inicia sesión desde la tienda correspondiente.');
  }
  state.token = result.token;
  sessionStorage.setItem(TOKEN_KEY, state.token);
  sessionStorage.removeItem(REFRESH_TOKEN_KEY);
  if (result.refreshToken) sessionStorage.setItem(REFRESH_TOKEN_KEY, result.refreshToken);
  await refreshData();
  showAdmin();
}
function showLogin(message = '') {
  if (sessionRedirectStarted) return;
  sessionRedirectStarted = true;
  document.body.classList.remove('admin-auth-resolving');
  state.token = '';
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(REFRESH_TOKEN_KEY);
  const params = new URLSearchParams(location.search);
  const storeSlug = params.get('tienda') || params.get('store') || 'nico-the-world';
  const entry = new URL('../ingreso/', location.href);
  entry.searchParams.set('acceso', 'login');
  entry.searchParams.set('tienda', storeSlug);
  if (message) entry.searchParams.set('nota', message);
  location.replace(entry.href);
}
function showStartupError(error) {
  document.body.classList.remove('admin-auth-resolving');
  const panel = $('#auth-loading');
  panel.classList.remove('admin-auth-skeleton');
  $('#auth-loading-title').textContent = error?.category === 'membership'
    ? 'No hay acceso a una tienda activa'
    : error?.category === 'auth_access_denied'
      ? 'Supabase Auth rechazó la sesión'
      : error?.category === 'authorization'
        ? 'Permisos insuficientes para la tienda'
        : 'No se pudo cargar el panel';
  const guidance = error?.category === 'membership'
    ? 'La sesión es válida; no se borró. Revisa la membresía y la tienda activa.'
    : error?.category === 'auth_access_denied'
      ? 'Este 403 ocurrió en Supabase Auth, antes de consultar RLS. Reingresa o revisa el estado de la cuenta.'
      : error?.category === 'authorization'
        ? 'La sesión sigue activa; verifica que la cuenta tenga rol owner/admin en esta tienda y sus políticas RLS.'
        : 'La sesión se conserva; puedes reintentar o volver al inicio de sesión.';
  $('#auth-loading-note').textContent = `${error?.message || error} ${guidance}`;
  $('#auth-loading-note').classList.remove('hidden');
  const stack = typeof error?.stack === 'string' ? error.stack.split('\n').slice(0, 8).join('\n') : '';
  $('#auth-loading-stack').textContent = stack;
  $('#auth-loading-details').classList.toggle('hidden', !stack);
  $('#auth-loading-actions').classList.remove('hidden');
  panel.querySelector('.admin-skeleton-grid')?.classList.add('hidden');
}
async function startAdminSession(businessRegistrationRequested = false) {
  await loadPublicConfig(businessRegistrationRequested);
  if (state.token) {
    await refreshData();
    showAdmin();
  }
}
function ensureRegistrationShowcaseEditor() {
  const data = currentData();
  if (data.config?.masterAccount !== true) return;
  if ($('#registration-showcase-settings')) return;

  const slots = {
    standard: [
      ['dashboard','Panel de control'], ['pos','Punto de Venta'], ['inventory','Inventario'], ['suppliers','Proveedores'],
      ['crm','Clientes / CRM'], ['promotions','Promociones'], ['storefront','Tienda pública'], ['catalog','Catálogo público']
    ],
    pro: [
      ['cash','Caja y cierres'], ['finances','Finanzas y gastos'], ['team','Equipo y usuarios'],
      ['deliveries','Domicilios inteligentes'], ['profile','Perfil comercial'], ['settings','Catálogo y configuración'],
      ['tracking','Seguimiento de pedidos']
    ]
  };
  const showcase = data.config?.publicHomeContent?.registrationShowcase || {};
  const showcaseSection = document.createElement('details');
  showcaseSection.className = 'settings-accordion settings-accordion-card';
  showcaseSection.id = 'registration-showcase-settings';
  showcaseSection.dataset.settingsPane = 'visual';
  showcaseSection.innerHTML = `
    <summary>Imágenes de registro · cuenta maestra</summary>
    <div class="settings-accordion-content">
      <p class="form-note">El carrusel Standard y Pro aparece en el registro público. Solo la cuenta padre puede cambiar estas imágenes.</p>
      <form id="registration-showcase-form" class="settings-form">
        ${['standard','pro'].map(plan => `
          <details class="registration-showcase-plan span-two">
            <summary>${plan === 'standard' ? 'Estándar · básica' : 'Pro · facturación'}</summary>
            <div class="registration-showcase-grid">
              ${slots[plan].map(([slot,label]) => `
                <article class="registration-showcase-slot" data-showcase-slot="${plan}:${slot}">
                  <label>${label}<input name="${plan}_${slot}_url" type="url" placeholder="https://…/imagen.png" value="${esc(showcase[plan]?.[slot] || '')}"></label>
                  <label>Reemplazar archivo<input name="${plan}_${slot}_file" type="file" accept="image/png,image/jpeg,image/webp"></label>
                  <div class="registration-showcase-preview"><img alt="Vista previa ${esc(label)}" src="${esc(showcase[plan]?.[slot] || `../assets/img/showcase/${slot}.png`)}"></div>
                </article>`).join('')}
            </div>
          </details>`).join('')}
        <p class="form-note span-two" id="registration-showcase-status" role="status" aria-live="polite"></p>
        <button class="button button-lime span-two" type="submit">Guardar imágenes de registro</button>
      </form>
    </div>`;
  const paymentSection = document.createElement('details');
  paymentSection.className = 'settings-accordion settings-accordion-card';
  paymentSection.id = 'master-pro-payment-settings';
  paymentSection.dataset.settingsPane = 'payments';
  paymentSection.innerHTML = `
    <summary>Membresías Pro · QR y consignación manual</summary>
    <div class="settings-accordion-content">
      <p class="form-note">Este QR y estas instrucciones son solo para membresías Pro cobradas por la cuenta padre. No configuran los medios de pago POS de ninguna tienda.</p>
      <form id="master-pro-payment-form" class="settings-form">
        <label class="span-two">URL del QR (opcional)<input name="proPaymentQrUrl" type="url" placeholder="https://…/qr.png" value="${esc(data.config?.publicHomeContent?.proPaymentQr || '')}"></label>
        <label class="span-two">Reemplazar QR<input name="proPaymentQrFile" type="file" accept="image/png,image/jpeg,image/webp"></label>
        <label class="span-two">Instrucciones, banco, titular o llave<textarea name="proPaymentInstructions" maxlength="500" rows="4">${esc(data.config?.publicHomeContent?.proPaymentInstructions || '')}</textarea></label>
        <div class="registration-showcase-preview span-two"><img name="proPaymentQrPreview" alt="Vista previa del QR" src="${esc(data.config?.publicHomeContent?.proPaymentQr || '')}" ${data.config?.publicHomeContent?.proPaymentQr ? '' : 'hidden'}></div>
        <p class="form-note span-two" id="master-pro-payment-status" role="status" aria-live="polite"></p>
        <button class="button button-lime span-two" type="submit">Guardar pago Pro por QR</button>
      </form>
    </div>`;
  $('#settings-form')?.before(showcaseSection, paymentSection);

  showcaseSection.querySelectorAll('.registration-showcase-slot input[type="url"]').forEach(input => {
    input.addEventListener('input', () => {
      const preview = input.closest('.registration-showcase-slot')?.querySelector('img');
      if (preview && input.value.trim()) preview.src = input.value.trim();
    });
  });
  showcaseSection.querySelectorAll('.registration-showcase-slot input[type="file"]').forEach(input => {
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return;
      const preview = input.closest('.registration-showcase-slot')?.querySelector('img');
      if (preview) preview.src = URL.createObjectURL(file);
    });
  });
  showcaseSection.querySelector('#registration-showcase-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const status = showcaseSection.querySelector('#registration-showcase-status');
    const showcasePayload = { standard: {}, pro: {} };
    try {
      for (const plan of ['standard','pro']) {
        for (const [slot] of slots[plan]) {
          const urlInput = form.elements[`${plan}_${slot}_url`];
          const fileInput = form.elements[`${plan}_${slot}_file`];
          if (fileInput.files?.[0]) {
            status.textContent = `Subiendo ${slot}…`;
            showcasePayload[plan][slot] = await uploadImage(fileInput.files[0], `registration-${plan}-${slot}`);
            urlInput.value = showcasePayload[plan][slot];
            fileInput.value = '';
          } else {
            showcasePayload[plan][slot] = urlInput.value.trim();
          }
        }
      }
      status.textContent = 'Guardando imágenes exclusivas…';
      await mutate({
        action: 'saveRegistrationShowcase',
        showcase: showcasePayload
      });
      await refreshData();
      status.textContent = 'Imágenes de registro guardadas y visibles en el carrusel.';
      toast('Imágenes de registro actualizadas.');
    } catch (error) {
      status.textContent = error.message || 'No se pudieron guardar las imágenes.';
      toast(status.textContent);
    }
  });
  const paymentForm = paymentSection.querySelector('#master-pro-payment-form');
  const paymentQrUrl = paymentForm.elements.proPaymentQrUrl;
  const paymentQrFile = paymentForm.elements.proPaymentQrFile;
  const paymentQrPreview = paymentForm.elements.proPaymentQrPreview;
  paymentQrUrl.addEventListener('input', () => {
    paymentQrFile.value = '';
    paymentQrPreview.hidden = !paymentQrUrl.value.trim();
    if (paymentQrUrl.value.trim()) paymentQrPreview.src = paymentQrUrl.value.trim();
    else paymentQrPreview.removeAttribute('src');
  });
  paymentQrFile.addEventListener('change', () => {
    const file = paymentQrFile.files?.[0];
    if (!file) return;
    paymentQrUrl.value = '';
    paymentQrPreview.hidden = false;
    paymentQrPreview.src = URL.createObjectURL(file);
  });
  paymentForm.addEventListener('submit', async event => {
    event.preventDefault();
    const status = paymentSection.querySelector('#master-pro-payment-status');
    const button = paymentForm.querySelector('button[type="submit"]');
    await withBusy(button, async () => {
      try {
        let proPaymentQr = paymentQrUrl.value.trim();
        if (paymentQrFile.files?.[0]) {
          status.textContent = 'Subiendo QR para Membresías Pro…';
          proPaymentQr = await uploadImage(paymentQrFile.files[0], 'pro-payment-qr');
        }
        status.textContent = 'Guardando el medio de pago de Membresías Pro…';
        await mutate({
          action: 'saveRegistrationShowcase',
          proPaymentQr,
          proPaymentInstructions: paymentForm.elements.proPaymentInstructions.value.trim()
        });
        await refreshData();
        paymentQrUrl.value = currentData().config?.publicHomeContent?.proPaymentQr || '';
        paymentQrFile.value = '';
        paymentForm.elements.proPaymentInstructions.value = currentData().config?.publicHomeContent?.proPaymentInstructions || '';
        paymentQrPreview.hidden = !paymentQrUrl.value;
        if (paymentQrUrl.value) paymentQrPreview.src = paymentQrUrl.value;
        else paymentQrPreview.removeAttribute('src');
        status.textContent = 'Medio de pago de Membresías Pro guardado correctamente.';
        toast('Pago Pro actualizado.');
      } catch (error) {
        status.textContent = error.message || 'No se pudo guardar el medio de pago de Membresías Pro.';
        toast(status.textContent);
      }
    });
  });
}

function showPasswordReset() {
  document.body.classList.remove('admin-auth-resolving');
  state.token = '';
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(REFRESH_TOKEN_KEY);
  $('#auth-loading').classList.add('hidden');
  $('#login-panel').classList.add('hidden');
  $('#password-recovery-panel').classList.remove('hidden');
  $('#onboarding-panel').classList.add('hidden');
  $('#admin-layout').classList.add('hidden');
  $('#logout').classList.add('hidden');
  $('#admin-main-nav').classList.add('hidden');
  $('#admin-guest-actions').classList.remove('hidden');
}

function finishCriticalLoading(startupPromise, timeout = 5000) {
  const pageReady = document.readyState === 'complete'
    ? Promise.resolve()
    : new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
  const appReady = Promise.all([startupPromise, pageReady]).then(async () => {
    const criticalImages = [...document.querySelectorAll(
      '.admin-page .brand img:not([hidden]), .admin-page [data-admin-header-mark] img:not([hidden]), .admin-page .login-mark img:not([hidden])'
    )].filter(image => !image.classList.contains('hidden'));
    await Promise.all(criticalImages.map(async image => {
      if (!image.complete) {
        await new Promise(resolve => {
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', resolve, { once: true });
        });
      }
      if (!image.naturalWidth || typeof image.decode !== 'function') return;
      try {
        await image.decode();
      } catch (error) {
        console.warn('No se pudo decodificar una imagen crítica del panel:', error);
      }
    }));
  });
  return Promise.race([
    appReady,
    new Promise(resolve => window.setTimeout(resolve, timeout))
  ]).finally(() => window.ntwHideAppLoader?.());
}

function showOnboarding() {
  const params = new URLSearchParams(location.search);
  const storeSlug = params.get('tienda') || params.get('store') || params.get('ecosistema') || 'nico-the-world';
  const entry = new URL('../ingreso/', location.href);
  entry.searchParams.set('acceso', 'registro');
  entry.searchParams.set('tienda', storeSlug);
  ['negocio','plan','tipo_documento','documento','whatsapp','direccion','email','billing','ecosistema','next'].forEach(key => {
    if (params.has(key)) entry.searchParams.set(key, params.get(key));
  });
  location.replace(entry.href);
}
function showAdmin() {
  document.body.classList.remove('admin-auth-resolving');
  $('#auth-loading').classList.add('hidden');
  $('#login-panel').classList.add('hidden');
  $('#password-recovery-panel').classList.add('hidden');
  $('#onboarding-panel').classList.add('hidden');
  $('#admin-layout').classList.remove('hidden');
  $('#logout').classList.remove('hidden');
  const operationalRole = state.data?.operationalRole || (['owner', 'admin'].includes(state.data?.role) ? 'admin' : 'cajero');
  const isAdministrator = operationalRole === 'admin' || ['owner', 'admin'].includes(state.data?.role);
  $('#admin-main-nav').classList.toggle('hidden', !isAdministrator);
  document.querySelector('[data-tab="catalog"]')?.classList.toggle('hidden', !isAdministrator);
  document.querySelector('[data-tab="team"]')?.closest('button')?.classList.toggle(
    'hidden',
    operationalRole !== 'admin'
  );
  $('#admin-guest-actions').classList.add('hidden');
  const upgradeButton = $('#upgrade-pro-button');
  const config = currentData().config || {};
  upgradeButton?.classList.toggle('hidden', config.masterAccount === true || config.plan === 'pro');
  $('#crm-memberships-tab')?.classList.toggle('hidden', config.masterAccount !== true);
  $('#crm-reports-tab')?.classList.toggle('hidden', config.masterAccount !== true);
  ensureRegistrationShowcaseEditor();
  applySettingsPane(document.querySelector('.settings-tabs [data-settings-pane].active')?.dataset.settingsPane || 'visual');
  if (config.masterAccount === true) {
    postAction({ action: 'getRegistrationVouchers', token: state.token })
      .then(result => {
        state.registrationVouchers = Array.isArray(result.vouchers) ? result.vouchers : [];
        state.registrationVoucherError = '';
        renderEcosystemStores();
        renderMemberships();
      })
      .catch(error => {
        state.registrationVoucherError = error.message || String(error);
        console.error('No se pudieron cargar los comprobantes de registro:', error);
        const note = $('#membership-error');
        if (note) note.textContent = `No se pudieron cargar comprobantes: ${state.registrationVoucherError}`;
      });
  }
  const allowedTabs = operationalRole === 'inventario'
    ? new Set(['inventory'])
    : operationalRole === 'contabilidad'
      ? new Set(['finances'])
      : operationalRole === 'cajero'
        ? new Set(['pos', 'cash'])
        : null;
  if (allowedTabs) {
    document.querySelectorAll('.admin-tab[data-tab]').forEach(tab => {
      tab.closest('button')?.classList.toggle('hidden', !allowedTabs.has(tab.dataset.tab));
    });
    const defaultTab = operationalRole === 'inventario' ? 'inventory'
      : operationalRole === 'contabilidad' ? 'finances'
        : operationalRole === 'cajero' ? 'pos'
          : 'dashboard';
    activeTab(defaultTab);
  }
  updateAdminNavGroups();
}
async function loadPublicConfig(businessRegistrationRequested = false) {
  const data = await getPublicData();
  const config = data.config || {};
  $('#demo-login-note').classList.toggle('hidden', !data.demo);
  if (config.onboardingComplete) {
    if (!state.token) {
      if (businessRegistrationRequested) showOnboarding();
      else showLogin();
    }
  } else showOnboarding();
}
function init() {
  const params = new URLSearchParams(location.search);
  const storeSlug = params.get('tienda') || params.get('store') || 'nico-the-world';
  const compactNavigation = window.matchMedia('(max-width: 680px)').matches;
  document.querySelectorAll('.admin-nav-group').forEach(group => {
    group.open = false;
  });
  $('#auth-loading-retry')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    $('#auth-loading-title').textContent = 'Reintentando…';
    $('#auth-loading-note').classList.add('hidden');
    $('#auth-loading-details').classList.add('hidden');
    $('#auth-loading-actions').classList.add('hidden');
    $('#auth-loading').classList.add('admin-auth-skeleton');
    $('#auth-loading .admin-skeleton-grid')?.classList.remove('hidden');
    try {
      await startAdminSession(params.get('registro') === 'negocio');
    } catch (error) {
      if (error?.category === 'authentication' && error.status === 401) {
        showLogin(error.message);
        return;
      }
      console.error('No se pudo cargar el panel de administración.', error);
      showStartupError(error);
    } finally {
      button.disabled = false;
    }
  });
  $('#auth-loading-login')?.addEventListener('click', () => showLogin());
  try {
    state.posSoundEnabled = localStorage.getItem('ntw-pos-sound') !== 'off';
  } catch (error) {
    console.warn('No se pudo leer la preferencia de sonido del POS.', error);
  }
  renderPosSoundToggle();
  $('#pos-sound-toggle')?.addEventListener('click', () => {
    const enabled = !state.posSoundEnabled;
    try {
      localStorage.setItem('ntw-pos-sound', enabled ? 'on' : 'off');
    } catch (error) {
      console.warn('No se pudo guardar la preferencia de sonido del POS.', error);
      toast('No se pudo guardar la preferencia de sonido en este navegador.');
    }
    state.posSoundEnabled = enabled;
    renderPosSoundToggle();
  });
  const promotions = $('#tab-promotions');
  if (promotions) {
    promotions.className = 'inventory-view';
    promotions.id = 'inventory-promotions-view';
    $('#tab-inventory')?.append(promotions);
  }
  const upcoming = document.querySelector('#tab-settings [aria-labelledby="upcoming-items-title"]');
  if (upcoming) {
    upcoming.className = 'inventory-view';
    upcoming.id = 'inventory-upcoming-view';
    $('#tab-inventory')?.append(upcoming);
  }
  const cash = $('#tab-cash');
  if (cash) {
    cash.className = 'pos-view';
    cash.id = 'pos-cash-view';
    $('#tab-pos')?.append(cash);
  }
  const brandMenuButton = $('#ntw-brand-menu-button');
  const brandDropdown = $('#ntw-brand-dropdown');
  applySettingsPane('visual');
  $('#settings-form [name="paymentProvider"]')?.addEventListener('change', () => {
    refreshWompiConfigurationStatus(currentData().config || {});
  });
  $('#save-store-wompi-credentials')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    const form = $('#settings-form');
    const status = $('#wompi-config-status');
    button.disabled = true;
    if (status) status.textContent = 'Guardando credenciales privadas en Supabase Vault…';
    try {
      const config = currentData().config || {};
      const result = await postAction({
        action: 'configureStorePayment',
        token: state.token,
        storeId: config.storeId,
        publicKey: form.elements.wompiPublicKey.value.trim(),
        integritySecret: form.elements.wompiIntegritySecret.value,
        webhookSecret: form.elements.wompiWebhookSecret.value
      });
      form.elements.wompiPublicKey.value = '';
      form.elements.wompiIntegritySecret.value = '';
      form.elements.wompiWebhookSecret.value = '';
      const webhook = $('#store-wompi-webhook-url');
      if (webhook) webhook.textContent = result.webhookUrl || 'No disponible';
      if (status) {
        status.textContent = 'Credenciales guardadas de forma segura para esta tienda. Configura la URL de eventos y valida en modo de prueba; no se ha realizado ningún cobro real.';
        status.classList.remove('warning');
      }
    } catch (error) {
      if (status) {
        status.textContent = `No se pudo guardar la configuración Wompi de esta tienda: ${error.message}`;
        status.classList.add('warning');
      }
    } finally {
      button.disabled = false;
    }
  });
  const applyCrmPane = pane => {
    document.querySelectorAll('.crm-subnav button[data-crm-pane]').forEach(button => {
      button.classList.toggle('active', button.dataset.crmPane === pane);
    });
    document.querySelectorAll('#tab-credit > .crm-pane[data-crm-pane]').forEach(node => {
      node.classList.toggle('hidden', node.dataset.crmPane !== pane);
    });
    $('#new-client')?.classList.toggle('hidden', pane !== 'customers');
  };
  applyCrmPane('customers');
  document.querySelectorAll('.crm-subnav [data-crm-pane]').forEach(button => {
    button.addEventListener('click', () => applyCrmPane(button.dataset.crmPane));
  });
  const applyPosView = pane => {
    document.querySelectorAll('.pos-subnav [data-pos-view]').forEach(button => {
      button.classList.toggle('active', button.dataset.posView === pane);
    });
    const saleLayout = $('#tab-pos .pos-workspace');
    const receipt = $('#pos-printing-view');
    const cash = $('#pos-cash-view');
    if (saleLayout) saleLayout.classList.toggle('hidden', pane !== 'sale');
    if (receipt) {
      receipt.classList.toggle('hidden', pane !== 'printing');
      receipt.classList.toggle('active', pane === 'printing');
    }
    if (cash) {
      cash.classList.toggle('hidden', pane !== 'cash');
      cash.classList.toggle('active', pane === 'cash');
    }
  };
  applyPosView('sale');
  document.querySelectorAll('.pos-subnav [data-pos-view]').forEach(button => {
    button.addEventListener('click', () => applyPosView(button.dataset.posView));
  });
  brandMenuButton?.addEventListener('click', () => {
    brandDropdown?.classList.toggle('hidden');
    brandMenuButton.setAttribute('aria-expanded', String(!brandDropdown?.classList.contains('hidden')));
  });
  brandDropdown?.querySelectorAll('[data-open-tab]').forEach(button => {
    button.addEventListener('click', () => {
      activeTab(button.dataset.openTab);
      brandDropdown.classList.add('hidden');
      brandMenuButton.setAttribute('aria-expanded', 'false');
    });
  });
  document.querySelectorAll('.settings-tabs [data-settings-pane]').forEach(button => {
    button.addEventListener('click', () => {
      applySettingsPane(button.dataset.settingsPane);
    });
  });
  const loginLink = document.querySelector('#admin-guest-actions a');
  const registerButton = document.querySelector('#header-register');
  if (loginLink) {
    const entry = new URL('../ingreso/', location.href);
    entry.searchParams.set('acceso', 'login');
    entry.searchParams.set('tienda', storeSlug);
    loginLink.href = entry.href;
  }
  registerButton?.addEventListener('click', event => {
    event.preventDefault();
    const entry = new URL('../ingreso/', location.href);
    entry.searchParams.set('acceso', 'registro');
    entry.searchParams.set('tienda', storeSlug);
    location.assign(entry.href);
  });
  loadStoreTheme(storeSlug).catch(() => {});
  getPublicData(storeSlug).then(data => {
    const config = data?.config || {};
    const presentation = normalizeSeasonalPresentation(config.seasonalPresentation);
    applySeasonalPresentation({
      bannerUrl: presentation.bannerUrl,
      sideUrl: '',
      sideMirror: true,
      bannerFixed: false
    });
  }).catch(() => {
    applySeasonalPresentation({ bannerUrl:'', sideUrl:'', sideMirror:true, bannerFixed:false });
  });
  const experience = getSeasonalExperience(normalizeSeasonalMode('automatic'), []);
  if (experience.id) document.documentElement.dataset.season = experience.id;
  else delete document.documentElement.dataset.season;
  if (experience.motif) document.body.dataset.motif = experience.motif;
  else delete document.body.dataset.motif;
  document.body.classList.remove('has-custom-side', 'brand-texture-enabled');
  const ribbonText = $('#seasonal-ribbon-text');
  ribbonText.textContent = experience.title || ribbonText.dataset.ribbonDefault || 'NTW POS · SISTEMA PRIVADO';
  $('#demo-login-note').classList.add('hidden');
  const recoveryParams = new URLSearchParams(location.hash.slice(1));
  const queryParams = new URLSearchParams(location.search);
  if (recoveryParams.get('type') === 'recovery') {
    recoveryToken = recoveryParams.get('access_token') || '';
  } else if (queryParams.get('type') === 'recovery') {
    recoveryToken = queryParams.get('access_token') || '';
  }
  document.querySelectorAll('.admin-tab[data-tab]').forEach(button => button.addEventListener('click', () => {
    activeTab(button.dataset.tab);
    if (compactNavigation) button.closest('.admin-nav-group')?.removeAttribute('open');
  }));
  document.querySelectorAll('[data-open-tab]').forEach(button => button.addEventListener('click', () => {
    activeTab(button.dataset.openTab);
    if (button.dataset.settingsPane) applySettingsPane(button.dataset.settingsPane);
  }));
  $('#purchase-relationship-list')?.addEventListener('click', async event => {
    const button = event.target.closest('[data-relationship-status]');
    if (!button) return;
    await withBusy(button, async () => {
      await mutate({ action:'setPurchaseRelationshipStatus', relationshipId:button.dataset.relationshipId, status:button.dataset.relationshipStatus });
      await refreshData();
      toast('Vínculo mayorista actualizado.');
    });
  });
  $('#ecosystem-notification-list')?.addEventListener('click', async event => {
    const button = event.target.closest('[data-mark-notification-read]');
    if (!button) return;
    await withBusy(button, async () => {
      await mutate({ action:'markEcosystemNotificationRead', id:button.dataset.markNotificationRead });
      await refreshData();
    });
  });
  $('#tab-credit')?.addEventListener('click', async event => {
    const voucherButton = event.target.closest('[data-registration-voucher-status]');
    if (voucherButton) {
      await withBusy(voucherButton, async () => {
        await mutate({
          action: 'reviewRegistrationVoucher',
          voucherId: voucherButton.dataset.voucherId,
          status: voucherButton.dataset.registrationVoucherStatus
        });
        const result = await mutate({ action: 'getRegistrationVouchers' });
        state.registrationVouchers = Array.isArray(result.vouchers) ? result.vouchers : [];
        await refreshData();
        toast(voucherButton.dataset.registrationVoucherStatus === 'approved'
          ? 'Comprobante aprobado. Activa el negocio para habilitar Pro.'
          : 'Comprobante rechazado; la solicitud Pro quedó cancelada.');
      });
      return;
    }
    const button = event.target.closest('[data-ecosystem-status]');
    if (!button) return;
    const store = [...(currentData().registeredCompanies || []), ...(currentData().ecosystems || [])]
      .find(item => item.storeId === button.dataset.ecosystemStore);
    if (!store) return;
    const status = button.dataset.ecosystemStatus;
    if (status === 'deleted' && prompt(`Escribe ELIMINAR ${store.slug} para desactivar reversiblemente:`) !== `ELIMINAR ${store.slug}`) return;
    await withBusy(button, async () => {
      await mutate({ action:'setEcosystemStatus', storeId:store.storeId, status, reason:status === 'deleted' ? 'Desactivación solicitada desde el panel del ecosistema.' : '' });
      await refreshData();
      toast('Estado del negocio actualizado.');
    });
  });
  $('#membership-rows')?.addEventListener('click', async event => {
    const button = event.target.closest('[data-membership-status]');
    if (!button) return;
    await withBusy(button, async () => {
      await mutate({
        action: 'setMembershipStatus',
        storeId: button.dataset.membershipStore,
        active: button.dataset.membershipStatus === 'active'
      });
      await refreshData();
      toast(button.dataset.membershipStatus === 'active'
        ? 'Membresía activada.'
        : 'Membresía desactivada.');
    });
  });
  $('#registered-company-list')?.addEventListener('click', async event => {
    const button = event.target.closest('[data-pro-report-action]');
    if (!button) return;
    const reason = prompt('Describe el motivo del reporte (mínimo 10 caracteres):');
    if (reason === null) return;
    if (reason.trim().length < 10) {
      toast('El motivo debe tener al menos 10 caracteres.');
      return;
    }
    await withBusy(button, async () => {
      await mutate({
        action: 'reportProAccount',
        storeId: button.dataset.proReportStore,
        requestedAction: button.dataset.proReportAction,
        reason: reason.trim().slice(0, 1000)
      });
      await refreshData();
      toast('Reporte enviado a la cuenta padre.');
    });
  });
  $('#membership-report-list')?.addEventListener('click', async event => {
    const button = event.target.closest('[data-pro-report-status]');
    if (!button) return;
    const status = button.dataset.proReportStatus;
    let resolutionNote = '';
    if (status === 'resolved') {
      const response = prompt('Nota de resolución (opcional):');
      if (response === null) return;
      resolutionNote = response;
    }
    await withBusy(button, async () => {
      await mutate({
        action: 'setProReportStatus',
        reportId: button.dataset.proReportId,
        status,
        resolutionNote: resolutionNote.trim().slice(0, 1000)
      });
      await refreshData();
      toast(status === 'resolved' ? 'Reporte resuelto.' : 'Reporte tomado en revisión.');
    });
  });
  const proMembershipRequestForm = $('#pro-membership-request-form');
  proMembershipRequestForm?.elements.paymentProvider.addEventListener('change', syncProMembershipPaymentFields);
  syncProMembershipPaymentFields();
  proMembershipRequestForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const status = $('#pro-membership-request-status');
    const config = currentData().config || {};
    const billingCycle = form.elements.billingCycle.value;
    const paymentProvider = form.elements.paymentProvider.value;
    const paymentReference = form.elements.paymentReference.value.trim();
    const voucher = form.elements.paymentVoucher.files?.[0];
    if (paymentProvider === 'manual_qr') {
      if (!voucher) {
        status.textContent = 'Adjunta el comprobante de consignación para enviar la solicitud.';
        return;
      }
      if (!state.masterProPaymentContent?.proPaymentQr && !state.masterProPaymentContent?.proPaymentInstructions) {
        await loadMasterProPaymentPresentation();
      }
      if (!state.masterProPaymentContent?.proPaymentQr && !state.masterProPaymentContent?.proPaymentInstructions) {
        status.textContent = 'La cuenta padre no ha publicado el QR ni las instrucciones de pago. Solicítalos antes de pagar.';
        return;
      }
    }
    await withBusy(button, async () => {
      status.textContent = 'Registrando solicitud de membresía Pro…';
      const request = await mutate({
        action: 'startProMembershipRequest',
        billingCycle,
        paymentProvider,
        paymentReference
      });
      if (paymentProvider === 'manual_qr') {
        status.textContent = 'Subiendo comprobante privado…';
        await uploadRegistrationVoucher({
          token: state.token,
          storeId: request.storeId,
          file: voucher,
          reference: paymentReference
        });
        await refreshData();
        toast('Comprobante recibido. La cuenta padre debe revisarlo antes de activar Pro.');
        status.textContent = 'Solicitud y comprobante enviados. Los beneficios Pro quedan pendientes de aprobación de la cuenta padre.';
        return;
      }
      status.textContent = 'Abriendo checkout seguro de Wompi…';
      const returnUrl = new URL('../ingreso/', location.href);
      returnUrl.searchParams.set('acceso', 'login');
      returnUrl.searchParams.set('tienda', config.slug || 'nico-the-world');
      const checkout = await postAction({
        action: 'createWompiCheckout',
        token: state.token,
        storeSlug: config.slug,
        billingCycle,
        redirectUrl: returnUrl.href
      });
      if (!checkout.checkoutUrl) throw new Error('Wompi no devolvió un enlace de checkout.');
      location.assign(checkout.checkoutUrl);
    });
  });
  $('#login-form').addEventListener('submit', async event => {
    event.preventDefault();
    $('#login-note').textContent = 'Validando…';
    try { await login($('#login-email').value, $('#login-password').value); }
    catch (error) { $('#login-note').textContent = error.message; }
  });
  $('#forgot-password').addEventListener('click', async event => {
    const email = $('#login-email');
    if (!email.reportValidity()) return;
    const button = event.currentTarget;
    button.disabled = true;
    $('#login-note').textContent = 'Enviando enlace seguro…';
    try {
      await postAction({ action: 'requestPasswordReset', email: email.value });
      $('#login-note').textContent = 'Si el correo existe, recibirás un enlace para restablecer la contraseña. Revisa también Spam.';
    } catch (error) {
      $('#login-note').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  $('#password-reset-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const password = form.elements.password.value;
    if (password !== form.elements.confirmation.value) {
      $('#password-reset-note').textContent = 'Las contraseñas no coinciden.';
      return;
    }
    await withBusy(form.querySelector('button'), async () => {
      await postAction({ action: 'updatePassword', token: recoveryToken, password });
      recoveryToken = '';
      history.replaceState(null, '', `${location.pathname}${location.search}`);
      form.reset();
      showLogin('Contraseña actualizada. Ya puedes iniciar sesión con tu correo y la nueva contraseña.');
    });
  });
  $('#onboarding-login').addEventListener('click', () => showLogin());
  document.querySelectorAll('[data-social-toggle]').forEach(toggle => {
    toggle.addEventListener('change', () => {
      const input = document.querySelector(`[data-social-url="${toggle.dataset.socialToggle}"]`);
      input.disabled = !toggle.checked;
      if (!toggle.checked) input.value = '';
    });
  });
  $('#onboarding-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type=submit],button:not([type])');
    await withBusy(button, async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      const config = {
        storeName: fields.storeName.trim(), initials: fields.initials.trim(), adminEmail: fields.adminEmail.trim(),
        password: fields.password, whatsapp: fields.whatsapp.trim(), currency: fields.currency,
        requestedPlan: fields.requestedPlan,
        taxIdType: fields.taxIdType,
        taxId: fields.taxId.trim(),
        mainAddress: fields.mainAddress.trim(),
        parentStoreSlug: new URLSearchParams(location.search).get('ecosistema') || '',
        instagramUrl: form.elements.instagramEnabled.checked ? normalizePublicLink(fields.instagramUrl || '') : null,
        facebookUrl: form.elements.facebookEnabled.checked ? normalizePublicLink(fields.facebookUrl || '') : null,
        tiktokUrl: form.elements.tiktokEnabled.checked ? normalizePublicLink(fields.tiktokUrl || '') : null,
        youtubeUrl: form.elements.youtubeEnabled.checked ? normalizePublicLink(fields.youtubeUrl || '') : null,
        logo: fields.logo.trim(), footer: fields.footer.trim(), theme: fields.theme, catalogLayout: fields.catalogLayout,
        storeLayout: fields.storeLayout, bannerTitle: fields.bannerTitle.trim(), bannerSubtitle: fields.bannerSubtitle.trim(),
        requireCustomerDetails: form.elements.requireCustomerDetails.checked,
        primaryColor: fields.primaryColor, accentColor: fields.accentColor,
        paymentProvider: fields.paymentProvider,
        paymentAccount: fields.paymentAccount.trim(),
        paymentInstructions: fields.paymentInstructions.trim(),
        paymentReceiptWhatsapp: form.elements.paymentReceiptWhatsapp.checked,
        consentAccepted: form.elements.consentAccepted.checked
      };
      for (const network of ['instagram', 'facebook', 'tiktok', 'youtube']) {
        if (form.elements[`${network}Enabled`].checked && (!fields[`${network}Url`] || !config[`${network}Url`])) {
          throw new Error(`La URL de ${network} debe comenzar por https://.`);
        }
      }
      const file = form.elements.logoFile.files[0];
      if (file) config.logoImage = await filePayload(file, 'logo');
      $('#onboarding-note').textContent = 'Guardando configuración segura…';
      const result = await postAction({ action: 'onboard', config });
      state.token = result.token;
      sessionStorage.setItem(TOKEN_KEY, state.token);
      sessionStorage.removeItem(REFRESH_TOKEN_KEY);
      if (result.refreshToken) sessionStorage.setItem(REFRESH_TOKEN_KEY, result.refreshToken);
      form.reset();
      form.elements.storeName.value = 'Mi negocio';
      form.elements.initials.value = 'NTW';
      form.elements.currency.value = 'COP';
      form.elements.theme.value = 'oscuro';
      form.elements.catalogLayout.value = 'tarjetas-ntw';
      form.elements.primaryColor.value = '#334155';
      form.elements.accentColor.value = '#C8F169';
      $('#onboarding-note').textContent = '';
      await refreshData();
      showAdmin();
      toast('Tienda creada y configurada.');
    });
  });
  $('#logout').addEventListener('click', async () => {
    try { await mutate({ action: 'logout' }); } catch (error) { console.warn('La sesión remota vencerá por tiempo.', error); }
    showLogin();
  });
  $('#refresh').addEventListener('click', () => withBusy($('#refresh'), refreshData));
  $('#pos-open-cash')?.addEventListener('click', () => {
    applyPosView('cash');
  });
  $('#toggle-private-cash').addEventListener('click', () => {
    state.privateVisible = !state.privateVisible;
    document.querySelectorAll('.private-currency').forEach(node => {
      node.dataset.originalValue = node.dataset.originalValue || node.textContent;
      node.textContent = state.privateVisible ? node.dataset.originalValue : '••••••';
    });
    $('#toggle-private-cash').textContent = state.privateVisible ? 'Ocultar cifras' : 'Mostrar cifras';
    $('#toggle-private-cash').setAttribute('aria-pressed', String(state.privateVisible));
  });
  document.querySelectorAll('[data-open-tab]').forEach(button => {
    button.addEventListener('click', () => {
      if (button.dataset.openTab === 'cash' && $('#pos-cash-view')) return applyPosView('cash');
      activeTab(button.dataset.openTab);
    });
  });
  $('#dashboard-finance-period')?.addEventListener('change', renderFinanceOverview);
  document.querySelectorAll('[data-inventory-view]').forEach(button => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-inventory-view]').forEach(item => item.classList.toggle('selected', item === button));
      document.querySelectorAll('.inventory-view').forEach(view => view.classList.remove('active'));
      const target = $(`#inventory-${button.dataset.inventoryView}-view`);
      target?.classList.add('active');
      if (button.dataset.inventoryView === 'stock') renderStockView();
    });
  });
  $('#inventory-stock-filter')?.addEventListener('change', renderStockView);
  $('#expense-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form).entries());
    await withBusy(form.querySelector('button[type=submit]'), async () => {
      await mutate({ action: 'saveExpense', expense: {
        id: fields.id || '',
        category: fields.category,
        amount: Number(fields.amount),
        date: fields.date,
        method: fields.method,
        vendor: fields.vendor,
        note: fields.note
      } });
      form.reset();
      form.elements.date.value = calendarDate(new Date());
      await refreshData();
      $('#expense-status').textContent = 'Gasto guardado.';
      toast('Gasto registrado.');
    });
  });
  $('#new-expense')?.addEventListener('click', () => {
    $('#expense-form')?.reset();
    if ($('#expense-form')?.elements.date) $('#expense-form').elements.date.value = calendarDate(new Date());
    activeTab('finances');
  });
  $('#reset-expense')?.addEventListener('click', () => {
    $('#expense-form').reset();
    $('#expense-form').elements.date.value = calendarDate(new Date());
  });
  $('#expense-rows')?.addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit-expense]');
    const remove = event.target.closest('[data-delete-expense]');
    const expense = currentData().expenses.find(item => item.id === (edit?.dataset.editExpense || remove?.dataset.deleteExpense));
    if (!expense) return;
    if (edit) {
      const form = $('#expense-form');
      form.elements.id.value = expense.id;
      form.elements.category.value = expense.category;
      form.elements.amount.value = String(expense.amount);
      form.elements.date.value = expense.date;
      form.elements.method.value = expense.method;
      form.elements.vendor.value = expense.vendor;
      form.elements.note.value = expense.note;
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (remove && confirm('¿Eliminar este gasto?')) {
      await withBusy(remove, async () => {
        await mutate({ action: 'deleteExpense', id: expense.id });
        await refreshData();
        toast('Gasto eliminado.');
      });
    }
  });
  $('#purchase-form')?.addEventListener('input', updatePurchasePreview);
  $('#purchase-form')?.addEventListener('change', updatePurchasePreview);
  $('#purchase-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form).entries());
    const cashOutflow = form.elements.cashOutflow.checked;
    if (form.elements.recordExpense.checked && fields.paymentMethod === 'Efectivo' && !cashOutflow) {
      $('#purchase-status').textContent = 'Para un gasto pagado en efectivo, registra la salida en una caja abierta.';
      return toast('Marca “Registrar salida de caja” para el pago en efectivo.');
    }
    if (cashOutflow && !state.cashSessionId) {
      $('#purchase-status').textContent = 'Abre una caja antes de registrar una salida de efectivo.';
      return toast('Abre una caja antes de registrar la salida.');
    }
    if (cashOutflow) {
      const session = (currentData().cashSessions || []).find(row => row.id === state.cashSessionId);
      if (session?.locationId && session.locationId !== fields.locationId) {
        $('#purchase-status').textContent = 'La caja abierta debe pertenecer a la misma sede del ingreso.';
        return toast('Selecciona la sede de la caja abierta para esta compra.');
      }
    }
    if (cashOutflow && !form.elements.recordExpense.checked) {
      $('#purchase-status').textContent = 'La salida de caja requiere registrar también el gasto de compra.';
      return toast('Activa “Registrar compra en Finanzas” para descontar caja.');
    }
    await withBusy(form.querySelector('button[type=submit]'), async () => {
      await mutate({ action: 'recordStorePurchase', purchase: {
        sku: fields.sku,
        packCount: Number(fields.packCount),
        unitsPerPack: Number(fields.unitsPerPack),
        totalCost: Number(fields.totalCost),
        supplier: fields.supplier,
        affectStock: form.elements.affectStock.checked,
        recordExpense: form.elements.recordExpense.checked,
        cashOutflow,
        cashSessionId: cashOutflow ? state.cashSessionId : null,
        locationId: fields.locationId,
        paymentMethod: fields.paymentMethod
      } });
      form.reset();
      form.elements.packCount.value = '1';
      form.elements.affectStock.checked = true;
      form.elements.recordExpense.checked = true;
      await refreshData();
      $('#purchase-status').textContent = 'Compra registrada. Inventario, kardex, gasto y caja se actualizaron según las opciones elegidas.';
      toast('Compra registrada.');
    });
  });
  $('#inventory-stock-rows')?.addEventListener('click', async event => {
    const adjust = event.target.closest('[data-adjust-stock]');
    if (!adjust) return;
    const product = currentData().products.find(item => item.sku === adjust.dataset.adjustStock);
    if (!product) return;
    const locations = (currentData().locations || []).filter(location => location.active);
    if (!locations.length) return toast('Esta tienda no tiene sedes activas.');
    const choices = locations.map((location, index) => `${index + 1}. ${location.label} (${Number(currentData().locationInventory?.[location.id]?.[product.sku]) || 0})`).join('\n');
    const locationChoice = Number(prompt(`Selecciona sede para ${product.name}:\n${choices}`, '1'));
    const location = locations[locationChoice - 1];
    if (!location) return toast('Sede no válida.');
    const quantity = Number(currentData().locationInventory?.[location.id]?.[product.sku]) || 0;
    const value = prompt(`Existencias en ${location.label} para ${product.name}:`, String(quantity));
    if (value === null || value.trim() === '') return;
    const stock = Number(value);
    if (!Number.isInteger(stock) || stock < 0) return toast('Ingresa una cantidad válida.');
    await withBusy(adjust, async () => {
      await mutate({ action: 'adjustLocationInventory', locationId: location.id, sku: product.sku, quantity: stock });
      await refreshData();
      toast('Stock actualizado.');
    });
  });
  $('#team-rows')?.addEventListener('change', async event => {
    const select = event.target.closest('[data-team-role]');
    if (!select) return;
    await withBusy(select, async () => {
      await mutate({ action: 'updateTeamMember', userId: select.dataset.teamRole, role: select.value });
      await refreshData();
      toast('Rol actualizado.');
    });
  });
  $('#team-rows')?.addEventListener('click', async event => {
    const button = event.target.closest('[data-remove-team-member]');
    if (!button) return;
    if (!confirm('¿Retirar a este usuario de la tienda?')) return;
    await withBusy(button, async () => {
      await mutate({ action: 'removeTeamMember', userId: button.dataset.removeTeamMember });
      await refreshData();
      toast('Miembro retirado.');
    });
  });
  $('#catalog-public-published')?.addEventListener('change', async event => {
    await withBusy(event.currentTarget, async () => {
      await mutate({ action: 'setCatalogPublication', published: event.currentTarget.checked });
      await refreshData();
      $('#catalog-public-status').textContent = event.currentTarget.checked
        ? 'Catálogo publicado.'
        : 'Catálogo pausado.';
    });
  });
  document.querySelectorAll('#allow-retail-sales, #allow-wholesale-boxes, #show-wholesale-in-storefront').forEach(input => {
    input.addEventListener('change', async () => {
      const retail = $('#allow-retail-sales').checked;
      const wholesale = $('#allow-wholesale-boxes').checked;
      const previous = currentData().config || {};
      if (!retail && !wholesale) {
        input.checked = true;
        $('#commercial-mode-status').textContent = 'Debe permanecer activa al menos una modalidad.';
        return;
      }
      $('#show-wholesale-in-storefront').disabled = !wholesale;
      await withBusy(input, async () => {
        try {
          await mutate({ action: 'saveCommercialModes', settings: {
            allowRetailSales: retail,
            allowWholesaleBoxes: wholesale,
            showWholesaleInStorefront: wholesale && $('#show-wholesale-in-storefront').checked
          } });
        } catch (error) {
          $('#allow-retail-sales').checked = previous.allowRetailSales !== false;
          $('#allow-wholesale-boxes').checked = previous.allowWholesaleBoxes !== false;
          $('#show-wholesale-in-storefront').checked = previous.showWholesaleInStorefront !== false;
          $('#show-wholesale-in-storefront').disabled = previous.allowWholesaleBoxes === false;
          $('#commercial-mode-status').textContent = error.message;
          throw error;
        }
        await refreshData();
        $('#commercial-mode-status').textContent = 'Modalidades comerciales guardadas.';
      });
    });
  });
  $('#receipt-settings-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget).entries());
    await withBusy(event.currentTarget.querySelector('button[type=submit]'), async () => {
      await mutate({ action: 'saveReceiptSettings', settings: {
        header: String(fields.header || '').trim(),
        footer: String(fields.footer || '').trim(),
        whatsapp: String(fields.whatsapp || '').replace(/\D/g, ''),
        includeTax: event.currentTarget.elements.includeTax.checked,
        paperWidth: ['58', '80'].includes(fields.paperWidth) ? fields.paperWidth : 'A4'
      } });
      await refreshData();
      $('#receipt-settings-status').textContent = 'Configuración de recibo guardada.';
      toast('Recibo actualizado.');
    });
  });
  document.querySelectorAll('[data-export-report]').forEach(button => {
    button.addEventListener('click', () => exportAdminReport(button.dataset.exportReport));
  });
  $('#cash-open').addEventListener('click', async () => {
    await withBusy($('#cash-open'), async () => {
      if (!state.selectedLocationId) throw new Error('Selecciona una sede activa para abrir caja.');
      await mutate({ action: 'openCash', openingCash: Number($('#cash-opening').value) || 0, locationId: state.selectedLocationId });
      await refreshData();
      toast('Caja abierta.');
    });
  });
  $('#cash-movement-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type="submit"]'), async () => {
      if (!state.cashSessionId) throw new Error('Abre una caja antes de registrar una entrada o salida.');
      const request = {
        cashSessionId: state.cashSessionId,
        locationId: state.selectedLocationId,
        type: form.elements.type.value,
        amount: Number(form.elements.amount.value),
        reason: String(form.elements.reason.value || '').trim()
      };
      if (!['entrada', 'salida'].includes(request.type)
        || !Number.isFinite(request.amount) || request.amount <= 0
        || !request.reason || request.reason.length > 300) {
        throw new Error('Ingresa un tipo, monto mayor que cero y motivo de hasta 300 caracteres.');
      }

      const storageKey = `ntw-cash-movement-pending:${request.cashSessionId}`;
      const stored = sessionStorage.getItem(storageKey);
      let pending;
      if (stored) {
        try { pending = JSON.parse(stored); } catch {
          throw new Error('No se pudo leer el intento pendiente. Revisa el historial antes de limpiar ese intento.');
        }
        if (pending.cashSessionId !== request.cashSessionId
          || pending.locationId !== request.locationId
          || pending.type !== request.type
          || Number(pending.amount) !== request.amount
          || pending.reason !== request.reason) {
          throw new Error('Hay un intento pendiente con otros datos. Revisa el historial antes de cambiarlo.');
        }
      } else {
        pending = { ...request, idempotencyKey: crypto.randomUUID() };
        sessionStorage.setItem(storageKey, JSON.stringify(pending));
      }

      await mutate({ action: 'registerCashMovement', ...pending });
      sessionStorage.removeItem(storageKey);
      form.reset();
      $('#cash-movement-clear-pending').hidden = true;
      await refreshData();
      $('#cash-movement-status').textContent = 'Movimiento registrado y asociado a esta caja.';
      toast('Movimiento de caja registrado.');
    });
  });
  $('#cash-movement-clear-pending')?.addEventListener('click', () => {
    if (!state.cashSessionId) return;
    if (!confirm('Solo continúa si revisaste el historial y confirmaste que el movimiento pendiente no quedó registrado. Esto limpia la clave local; no elimina movimientos existentes.')) return;
    sessionStorage.removeItem(`ntw-cash-movement-pending:${state.cashSessionId}`);
    $('#cash-movement-form').reset();
    renderCashSession();
  });
  $('#cash-close').addEventListener('click', async () => {
    await withBusy($('#cash-close'), async () => {
      const expected = expectedCashForSession(state.cashSessionId);
      await mutate({
        action: 'closeCash',
        cashSessionId: state.cashSessionId,
        closingCash: Number($('#cash-closing').value) || 0,
        expectedCash: expected
      });
      await refreshData();
      toast('Caja cerrada.');
    });
  });
  $('#cash-closing').addEventListener('input', () => {
    const expected = state.cashSessionId ? expectedCashForSession(state.cashSessionId) : 0;
    $('#cash-difference').textContent = money((Number($('#cash-closing').value) || 0) - expected);
  });
  $('#location-transfer-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type=submit]'), async () => {
      const sourceLocationId = form.elements.sourceLocation.value;
      const destinationLocationId = form.elements.destinationLocation.value;
      if (!sourceLocationId || !destinationLocationId || sourceLocationId === destinationLocationId) {
        throw new Error('Selecciona dos sedes activas diferentes.');
      }
      await mutate({
        action: 'requestLocationTransfer', sourceLocationId, destinationLocationId,
        items: [{ sku: form.elements.sku.value, quantity: Number(form.elements.quantity.value) }],
        note: form.elements.note.value.trim()
      });
      form.reset();
      await refreshData();
      toast('Solicitud creada. La salida se registra cuando un administrador la apruebe.');
    });
  });
  $('#location-transfer-rows')?.addEventListener('click', async event => {
    const approve = event.target.closest('[data-approve-transfer]');
    const receive = event.target.closest('[data-receive-transfer]');
    const button = approve || receive;
    if (!button) return;
    await withBusy(button, async () => {
      await mutate({
        action: approve ? 'approveLocationTransfer' : 'receiveLocationTransfer',
        transferId: button.dataset.approveTransfer || button.dataset.receiveTransfer
      });
      await refreshData();
      toast(approve ? 'Salida registrada; traslado en tránsito.' : 'Traslado recibido y agregado al kardex de destino.');
    });
  });
  $('#upcoming-item-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type=submit]'), async () => {
      await mutate({
        action: 'saveUpcomingItem',
        item: {
          id: form.elements.id.value || null, name: form.elements.name.value.trim(),
          brand: form.elements.brand.value.trim(), category: form.elements.category.value.trim(),
          mediaType: form.elements.mediaType.value, mediaUrl: form.elements.mediaUrl.value.trim(),
          posterUrl: form.elements.posterUrl.value.trim(),
          expectedDate: form.elements.expectedDate.value || null,
          destinationLocationId: form.elements.destinationLocation.value || null,
          active: form.elements.active.checked, showInStorefront: form.elements.showInStorefront.checked
        }
      });
      form.reset();
      form.elements.active.checked = true;
      $('#upcoming-item-status').textContent = 'Guardado. Este ingreso no modifica inventario ni se puede vender.';
      await refreshData();
      toast('Próximo ingreso guardado.');
    });
  });
  $('#upcoming-item-rows')?.addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit-upcoming]');
    const remove = event.target.closest('[data-delete-upcoming]');
    const item = currentData().upcomingItems.find(row => row.id === (edit?.dataset.editUpcoming || remove?.dataset.deleteUpcoming));
    if (!item) return;
    if (edit) {
      const form = $('#upcoming-item-form');
      Object.entries({
        id: item.id, name: item.name, brand: item.brand, category: item.category,
        mediaType: item.mediaType, mediaUrl: item.mediaUrl, posterUrl: item.posterUrl, expectedDate: item.expectedDate,
        destinationLocation: item.destinationLocationId
      }).forEach(([name, value]) => { form.elements[name].value = value || ''; });
      form.elements.active.checked = item.active;
      form.elements.showInStorefront.checked = item.showInStorefront;
      form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (remove && confirm(`¿Eliminar el próximo ingreso ${item.name}?`)) {
      await withBusy(remove, async () => {
        await mutate({ action: 'deleteUpcomingItem', id: item.id });
        await refreshData();
        toast('Próximo ingreso eliminado.');
      });
    }
  });
  $('#payment-rows')?.addEventListener('change', async event => {
    const select = event.target.closest('[data-payment-status]');
    if (!select) return;
    try {
      await mutate({ action: 'setPaymentStatus', paymentId: select.dataset.paymentStatus, status: select.value });
      await refreshData();
      toast(select.value === 'conciliado' ? 'Pago conciliado.' : 'Pago anulado.');
    } catch (error) {
      toast(error.message);
      await refreshData();
    }
  });
  $('#sales-rows')?.addEventListener('change', async event => {
    const select = event.target.closest('[data-sale-fulfillment]');
    if (!select) return;
    try {
      await mutate({ action: 'updateSaleFulfillment', saleId: select.dataset.saleFulfillment, status: select.value });
      await refreshData();
      toast('Estado de despacho actualizado.');
    } catch (error) {
      toast(error.message);
      await refreshData();
    }
  });
  const onLocationChange = event => {
    state.selectedLocationId = event.target.value;
    sessionStorage.setItem('ntw-pos-location', state.selectedLocationId);
    if ($('#cash-location')) $('#cash-location').value = state.selectedLocationId;
    if ($('#pos-location')) $('#pos-location').value = state.selectedLocationId;
    if (!currentData().locationInventory?.[state.fulfillmentLocationId]) {
      state.fulfillmentLocationId = state.selectedLocationId;
      $('#pos-fulfillment-location').value = state.fulfillmentLocationId;
    }
    renderCashSession();
    renderPosProducts();
  };
  $('#cash-location')?.addEventListener('change', onLocationChange);
  $('#pos-location')?.addEventListener('change', onLocationChange);
  $('#pos-fulfillment-location')?.addEventListener('change', event => {
    state.fulfillmentLocationId = event.target.value;
    sessionStorage.setItem('ntw-pos-fulfillment-location', state.fulfillmentLocationId);
    renderPosProducts();
  });
  $('#export-store-csv').addEventListener('click', () => exportStore('csv'));
  $('#export-store-xlsx').addEventListener('click', () => exportStore('xlsx'));
  $('#inventory-search').addEventListener('input', renderInventory);
  $('#reception-add').addEventListener('click', addReceptionItem);
  $('#reception-sku').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addReceptionItem();
    }
  });
  $('#reception-cart-rows').addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-reception]');
    if (!remove) return;
    state.receptionCart.splice(Number(remove.dataset.removeReception), 1);
    renderReceptionCart();
  });
  $('#reception-clear').addEventListener('click', () => {
    state.receptionCart = [];
    renderReceptionCart();
  });
  $('#reception-confirm').addEventListener('click', async event => {
    const button = event.currentTarget;
    await withBusy(button, async () => {
      if (!state.receptionCart.length) throw new Error('Agrega productos al carrito de recepción.');
      const locationId = $('#reception-location').value;
      if (!locationId) throw new Error('Selecciona una sede activa.');
      const idempotencyKey = crypto.randomUUID();
      const receipt = await mutate({
        action: 'recordStorePurchaseBatch',
        receipt: {
          locationId,
          items: state.receptionCart.map(item => ({
            sku: item.sku,
            pack_count: item.packCount,
            units_per_pack: item.unitsPerPack,
            purchase_total: item.purchaseTotal,
            lot_code: item.lotCode,
            serials: item.serials
          })),
          supplier: $('#reception-supplier').value,
          paymentMethod: $('#reception-payment-method').value,
          affectStock: true,
          recordExpense: false,
          cashOutflow: false,
          idempotencyKey
        }
      });
      if (receipt.duplicate) throw new Error('Esta recepción ya fue registrada.');
      state.receptionCart = [];
      renderReceptionCart();
      $('#reception-status').textContent = 'Recepción registrada y existencias actualizadas.';
      await refreshData();
      toast('Recepción registrada.');
    });
  });
  $('#print-barcode-labels').addEventListener('click', () => {
    state.barcodeLabelCategory = 'all';
    state.barcodeLabelQuery = '';
    state.barcodeLabelSelected.clear();
    state.barcodeLabelCopies.clear();
    $('#barcode-label-search').value = '';
    renderBarcodeLabelProducts();
    $('#barcode-label-dialog').showModal();
  });
  $('#barcode-label-category').addEventListener('change', event => {
    state.barcodeLabelCategory = event.currentTarget.value;
    renderBarcodeLabelProducts();
  });
  $('#barcode-label-search').addEventListener('input', event => {
    state.barcodeLabelQuery = event.currentTarget.value;
    renderBarcodeLabelProducts();
  });
  $('#barcode-label-products').addEventListener('change', event => {
    const checkbox = event.target.closest('[data-label-select]');
    if (checkbox) {
      if (checkbox.checked) state.barcodeLabelSelected.add(checkbox.dataset.labelSelect);
      else state.barcodeLabelSelected.delete(checkbox.dataset.labelSelect);
      updateBarcodeLabelStatus();
      return;
    }
    const quantity = event.target.closest('[data-label-copies]');
    if (!quantity) return;
    const copies = Number(quantity.value);
    if (!Number.isInteger(copies) || copies < 1 || copies > 200) {
      quantity.value = String(state.barcodeLabelCopies.get(quantity.dataset.labelCopies) || 1);
      return toast('Cada producto admite entre 1 y 200 copias.');
    }
    state.barcodeLabelCopies.set(quantity.dataset.labelCopies, copies);
    updateBarcodeLabelStatus();
  });
  $('#barcode-label-select-visible').addEventListener('click', () => {
    $('#barcode-label-products').querySelectorAll('[data-label-select]:not(:disabled)').forEach(checkbox => {
      state.barcodeLabelSelected.add(checkbox.dataset.labelSelect);
    });
    renderBarcodeLabelProducts();
  });
  $('#barcode-label-clear').addEventListener('click', () => {
    state.barcodeLabelSelected.clear();
    state.barcodeLabelCopies.clear();
    renderBarcodeLabelProducts();
  });
  $('#barcode-label-print').addEventListener('click', () => {
    let cleanupPrint = null;
    try {
      const products = currentData().products || [];
      const labels = [];
      for (const sku of state.barcodeLabelSelected) {
        const product = products.find(row => row.sku === sku);
        const barcode = String(product?.barcode || '').trim();
        const copies = Number(state.barcodeLabelCopies.get(sku)) || 1;
        if (!product || !isValidEan13(barcode)) throw new Error(`El producto ${sku} ya no tiene un EAN-13 válido.`);
        if (!Number.isInteger(copies) || copies < 1 || copies > 200) throw new Error(`La cantidad de etiquetas para ${sku} no es válida.`);
        if (labels.length + copies > 200) throw new Error('Imprime máximo 200 etiquetas por lote.');
        for (let index = 0; index < copies; index++) labels.push({ product, barcode });
      }
      if (!labels.length) throw new Error('Selecciona al menos un producto con EAN-13 válido.');
      const sheet = $('#barcode-print-sheet');
      sheet.innerHTML = labels.map(({ product, barcode }) =>
        `<article class="barcode-print-label"><b>${esc(product.name)}</b>${renderEan13Svg(barcode)}<span>${esc(barcode)}</span><small>${money(product.retail)}</small></article>`
      ).join('');
      $('#barcode-label-dialog').close();
      sheet.hidden = false;
      sheet.setAttribute('aria-hidden', 'false');
      document.body.dataset.printMode = 'barcode-labels';
      let cleanupTimer = 0;
      const cleanup = () => {
        delete document.body.dataset.printMode;
        sheet.hidden = true;
        sheet.setAttribute('aria-hidden', 'true');
        sheet.innerHTML = '';
        window.removeEventListener('afterprint', cleanup);
        window.clearTimeout(cleanupTimer);
      };
      cleanupPrint = cleanup;
      window.addEventListener('afterprint', cleanup, { once: true });
      cleanupTimer = window.setTimeout(cleanup, 60000);
      window.print();
    } catch (error) {
      cleanupPrint?.();
      toast(error.message);
    }
  });
  $('#new-product').addEventListener('click', () => openProduct(null));
  document.querySelectorAll('[data-close-dialog]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-open-scanner]');
    if (button) openBarcodeScanner(button.dataset.openScanner);
  });
  $('#barcode-scanner-dialog').addEventListener('close', stopBarcodeScanner);
  $('#barcode-scanner-close').addEventListener('click', () => $('#barcode-scanner-dialog').close());
  $('#barcode-manual-use').addEventListener('click', () => useScannedSku($('#barcode-manual-value').value));
  $('#barcode-manual-value').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      useScannedSku(event.currentTarget.value);
    }
  });
  $('#product-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type=submit],button:not([type])');
    await withBusy(button, async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      const imageUrl = normalizePublicLink(fields.image);
      const imageFile = form.elements.imageFile.files[0];
      if (!imageUrl && !imageFile) throw new Error('La foto del producto es obligatoria. Elige una URL pública o sube JPG/PNG/WebP.');
      const videoUrl = fields.video.trim();
      const product = {
        sku: fields.sku.trim(), name: fields.name.trim(), brand: fields.brand.trim(), category: fields.category.trim(),
        variants: fields.variants.trim(), stock: Number(fields.stock), minStock: Number(fields.minStock),
        image: imageUrl, video: videoUrl ? normalizePromotionMediaUrl(videoUrl, 'video') : '',
        description: fields.description || '', cost: Number(fields.cost), wholesale: Number(fields.wholesale),
        retail: Number(fields.retail), resale: Number(fields.resale),
        barcode: fields.barcode.trim(), puffs: Number(fields.puffs) || null,
        abvOrVolume: fields.abvOrVolume.trim(), warrantyMonths: Number(fields.warrantyMonths) || 0,
        warrantyNotes: fields.warrantyNotes.trim(), serialOrImei: fields.serialOrImei.trim(), lotCode: fields.lotCode.trim(),
        casePrice10: Number(fields.casePrice10) || 0,
        casePrice15: Number(fields.casePrice15) || 0,
        casePrice100: Number(fields.casePrice100) || 0,
        status: fields.status
      };
      if (imageFile) {
        $('#product-note').textContent = 'Subiendo imagen original a Supabase Storage…';
        product.image = await uploadImage(imageFile);
        form.elements.image.value = product.image;
        form.elements.imageFile.value = '';
        $('#product-note').textContent = 'Imagen guardada en Storage; guardando el producto…';
      }
      await mutate({ action: 'saveProduct', product });
      $('#product-dialog').close();
      await refreshData();
      toast('Producto guardado.');
    });
  });
  $('#inventory-rows').addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit-product]');
    const toggle = event.target.closest('[data-status-product]');
    const hide = event.target.closest('[data-hide-product]');
    const remove = event.target.closest('[data-delete-product]');
    if (edit) openProduct(currentData().products.find(product => product.sku === edit.dataset.editProduct));
    if (toggle) await withBusy(toggle, async () => {
      await mutate({ action: 'setStatus', sku: toggle.dataset.statusProduct, status: toggle.dataset.nextStatus });
      await refreshData();
      toast(`Estado actualizado a ${toggle.dataset.nextStatus}.`);
    });
    if (hide) await withBusy(hide, async () => {
      await mutate({ action: 'setStatus', sku: hide.dataset.hideProduct, status: hide.dataset.nextStatus });
      await refreshData();
      toast(`Estado actualizado a ${hide.dataset.nextStatus}.`);
    });
    if (remove) {
      const product = currentData().products.find(item => item.sku === remove.dataset.deleteProduct);
      if (product && confirm(`¿Eliminar ${product.name} (${product.sku})?`)) await withBusy(remove, async () => {
        await mutate({ action: 'deleteProduct', sku: product.sku });
        await refreshData();
        toast('Producto eliminado.');
      });
    }
  });
  $('#toggle-import').addEventListener('click', () => $('#import-panel').classList.toggle('hidden'));
  $('#import-file').addEventListener('change', async event => {
    try {
      const rows = await readImportFile(event.target.files[0]);
      if (rows) {
        const products = mapImportRows(rows);
        $('#import-text').dataset.parsed = JSON.stringify(products);
        $('#import-status').textContent = `${products.length} productos listos para importar.`;
      }
    } catch (error) { $('#import-status').textContent = error.message; }
  });
  $('#import-text').addEventListener('input', () => { delete $('#import-text').dataset.parsed; });
  $('#import-submit').addEventListener('click', async event => withBusy(event.currentTarget, async () => {
    let rows;
    try {
      const parsed = $('#import-text').dataset.parsed;
      rows = parsed ? JSON.parse(parsed) : mapImportRows(parseCsv($('#import-text').value));
    } catch (error) { throw new Error(`No se pudo leer el CSV: ${error.message}`); }
    if (!rows.length) throw new Error('No se encontraron filas válidas. Incluye SKU y Nombre.');
    const result = await mutate({ action: 'importProducts', products: rows });
    $('#import-status').textContent = `${result.imported} productos importados/actualizados.`;
    $('#import-text').dataset.parsed = '';
    await refreshData();
    toast('Importación completada.');
  }));
  $('#pos-add').addEventListener('click', () => {
    const enteredSku = $('#pos-sku-entry').value.trim().toLocaleUpperCase('es');
    const matched = enteredSku
      ? currentData().products.find(item => item.sku.toLocaleUpperCase('es') === enteredSku || String(item.barcode || '').toLocaleUpperCase('es') === enteredSku)
      : null;
    const sku = matched?.sku || $('#pos-product').value;
    if (!sku) return toast('Busca un producto o escanea su código.');
    addPosProduct(sku);
  });
  $('#pos-open-payment').addEventListener('click', openPosPayment);
  $('#pos-payment-close').addEventListener('click', () => $('#pos-payment-dialog').close());
  $('#pos-payment-cancel').addEventListener('click', () => $('#pos-payment-dialog').close());
  $('#pos-new-ticket').addEventListener('click', () => resetPosTicket({ confirmDiscard: true }));
  $('#pos-product-grid').addEventListener('click', event => {
    const button = event.target.closest('[data-pos-add-product]');
    if (button && !button.disabled) addPosProduct(button.dataset.posAddProduct);
  });
  $('#pos-category-filters').addEventListener('click', event => {
    const button = event.target.closest('[data-pos-category]');
    if (!button) return;
    state.posCategory = button.dataset.posCategory;
    renderPosProducts();
  });
  $('#pos-sku-entry').addEventListener('input', event => {
    const code = event.currentTarget.value.trim().toLocaleUpperCase('es');
    const product = currentData().products.find(item => (item.sku.toLocaleUpperCase('es') === code || String(item.barcode || '').toLocaleUpperCase('es') === code) && item.status === 'Activo');
    if (product && Number(currentData().locationInventory?.[state.fulfillmentLocationId]?.[product.sku]) > 0) {
      $('#pos-product').value = product.sku;
    }
    renderPosProducts();
  });
  $('#pos-sku-entry').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const query = event.currentTarget.value.trim().toLocaleLowerCase('es');
      if (!query) return toast('Escribe o escanea un código para buscar.');
      const code = query.toLocaleUpperCase('es');
      const exactMatch = currentData().products.find(product =>
        product.status === 'Activo'
        && (product.sku.toLocaleUpperCase('es') === code || String(product.barcode || '').toLocaleUpperCase('es') === code)
      );
      if (exactMatch) return addPosProduct(exactMatch.sku);
      const candidates = currentData().products.filter(product => {
        const category = String(product.category || '').trim() || 'Sin categoría';
        const searchable = `${product.name} ${product.sku} ${product.barcode || ''} ${product.brand || ''} ${category} ${product.variants || ''}`.toLocaleLowerCase('es');
        return product.status === 'Activo' && (state.posCategory === 'all' || category === state.posCategory) && searchable.includes(query);
      });
      if (candidates.length === 1) {
        addPosProduct(candidates[0].sku);
      } else {
        toast(candidates.length ? 'Hay varios resultados. Elige el producto correcto.' : 'No encontramos ese producto en el catálogo.');
      }
    }
  });
  $('#pos-lines').addEventListener('input', event => {
    const line = event.target.closest('[data-pos-index]');
    if (!line) return;
    const item = state.posItems[Number(line.dataset.posIndex)];
    if (event.target.matches('[data-pos-quantity]')) {
      const product = currentData().products.find(row => row.sku === item.sku);
      const available = Number(currentData().locationInventory?.[state.fulfillmentLocationId]?.[product?.sku]) || 0;
      item.quantity = Math.max(1, Math.min(Number(event.target.value) || 1, available));
      event.target.value = String(item.quantity);
      const unitPrice = Number($('#pos-type').value === 'Mayorista' ? product?.wholesale : product?.retail) || 0;
      line.querySelector('.pos-line-subtotal').textContent = money(unitPrice * item.quantity);
      $('#pos-cart-count').textContent = String(state.posItems.reduce((sum, row) => sum + Number(row.quantity || 0), 0));
    }
    if (event.target.matches('[data-pos-variant]')) item.variant = event.target.value;
    calculatePosTotal();
  });
  $('#pos-lines').addEventListener('change', event => {
    if (event.target.matches('[data-pos-variant]')) {
      const index = Number(event.target.closest('[data-pos-index]').dataset.posIndex);
      state.posItems[index].variant = event.target.value;
    }
  });
  $('#pos-lines').addEventListener('click', event => {
    const remove = event.target.closest('[data-pos-remove]');
    if (remove) { state.posItems.splice(Number(remove.dataset.posRemove), 1); renderPosLines(); }
    const step = event.target.closest('[data-pos-quantity-step]');
    if (step) {
      const line = step.closest('[data-pos-index]');
      const item = state.posItems[Number(line.dataset.posIndex)];
      const product = currentData().products.find(row => row.sku === item.sku);
      const available = Number(currentData().locationInventory?.[state.fulfillmentLocationId]?.[product?.sku]) || 0;
      item.quantity = Math.max(1, Math.min(available, item.quantity + Number(step.dataset.posQuantityStep)));
      renderPosLines();
    }
  });
  $('#pos-type').addEventListener('change', renderPosProducts);
  document.addEventListener('keydown', event => {
    if (!$('#tab-pos').classList.contains('active') || $('#pos-form').classList.contains('hidden')) return;
    if (['F1', 'F2', 'F3'].includes(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const target = event.target instanceof Element ? event.target : null;
      const isEditingText = target?.matches('input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]),textarea,select,[contenteditable="true"]')
        && !target.matches('#pos-sku-entry');
      if (isEditingText) return;
      if (event.key === 'F1') {
        if (!$('#pos-payment-dialog').open) $('#pos-sku-entry').focus();
      } else if (event.key === 'F2') {
        openPosPayment();
      } else {
        resetPosTicket({ confirmDiscard: true });
      }
      return;
    }
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey
      || event.target.matches('input,textarea,select,[contenteditable="true"]')) return;
    event.preventDefault();
    $('#pos-sku-entry').focus();
  });
  $('#pos-method').addEventListener('change', () => {
    const credit = $('#pos-method').value === 'Crédito';
    $('#credit-client-wrap').classList.toggle('hidden', !credit);
    const manualReview = ['Tarjeta POS', 'QR', 'Transferencia', 'Nequi', 'Bancolombia'].includes($('#pos-method').value);
    $('#payment-reference-wrap').classList.toggle('hidden', !manualReview);
    $('#payment-voucher-wrap').classList.toggle('hidden', !manualReview);
    $('#payment-provider-wrap').classList.toggle('hidden', $('#pos-method').value !== 'Tarjeta POS');
    $('#payment-review-note').textContent = manualReview
      ? 'El cobro se registra como pendiente de verificación; confirma el pago contra tu datáfono o comprobante antes de conciliar.'
      : '';
    if (credit) renderCreditSelect();
  });
  $('#pos-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter || $('#pos-submit');
    await withBusy(button, async () => {
      if (!state.posItems.length) {
        playPosTone(200, 0.2);
        throw new Error('Agrega por lo menos un producto.');
      }
      const paymentMethod = $('#pos-method').value;
      const manualReview = ['Tarjeta POS', 'QR', 'Transferencia', 'Nequi', 'Bancolombia'].includes(paymentMethod);
      const voucherFile = $('#payment-voucher').files?.[0] || null;
      const paymentReference = $('#payment-reference').value.trim();
      if (manualReview && !paymentReference) throw new Error('Ingresa la referencia o autorización del pago.');
      if (manualReview && !voucherFile) throw new Error('Adjunta el comprobante de pago.');
      const storeId = currentData().config?.storeId || '';
      const intentId = manualReview ? crypto.randomUUID() : '';
      let voucherUpload = null;
      if (manualReview) {
        voucherUpload = await uploadPrivatePaymentVoucher({
          token: state.token,
          storeId,
          intentId,
          file: voucherFile,
          reference: paymentReference
        });
      }
      const request = {
        action: 'sale', saleType: $('#pos-type').value, paymentMethod,
        customer: $('#pos-customer').value.trim() || 'Venta mostrador', phone: $('#pos-phone').value.trim(),
        observation: $('#pos-sale-note').value.trim(),
        clientId: paymentMethod === 'Crédito' ? $('#credit-client').value : '',
        items: state.posItems,
        cashSessionId: state.cashSessionId,
        locationId: state.selectedLocationId,
        fulfillmentLocationId: state.fulfillmentLocationId,
        paymentReference,
        providerProfile: $('#payment-provider-profile').value,
        voucherUrl: voucherUpload ? `https://private.local/payment-vouchers/${encodeURIComponent(voucherUpload.path)}` : ''
      };
      if (!state.cashSessionId) throw new Error('Abre la caja antes de registrar una venta.');
      const sale = await mutate(request);
      playPosTone(1200, 0.3);
      if (voucherUpload?.id && sale.saleUuid) {
        await bindPrivatePaymentVoucher({ token: state.token, voucherId: voucherUpload.id, saleId: sale.saleUuid });
      }
      const receiptItems = request.items.map(item => {
        const product = currentData().products.find(row => row.sku === item.sku);
        const unitPrice = Number(request.saleType === 'Mayorista' ? product?.wholesale : product?.retail) || 0;
        return {
          ...item,
          name: product?.name || item.sku,
          packLabel: 'Unidad',
          unitPrice,
          subtotal: unitPrice * Number(item.quantity || 0),
          warrantyMonthsSnapshot: Number(product?.warrantyMonths) || 0,
          warrantyNotesSnapshot: product?.warrantyNotes || ''
        };
      });
      const receipt = {
        ...sale, id: sale.saleId || sale.id, customer: sale.customer || request.customer,
        phone: sale.phone || request.phone, observation: request.observation,
        observationPersisted: sale.observationPersisted,
        products: receiptItems, total: sale.total, profit: sale.profit
      };
      $('#receipt').innerHTML = receiptMarkup(receipt);
      $('#receipt').classList.remove('hidden');
      $('#receipt').onclick = async click => {
        if (click.target.closest('#receipt-whatsapp')) sendReceipt(receipt);
        if (click.target.closest('#receipt-print')) {
          document.body.dataset.receiptPaperWidth = currentData().config.receiptSettings?.paperWidth || 'A4';
          window.print();
        }
        if (click.target.closest('#receipt-bridge-print')) {
          document.body.dataset.receiptPaperWidth = currentData().config.receiptSettings?.paperWidth || 'A4';
          try {
            await tryPrintViaLocalBridge(receipt);
            toast('Recibo enviado al puente local.');
          } catch (error) {
            if (error.safeFallback === true) {
              console.warn('Puente local no disponible; se abrirá la impresión web.', error);
              toast(`${error.message} Se abrirá la impresión web.`);
              window.print();
            } else {
              console.error('No se confirmó el resultado de impresión; se evita imprimir un duplicado automáticamente.', error);
              toast(`${error.message} Verifica la impresora antes de reintentar para evitar duplicados.`);
            }
          }
        }
        if (click.target.closest('#receipt-open-drawer')) {
          if (!confirm('¿Enviar al puente local la orden para abrir el cajón monedero?')) return;
          try {
            await requestLocalCashDrawer();
            toast('Orden de apertura enviada al puente local.');
          } catch (error) {
            toast(error.message);
          }
        }
      };
      resetPosTicket({ hideReceipt: false });
      await refreshData();
      toast(receipt.observation && receipt.observationPersisted === false
        ? `Venta ${receipt.id} registrada. Falta aplicar la migración SQL para guardar la observación.`
        : `Venta ${receipt.id} registrada.`);
    });
  });
  $('#new-client').addEventListener('click', () => { $('#client-form').reset(); $('#client-dialog').showModal(); });
  $('#client-form').addEventListener('submit', async event => {
    event.preventDefault();
    await withBusy(event.currentTarget.querySelector('button[type=submit],button:not([type])'), async () => {
      const client = Object.fromEntries(new FormData(event.currentTarget).entries());
      client.limit = Number(client.limit);
      await mutate({ action: 'saveClient', client });
      $('#client-dialog').close();
      await refreshData();
      toast('Cliente guardado.');
    });
  });
  $('#credit-rows').addEventListener('click', async event => {
    const payment = event.target.closest('[data-payment]');
    const remind = event.target.closest('[data-remind]');
    const client = currentData().clients.find(item => item.id === (payment?.dataset.payment || remind?.dataset.remind));
    if (!client) return;
    if (payment) {
      const amount = Number(prompt(`Saldo pendiente: ${money(client.balance)}\nMonto del abono:`));
      if (!amount) return;
      const method = prompt('Método: Efectivo, Nequi, Bancolombia, Tarjeta POS, QR o Transferencia', 'Efectivo');
      if (!method) return;
      const normalizedMethod = ['Efectivo', 'Nequi', 'Bancolombia', 'Tarjeta POS', 'QR', 'Transferencia'].find(value => value.toLocaleLowerCase('es') === method.trim().toLocaleLowerCase('es'));
      if (!normalizedMethod) return toast('Método de abono no válido.');
      const reference = normalizedMethod === 'Efectivo' ? '' : prompt('Referencia / autorización (opcional):', '') || '';
      const voucherUrl = normalizedMethod === 'Efectivo' ? '' : prompt('Voucher HTTPS (opcional):', '') || '';
      await withBusy(payment, async () => {
        const result = await mutate({ action: 'payment', clientId: client.id, amount, method: normalizedMethod, reference, voucherUrl });
        await refreshData();
        toast(result.status === 'pendiente_verificacion'
          ? 'Abono registrado pendiente de verificación; el saldo se actualizará al conciliarlo.'
          : `Abono registrado. Saldo: ${money(result.remaining)}.`);
      });
    }
    if (remind) {
      const phone = client.phone.replace(/\D/g, '');
      if (!phone) return toast('Agrega el teléfono del cliente en su ficha.');
      const message = `Hola ${client.name}, te recordamos que tienes un saldo pendiente de ${money(client.balance)}${client.dueDate ? ` con fecha límite ${fmtDate(client.dueDate)}` : ''}. Cuando realices el pago, envíanos el comprobante. Gracias.`;
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
    }
  });
  $('#lead-rows').addEventListener('click', async event => {
    const button = event.target.closest('[data-edit-lead]');
    const lead = currentData().leads.find(item => item.id === button?.dataset.editLead);
    if (!lead) return;
    const notes = prompt(`Nota o referencia para ${lead.name}:`, lead.notes || '');
    if (notes === null) return;
    await withBusy(button, async () => {
      await mutate({ action: 'updateLeadNotes', id: lead.id, notes });
      await refreshData();
      toast('Nota del contacto actualizada.');
    });
  });
  $('#quote-rows').addEventListener('change', async event => {
    const select = event.target.closest('[data-quote-status]');
    if (!select) return;
    await withBusy(select, async () => {
      await mutate({ action: 'updateQuote', id: select.dataset.quoteStatus, status: select.value });
      await refreshData();
      toast('Estado de cotización actualizado.');
    });
  });
  $('#add-promotion-tier').addEventListener('click', () => {
    const tiers = [...$('#promotion-tiers').querySelectorAll('[data-tier-row]')].map(row => ({
      quantity: $('[data-tier-quantity]', row).value,
      label: $('[data-tier-label]', row).value,
      price: $('[data-tier-price]', row).value
    }));
    tiers.push({ label: '', price: '' });
    renderPromotionTiers(tiers);
  });
  $('#promotion-tiers').addEventListener('click', event => {
    const button = event.target.closest('[data-remove-tier]');
    if (!button) return;
    const tiers = [...$('#promotion-tiers').querySelectorAll('[data-tier-row]')].map(row => ({
      quantity: $('[data-tier-quantity]', row).value,
      label: $('[data-tier-label]', row).value,
      price: $('[data-tier-price]', row).value
    }));
    tiers.splice(Number(button.dataset.removeTier), 1);
    renderPromotionTiers(tiers);
  });
  $('#promotion-form').elements.mediaType.addEventListener('change', () => {
    syncPromotionMediaGuidance();
  });
  $('#promotion-form').elements.mediaFile.addEventListener('change', syncPromotionMediaGuidance);
  $('#promotion-form').elements.mediaUrl.addEventListener('input', syncPromotionMediaGuidance);
  $('#reset-promotion').addEventListener('click', resetPromotionForm);
  $('#promotion-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type=submit],button:not([type])');
    await withBusy(button, async () => {
      const tiers = [...$('#promotion-tiers').querySelectorAll('[data-tier-row]')].map(row => ({
        quantity: Number($('[data-tier-quantity]', row).value),
        label: $('[data-tier-label]', row).value.trim(),
        price: Number($('[data-tier-price]', row).value)
      }));
      if (!tiers.length || tiers.some(tier => !Number.isInteger(tier.quantity) || tier.quantity < 1 || tier.quantity > 500 || !Number.isFinite(tier.price) || tier.price < 0)) {
        throw new Error('Cada escala requiere unidades (1–500) y un precio total válido.');
      }
      if (tiers.length > 20) throw new Error('Una promoción admite máximo 20 escalas.');
      const fields = Object.fromEntries(new FormData(form).entries());
      let mediaUrl = fields.mediaUrl.trim();
      const mediaType = form.elements.mediaType.value;
      const mediaFile = form.elements.mediaFile.files[0];
      if (mediaFile) {
        $('#promotion-note').textContent = `Subiendo ${mediaType === 'video' ? 'video' : 'imagen'} original a Supabase Storage…`;
        const media = await promotionMediaPayload(mediaFile, mediaType);
        mediaUrl = (await mutate({ action: 'uploadPromotionMedia', media })).mediaUrl;
        form.elements.mediaUrl.value = mediaUrl;
        form.elements.mediaFile.value = '';
        $('#promotion-media-status').textContent = 'Medio cargado en Storage; guardando la promoción…';
      }
      if (!mediaUrl) throw new Error(mediaType === 'video'
        ? 'Pega un enlace HTTPS público de YouTube/Vimeo o MP4/WebM.'
        : 'Sube una imagen o pega una URL HTTPS pública.');
      mediaUrl = normalizePromotionMediaUrl(mediaUrl, mediaType);
      const startsAt = fields.startsAt ? new Date(fields.startsAt).toISOString() : null;
      const endsAt = fields.endsAt ? new Date(fields.endsAt).toISOString() : null;
      if (startsAt && endsAt && new Date(endsAt) <= new Date(startsAt)) {
        throw new Error('La fecha final debe ser posterior a la fecha de inicio.');
      }
      const product = currentData().products.find(item => item.id === fields.productId);
      const generatedText = `${fields.promoTag.trim() ? `[${fields.promoTag.trim()}] ` : ''}${fields.title.trim()}${product ? ` · ${product.name}` : ''}\n${tiers.map(tier => `• ${tier.quantity} x ${money(tier.price)}${tier.label ? ` · ${tier.label}` : ''}`).join('\n')}\n${currentData().config.slug}`;
      const promotion = {
        id: fields.id || '',
        productId: fields.productId || null,
        title: fields.title.trim(),
        promoTag: fields.promoTag.trim(),
        promoVariant: fields.promoVariant.trim(),
        mediaType,
        mediaUrl,
        priceTiers: tiers,
        whatsappCopy: fields.whatsappCopy.trim() || generatedText,
        active: form.elements.active.checked,
        startsAt,
        endsAt,
        sortOrder: Number(fields.sortOrder) || 0
      };
      await mutate({ action: 'savePromotion', promotion });
      resetPromotionForm();
      await refreshData();
      toast('Promoción guardada.');
    });
  });
  $('#promotion-list').addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit-promotion]');
    const copy = event.target.closest('[data-promotion-copy]');
    const share = event.target.closest('[data-promotion-share]');
    const remove = event.target.closest('[data-delete-promotion]');
    const promotion = currentData().promotions.find(item =>
      item.id === (edit?.dataset.editPromotion || copy?.dataset.promotionCopy || share?.dataset.promotionShare || remove?.dataset.deletePromotion)
    );
    if (!promotion) return;
    if (edit) openPromotion(promotion);
    if (copy) {
      try {
        await navigator.clipboard.writeText(promotionText(promotion));
        toast('Texto promocional copiado.');
      } catch { toast('No se pudo copiar el texto promocional.'); }
    }
    if (share) sharePromotion(promotion);
    if (remove && confirm(`¿Borrar la promoción «${promotion.title}»?`)) await withBusy(remove, async () => {
      await mutate({ action: 'deletePromotion', id: promotion.id });
      await refreshData();
      toast('Promoción eliminada.');
    });
  });
  const productShareForm = $('#product-share-form');
  productShareForm.elements.scope.addEventListener('change', () => {
    productShareForm.elements.products.disabled = productShareForm.elements.scope.value !== 'selected';
    productShareForm.elements.message.value = '';
  });
  productShareForm.elements.media.addEventListener('change', () => {
    const media = productShareForm.elements.media.value;
    $('#product-share-status').textContent = media === 'text'
      ? 'Se compartirá únicamente el texto.'
      : `Se intentará adjuntar ${media === 'video' ? 'el video' : 'la imagen'} del primer producto; si el navegador no lo permite, se compartirá su enlace.`;
  });
  $('#generate-product-share').addEventListener('click', () => {
    try { generateProductShare(); } catch (error) {
      $('#product-share-status').textContent = error.message;
      toast(error.message);
    }
  });
  $('#copy-product-share').addEventListener('click', async () => {
    if (!productShareForm.elements.message.value.trim()) {
      try { generateProductShare(); } catch (error) { return toast(error.message); }
    }
    try {
      await navigator.clipboard.writeText(productShareForm.elements.message.value);
      toast('Texto copiado.');
    } catch (error) {
      $('#product-share-status').textContent = `No se pudo copiar: ${error.message}`;
      toast('No se pudo copiar el texto.');
    }
  });
  $('#send-product-share').addEventListener('click', async () => {
    if (!productShareForm.elements.message.value.trim()) {
      try { generateProductShare(); } catch (error) { return toast(error.message); }
    }
    try { await shareProductSelection(); } catch (error) {
      $('#product-share-status').textContent = error.message;
      toast(error.message);
    }
  });
  $('#download-product-media').addEventListener('click', () => {
    const products = selectedShareProducts();
    const mediaUrl = products.length ? productShareMedia(products[0], productShareForm.elements.media.value) : '';
    if (!mediaUrl) return toast('El producto seleccionado no tiene ese tipo de medio.');
    const link = document.createElement('a');
    link.href = mediaUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.download = '';
    link.click();
    $('#product-share-status').textContent = 'Se abrió el medio. Según el servidor, el navegador puede mostrarlo en lugar de descargarlo.';
  });
  $('#store-profile-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type=submit],button:not([type])'), async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      let logo = String(fields.logo || '').trim();
      const logoFile = form.elements.logoFile.files[0];
      if (logoFile) {
        logo = await uploadImage(logoFile, 'logo');
        form.elements.logo.value = logo;
        form.elements.logoFile.value = '';
      }
      const profile = {
        storeName: String(fields.storeName || '').trim(),
        initials: String(fields.initials || '').trim(),
        businessDescription: String(fields.businessDescription || '').trim(),
        businessAddress: String(fields.businessAddress || '').trim(),
        whatsapp: String(fields.whatsapp || '').replace(/\D/g, ''),
        logo: normalizePublicImageUrl(logo),
        instagramUrl: normalizePublicLink(fields.instagramUrl || ''),
        tiktokUrl: normalizePublicLink(fields.tiktokUrl || ''),
        facebookUrl: normalizePublicLink(fields.facebookUrl || ''),
        youtubeUrl: normalizePublicLink(fields.youtubeUrl || '')
      };
      for (const [label, raw, normalized] of [
        ['Logo', logo, profile.logo],
        ['Instagram', fields.instagramUrl, profile.instagramUrl],
        ['TikTok', fields.tiktokUrl, profile.tiktokUrl],
        ['Facebook', fields.facebookUrl, profile.facebookUrl],
        ['YouTube', fields.youtubeUrl, profile.youtubeUrl]
      ]) {
        if (String(raw || '').trim() && !normalized) throw new Error(`${label}: ingresa un enlace público HTTPS válido.`);
      }
      await mutate({ action: 'saveStoreProfile', profile });
      await refreshData();
      $('#store-profile-note').textContent = 'Perfil comercial guardado en la tienda activa.';
      toast('Perfil comercial actualizado.');
    });
  });
  $('#store-profile-form').addEventListener('input', event => {
    if (event.target.name === 'logo') $('#store-profile-form').elements.logoFile.value = '';
  });
  $('#pickup-point-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type=submit],button:not([type])'), async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      const latitude = String(fields.latitude || '').trim();
      const longitude = String(fields.longitude || '').trim();
      if ((latitude === '') !== (longitude === '')) throw new Error('Ingresa ambas coordenadas o deja las dos vacías.');
      const saved = await mutate({ action: 'savePickupPoint', point: {
        id: fields.id || '',
        label: String(fields.label || '').trim(),
        neighborhood: String(fields.neighborhood || '').trim(),
        address: String(fields.address || '').trim(),
        latitude: latitude === '' ? null : Number(latitude),
        longitude: longitude === '' ? null : Number(longitude),
        contactPhone: String(fields.contactPhone || '').trim(),
        isDefault: form.elements.isDefault.checked,
        active: form.elements.active.checked
      } });
      form.reset();
      form.elements.id.value = '';
      setPickupMapPin(null, null);
      form.elements.active.checked = true;
      await refreshData();
      $('#pickup-point-note').textContent = saved.neighborhoodSaved
        ? 'Punto de recogida guardado.'
        : 'Sede guardada; aplica 20261228123000_multisite_pos_courier_shift_hardening.sql para guardar el barrio.';
      toast('Punto de recogida actualizado.');
    });
  });
  $('#pickup-point-form').addEventListener('input', event => {
    if (event.target.name === 'latitude' || event.target.name === 'longitude') {
      const form = event.currentTarget;
      if (form.elements.latitude.value && form.elements.longitude.value) {
        setPickupMapPin(form.elements.latitude.value, form.elements.longitude.value);
      }
    }
  });
  $('#reset-pickup-point').addEventListener('click', () => {
    const form = $('#pickup-point-form');
    form.reset();
    form.elements.id.value = '';
    form.elements.latitude.value = '';
    form.elements.longitude.value = '';
    setPickupMapPin(null, null);
    form.elements.active.checked = true;
    $('#pickup-point-note').textContent = 'Nuevo punto de recogida.';
  });
  $('#pickup-map-search-button').addEventListener('click', searchPickupAddress);
  $('#pickup-map-search').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      searchPickupAddress();
    }
  });
  $('#pickup-point-rows').addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit-pickup-point]');
    const toggle = event.target.closest('[data-toggle-pickup-point]');
    const remove = event.target.closest('[data-delete-pickup-point]');
    const point = (currentData().pickupPoints || []).find(item => item.id === (edit?.dataset.editPickupPoint || toggle?.dataset.togglePickupPoint || remove?.dataset.deletePickupPoint));
    if (!point) return;
    if (edit) {
      const form = $('#pickup-point-form');
      form.elements.id.value = point.id;
      form.elements.label.value = point.label;
      form.elements.neighborhood.value = point.neighborhood || '';
      form.elements.address.value = point.address;
      form.elements.latitude.value = point.latitude ?? '';
      form.elements.longitude.value = point.longitude ?? '';
      form.elements.contactPhone.value = point.contactPhone || '';
      form.elements.isDefault.checked = point.isDefault;
      form.elements.active.checked = point.active;
      setupPickupMap().then(() => setPickupMapPin(point.latitude, point.longitude)).catch(error => {
        $('#pickup-map-status').textContent = error.message;
      });
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (remove) {
      if (!confirm(`¿Eliminar o cerrar la sede "${point.label}"? Si tiene movimientos históricos se conservará cerrada para no perder trazabilidad.`)) return;
      await withBusy(remove, async () => {
        await mutate({ action: 'deletePickupPoint', pointId: point.id });
        await refreshData();
        toast('Sede eliminada.');
      });
    } else if (toggle) {
      await withBusy(toggle, async () => {
        await mutate({ action: 'savePickupPoint', point: {
          ...point, active: !point.active, isDefault: point.isDefault && point.active === false
        } });
        await refreshData();
        toast(`Punto ${point.active ? 'pausado' : 'activado'}.`);
      });
    }
  });
  $('#apply-coverage-presets').addEventListener('click', async event => {
    const button = event.currentTarget;
    await withBusy(button, async () => {
      const point = (currentData().pickupPoints || []).find(item => item.isDefault) || (currentData().pickupPoints || []).find(item => item.active);
      const centerLat = point?.latitude ?? '';
      const centerLng = point?.longitude ?? '';
      const presets = [
        { name:'Zona restringida', referencePrice:0, coverageType:'excluded', priority:1, radiusKm:0, color:'#ef4444', excluded:true, description:'Sin cobertura. Definir polígonos o corredores excluidos por seguridad.' },
        { name:'Cobertura cercana', referencePrice:8000, coverageType:'distance', priority:400, radiusKm:3, color:'#22c55e', excluded:false, description:'Cobertura rápida desde la sede principal.' },
        { name:'Cobertura media', referencePrice:12000, coverageType:'distance', priority:300, radiusKm:8, color:'#38bdf8', excluded:false, description:'Corredores intermedios y cobertura estándar.' },
        { name:'Centro de Cali / alta congestión', referencePrice:15000, coverageType:'corridor', priority:200, radiusKm:4, color:'#f59e0b', excluded:false, description:'Tarifa fija por congestión, peatonalización y horas pico.' },
        { name:'Afueras / municipios', referencePrice:20000, coverageType:'distance', priority:100, radiusKm:25, color:'#fb7185', excluded:false, description:'Jamundí, Palmira, oeste y sectores intermunicipales.' }
      ];
      for (const preset of presets) {
        await mutate({ action:'saveDeliveryZone', zone:{
          ...preset,
          includedDistanceKm:0,
          distanceRatePerKm:0,
          centerLat,
          centerLng,
          courierAdjustment:0,
          polygonGeoJson:null,
          active:true
        } });
      }
      await refreshData();
      toast('Tarifas estándar de cobertura aplicadas.');
    });
  });
  $('#zone-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type=submit],button:not([type])'), async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      const result = await mutate({ action: 'saveDeliveryZone', zone: {
        id: fields.id || '',
        name: fields.name.trim(),
        referencePrice: Number(fields.referencePrice),
        includedDistanceKm: Number(fields.includedDistanceKm) || 0,
        distanceRatePerKm: Number(fields.distanceRatePerKm) || 0,
        coverageType: fields.coverageType,
        priority: Number(fields.priority) || 100,
        radiusKm: Number(fields.radiusKm) || 0,
        centerLat: fields.centerLat,
        centerLng: fields.centerLng,
        polygonGeoJson: fields.polygonGeoJson.trim() ? (() => {
          try { return JSON.parse(fields.polygonGeoJson); } catch { throw new Error('El polígono GeoJSON no tiene formato JSON válido.'); }
        })() : null,
        color: fields.color || '#22c55e',
        excluded: form.elements.excluded.checked,
        courierAdjustment: Number(fields.courierAdjustment) || 0,
        description: fields.description.trim(),
        active: form.elements.active.checked
      } });
      form.reset();
      form.elements.id.value = '';
      form.elements.active.checked = true;
      await refreshData();
      toast(result.distancePricingSaved === false
        ? 'Zona guardada; aplica la migración del panel para guardar tarifas por distancia.'
        : 'Zona guardada.');
    });
  });
  $('#zone-rows').addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit-zone]');
    const toggle = event.target.closest('[data-toggle-zone]');
    const zone = currentData().deliveryZones.find(item => item.id === (edit?.dataset.editZone || toggle?.dataset.toggleZone));
    if (!zone) return;
    if (edit) {
      const form = $('#zone-form');
      form.elements.id.value = zone.id;
      form.elements.name.value = zone.name;
      form.elements.referencePrice.value = zone.referencePrice;
      form.elements.includedDistanceKm.value = zone.includedDistanceKm || 0;
      form.elements.distanceRatePerKm.value = zone.distanceRatePerKm || 0;
      form.elements.coverageType.value = zone.coverageType || 'distance';
      form.elements.priority.value = zone.priority || 100;
      form.elements.radiusKm.value = zone.radiusKm || 0;
      form.elements.centerLat.value = zone.centerLat ?? '';
      form.elements.centerLng.value = zone.centerLng ?? '';
      form.elements.color.value = /^#[0-9a-f]{6}$/i.test(zone.color || '') ? zone.color : '#22c55e';
      form.elements.courierAdjustment.value = zone.courierAdjustment || 0;
      form.elements.polygonGeoJson.value = zone.polygonGeoJson ? JSON.stringify(zone.polygonGeoJson) : '';
      form.elements.excluded.checked = zone.excluded === true;
      form.elements.description.value = zone.description;
      form.elements.active.checked = zone.active;
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (toggle) await withBusy(toggle, async () => {
      await mutate({ action: 'saveDeliveryZone', zone: { ...zone, active: !zone.active } });
      await refreshData();
      toast(`Zona ${zone.active ? 'pausada' : 'activada'}.`);
    });
  });
  $('#courier-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type=submit],button:not([type])'), async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      const result = await mutate({ action: 'saveCourier', courier: {
        id: fields.id || '',
        name: fields.name.trim(),
        phone: fields.phone.trim(),
        vehicle: fields.vehicle.trim(),
        email: fields.email.trim(),
        userId: fields.userId.trim(),
        active: form.elements.active.checked,
        generateInvitation: false
      } });
      form.reset();
      form.elements.id.value = '';
      form.elements.active.checked = true;
      form.querySelector('.courier-advanced')?.removeAttribute('open');
      $('#courier-save-button').textContent = 'Guardar domiciliario';
      await refreshData();
      toast('Domiciliario guardado.');
    });
  });
  $('#courier-generate-button').addEventListener('click', async () => {
    const form = $('#courier-form');
    if (!form.reportValidity()) return;
    await withBusy($('#courier-generate-button'), async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      if (!fields.email.trim()) throw new Error('Ingresa el correo de vinculación antes de generar el link.');
      const result = await mutate({ action: 'saveCourier', courier: {
        id: fields.id || '',
        name: fields.name.trim(),
        phone: fields.phone.trim(),
        vehicle: fields.vehicle.trim(),
        email: fields.email.trim(),
        userId: fields.userId.trim(),
        active: form.elements.active.checked,
        generateInvitation: true
      } });
      if (!result.invitationToken) throw new Error('No se pudo generar el link de invitación.');
      const invitationUrl = new URL('../domicilios/', location.href);
      invitationUrl.searchParams.set('tienda', currentData().config.slug || 'nico-the-world');
      invitationUrl.searchParams.set('invite', result.invitationToken);
      form.elements.invitationLink.value = invitationUrl.href;
      const status = $('#courier-invitation-status');
      status.textContent = 'Enlace generado. Enviando correo de activación…';
      try {
        await sendCourierInvitationEmail(getToken(), {
          store_id: currentData().config.storeId,
          courier_id: result.courier.id,
          email: fields.email.trim(),
          activation_url: invitationUrl.href
        });
        status.textContent = `Correo de activación enviado a ${fields.email.trim()}.`;
        toast(status.textContent);
      } catch (error) {
        const errorCategory = error?.category || 'unknown';
        const diagnosticDetails = Array.isArray(error?.diagnostics) && error.diagnostics.length
          ? `Diagnóstico: ${error.diagnostics.map(item => {
            const identifiers = [item.code, item.name].filter(Boolean).join('/');
            return `${item.query}${identifiers ? ` (${identifiers})` : ''}`;
          }).join(', ')}.`
          : '';
        const guidance = {
          authorization: ' Verifica que tu usuario sea dueño o administrador de esta tienda.',
          database_validation: ' Revisa los registros de la Edge Function; el diagnóstico no incluye datos personales.',
          edge_connection: ' Verifica la conectividad al servicio de invitaciones.',
          email_configuration: ' Revisa la configuración del proveedor de correo de esta tienda.',
          email_delivery: ' Revisa la disponibilidad del proveedor de correo.',
          invitation_validation: ' Verifica la vigencia y los datos del enlace de invitación.'
        }[errorCategory] || '';
        const message = error instanceof Error ? error.message : 'No se pudo completar el envío de la invitación.';
        const httpStatus = Number.isInteger(error?.status) ? `(HTTP ${error.status})` : '';
        status.textContent = [message, httpStatus, diagnosticDetails, guidance.trim(), 'El enlace quedó generado y puedes copiarlo.']
          .filter(Boolean)
          .join(' ');
        toast(status.textContent);
      }
      await refreshData();
    });
  });
  $('#copy-courier-invite').addEventListener('click', async () => {
    const link = $('#courier-form').elements.invitationLink.value;
    if (!link) return toast('Guarda el domiciliario con correo para generar el link.');
    try {
      await navigator.clipboard.writeText(link);
      toast('Link de invitación copiado.');
    } catch {
      toast('No se pudo copiar; selecciona el link manualmente.');
    }
  });
  $('#courier-rows').addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit-courier]');
    const toggle = event.target.closest('[data-toggle-courier]');
    const remove = event.target.closest('[data-delete-courier]');
    const courier = currentData().couriers.find(item => item.id === (edit?.dataset.editCourier || toggle?.dataset.toggleCourier || remove?.dataset.deleteCourier));
    if (!courier) return;
    if (edit) {
      const form = $('#courier-form');
      form.elements.id.value = courier.id;
      form.elements.name.value = courier.name;
      form.elements.phone.value = courier.phone;
      form.elements.vehicle.value = courier.vehicle;
      form.elements.userId.value = courier.userId;
      form.elements.active.checked = courier.active;
      form.querySelector('.courier-advanced')?.removeAttribute('open');
      $('#courier-save-button').textContent = 'Guardar cambios';
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (toggle) await withBusy(toggle, async () => {
      await mutate({ action: 'saveCourier', courier: { ...courier, active: !courier.active } });
      await refreshData();
      toast(`Domiciliario ${courier.active ? 'pausado' : 'activado'}.`);
    });
    if (remove) {
      if (!confirm(`¿Eliminar el domiciliario «${courier.name}»? Si tiene entregas o liquidaciones, quedará pausado para conservar el historial.`)) return;
      await withBusy(remove, async () => {
        const result = await mutate({ action: 'deleteCourier', courierId: courier.id });
        await refreshData();
        toast(result.archived ? 'Domiciliario conservado como pausado por tener historial.' : 'Domiciliario eliminado sin historial asociado.');
        if (currentData().couriers.every(item => item.id !== courier.id)) {
          const form = $('#courier-form');
          form.reset();
          form.elements.id.value = '';
          form.elements.active.checked = true;
          $('#courier-save-button').textContent = 'Guardar domiciliario';
        }
      });
    }
  });
  $('#delivery-rows').addEventListener('click', async event => {
    const settlementButton = event.target.closest('[data-settle-delivery]');
    if (settlementButton) {
      const delivery = currentData().deliveries.find(item => item.id === settlementButton.dataset.settleDelivery);
      if (!delivery) return;
      const nextStatus = settlementButton.dataset.nextSettlement;
      if (nextStatus === 'settled'
        && !confirm(`¿Confirmas que la entrega ${delivery.trackingCode} ya fue pagada?`)) return;
      await withBusy(settlementButton, async () => {
        await mutate({
          action: 'setCourierDeliverySettlement',
          storeSlug: currentData().config.slug,
          deliveryId: delivery.id,
          status: nextStatus
        });
        await refreshData();
        toast(nextStatus === 'settled' ? 'Liquidación marcada como pagada.' : 'Liquidación reabierta.');
      });
      return;
    }
    const button = event.target.closest('[data-save-delivery]');
    const row = button?.closest('[data-delivery-row]');
    if (!button || !row) return;
    await withBusy(button, async () => {
      const courierId = $('[data-delivery-courier]', row).value;
      let status = $('[data-delivery-status]', row).value;
      if (courierId && status === 'pendiente') status = 'asignado';
      if (!courierId && status === 'asignado') status = 'pendiente';
      const feeValue = $('[data-delivery-fee]', row).value;
      await mutate({ action: 'updateDelivery', delivery: {
        id: button.dataset.saveDelivery,
        courierId,
        status,
        finalFee: feeValue
      } });
      await refreshData();
      toast('Pedido actualizado.');
    });
  });
  $('#delivery-rows').addEventListener('change', async event => {
    const select = event.target.closest('[data-delivery-payment-status]');
    if (!select) return;
    await withBusy(select, async () => {
      await mutate({
        action: 'setDeliveryPaymentStatus',
        deliveryId: select.closest('[data-delivery-row]').dataset.deliveryRow,
        paymentStatus: select.value
      });
      await refreshData();
      toast('Estado de pago actualizado.');
    });
  });
  $('#supplier-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type=submit],button:not([type])'), async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      await mutate({ action: 'saveSupplier', supplier: {
        id: fields.id || '',
        name: fields.name.trim(),
        contactName: fields.contactName.trim(),
        phone: fields.phone.trim(),
        email: fields.email.trim(),
        notes: fields.notes.trim(),
        active: form.elements.active.checked
      } });
      resetSupplierForm();
      await refreshData();
      toast('Proveedor guardado para esta tienda.');
    });
  });
  $('#reset-supplier').addEventListener('click', resetSupplierForm);
  $('#supplier-rows').addEventListener('click', async event => {
    const editButton = event.target.closest('[data-edit-supplier]');
    const deleteButton = event.target.closest('[data-delete-supplier]');
    const supplier = currentData().suppliers.find(item => item.id === (editButton?.dataset.editSupplier || deleteButton?.dataset.deleteSupplier));
    if (!supplier) return;
    if (editButton) {
      const form = $('#supplier-form');
      form.elements.id.value = supplier.id;
      form.elements.name.value = supplier.name;
      form.elements.contactName.value = supplier.contactName;
      form.elements.phone.value = supplier.phone;
      form.elements.email.value = supplier.email;
      form.elements.notes.value = supplier.notes;
      form.elements.active.checked = supplier.active;
      form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (deleteButton && confirm(`¿Eliminar el proveedor «${supplier.name}» de esta tienda?`)) {
      await withBusy(deleteButton, async () => {
        await mutate({ action: 'deleteSupplier', id: supplier.id });
        await refreshData();
        toast('Proveedor eliminado.');
      });
    }
  });
  $('#supplier-mapping-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type=submit],button:not([type])'), async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      await mutate({
        action: 'saveSupplierProductMapping',
        mapping: {
          buyerSku: fields.buyerSku,
          source: 'parent_supplier_stock',
          supplierStoreId: fields.supplierStoreId,
          supplierSku: fields.supplierSku.trim(),
          surcharge: Number(fields.surcharge),
          active: form.elements.active.checked
        }
      });
      resetSupplierMappingForm();
      await refreshData();
      toast('Mapeo de proveedor guardado.');
    });
  });
  $('#reset-supplier-mapping').addEventListener('click', resetSupplierMappingForm);
  $('#supplier-mapping-rows').addEventListener('click', event => {
    const button = event.target.closest('[data-edit-supplier-mapping]');
    if (!button) return;
    const mapping = (currentData().supplierMappings || []).find(item => item.id === button.dataset.editSupplierMapping);
    if (!mapping) return;
    const product = (currentData().products || []).find(item => item.id === mapping.buyerProductId);
    const form = $('#supplier-mapping-form');
    form.elements.buyerSku.value = product?.sku || '';
    form.elements.supplierStoreId.value = mapping.supplierStoreId || '';
    form.elements.supplierSku.value = mapping.supplierSku;
    form.elements.surcharge.value = String(mapping.surcharge);
    form.elements.active.checked = mapping.active;
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('#supplier-quote-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    await withBusy(form.querySelector('button[type=submit],button:not([type])'), async () => {
      const fields = Object.fromEntries(new FormData(form).entries());
      const quote = await mutate({
        action: 'createSupplierSourcingQuote',
        quote: {
          mappingId: fields.mappingId,
          quantity: Number(fields.quantity),
          saleType: fields.saleType,
          variant: fields.variant.trim() || 'Estándar',
          customerName: fields.customerName.trim(),
          customerPhone: fields.customerPhone.trim()
        }
      });
      if (!quote?.quoteNumber) throw new Error('Supabase no confirmó la cotización del proveedor.');
      await refreshData();
      toast(`Cotización ${quote.quoteNumber} creada · ${money(quote.total)} · existencia sin reservar.`);
    });
  });
  $('#supplier-quote-rows').addEventListener('click', event => {
    const button = event.target.closest('[data-share-supplier-quote]');
    if (!button) return;
    const quote = (currentData().quotes || []).find(item => item.id === button.dataset.shareSupplierQuote);
    if (!quote) return;
    const phone = quote.customerPhone.replace(/\D/g, '');
    const url = `https://wa.me/${phone}?text=${encodeURIComponent(supplierQuoteShareText(quote))}`;
    const opened = window.open(url, '_blank', 'noopener,noreferrer');
    if (!opened) toast('El navegador bloqueó WhatsApp; permite ventanas emergentes para compartir la cotización.');
  });
  document.querySelectorAll('[data-delivery-view]').forEach(button =>
    button.addEventListener('click', () => setDeliveryView(button.dataset.deliveryView))
  );
  $('#movement-filter').addEventListener('change', renderHistory);
  $('#movement-search').addEventListener('input', renderHistory);
  $('#channel-links').addEventListener('click', async event => {
    const copy = event.target.closest('[data-copy-channel]');
    const share = event.target.closest('[data-share-channel]');
    if (copy) {
      const url = copy.dataset.copyChannel === 'catalog' ? $('#catalog-url').textContent : $('#storefront-url').textContent;
      try {
        await navigator.clipboard.writeText(url);
        toast('Enlace copiado.');
      } catch {
        toast('No se pudo copiar. Selecciona y copia el enlace.');
      }
    } else if (share) shareChannel(share.dataset.shareChannel);
  });
  $('#settings-form').addEventListener('click', event => {
    const pickupLocationButton = event.target.closest('#use-pickup-location');
    if (pickupLocationButton) {
      const note = $('#pickup-capture-note');
      if (!navigator.geolocation) {
        note.textContent = 'Este navegador no ofrece geolocalización.';
        return;
      }
      pickupLocationButton.disabled = true;
      note.textContent = 'Solicitando ubicación de la tienda…';
      navigator.geolocation.getCurrentPosition(position => {
        const form = $('#settings-form');
        form.elements.pickupLatitude.value = position.coords.latitude.toFixed(7);
        form.elements.pickupLongitude.value = position.coords.longitude.toFixed(7);
        note.textContent = 'Coordenadas agregadas. Guarda la configuración para aplicarlas.';
        pickupLocationButton.disabled = false;
      }, error => {
        note.textContent = error.code === 1
          ? 'Permite el acceso a la ubicación para usar el GPS.'
          : error.code === 3 ? 'La solicitud de ubicación tardó demasiado.' : 'No se pudo determinar la ubicación.';
        pickupLocationButton.disabled = false;
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
      return;
    }
    const logoPaletteButton = event.target.closest('#apply-logo-palette');
    if (logoPaletteButton && suggestedLogoPalette) {
      try {
        applySuggestedPalette(suggestedLogoPalette, 'Paleta derivada aplicada');
      } catch (error) {
        $('#logo-palette-status').textContent = error.message;
      }
      return;
    }
    const button = event.target.closest('[data-palette]');
    if (!button) return;
    const palettes = {
      'graphite-lime': { primary: '#101820', accent: '#C8F169' },
      'black-cyan': { primary: '#080B10', accent: '#67E8F9' },
      'black-amber': { primary: '#11100D', accent: '#FBBF24' },
      'soft-blue': { primary: '#18253A', accent: '#8FB8E8' },
      'soft-magenta': { primary: '#302231', accent: '#D7A0C9' },
      'soft-red': { primary: '#3A2327', accent: '#E7A0A0' },
      'soft-smoke': { primary: '#2A3035', accent: '#D8E0E6' },
      'high-contrast': { primary: '#111111', accent: '#FFD400' }
    };
    const palette = palettes[button.dataset.palette];
    if (!palette) return;
    try {
      applySuggestedPalette(palette, `Paleta ${button.textContent.trim()} aplicada`);
    } catch (error) {
      $('#logo-palette-status').textContent = error.message;
    }
  });
  $('#settings-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    $('#settings-note').textContent = 'Guardando configuración…';
    await withBusy(form.querySelector('button[type=submit],button:not([type])'), async () => {
      const config = Object.fromEntries(new FormData(form).entries());
      delete config.wompiPublicKey;
      delete config.wompiIntegritySecret;
      delete config.wompiWebhookSecret;
      config.publicHomeContentAvailable = currentData().config?.publicHomeContentAvailable !== false;
      config.dynamicHomeContentAvailable = currentData().config?.dynamicHomeContentAvailable === true;
      config.heroImageAvailable = currentData().config?.heroImageAvailable !== false;
      config.pickupLocationAvailable = currentData().config?.pickupLocationAvailable === true;
      config.publicHomeContent = config.publicHomeContentAvailable
        ? normalizePublicHomeContent({
          features: [1, 2, 3, 4].map(index => ({
            title: config[`homeFeatureTitle${index}`],
            description: config[`homeFeatureDescription${index}`]
          })),
          ctaLabel: config.homeCtaLabel,
          ctaAction: config.homeCtaAction,
          sections: config.dynamicHomeContentAvailable
            ? {
              showUpcoming: form.elements.showUpcoming.checked,
              upcomingSkus: [...form.elements.upcomingSkus.selectedOptions].map(option => option.value),
              showFeatured: form.elements.showFeatured.checked,
              featuredSkus: [...form.elements.featuredSkus.selectedOptions].map(option => option.value),
              showPromotions: form.elements.showPromotions.checked
            }
            : currentData().config?.publicHomeContent?.sections,
          canvaCatalogUrl: config.dynamicHomeContentAvailable
            ? normalizeCanvaCatalogUrl(config.canvaCatalogUrl, config.canvaCatalogMode)
            : currentData().config?.publicHomeContent?.canvaCatalogUrl,
          canvaCatalogMode: config.dynamicHomeContentAvailable
            ? config.canvaCatalogMode
            : currentData().config?.publicHomeContent?.canvaCatalogMode
        })
        : normalizePublicHomeContent(currentData().config?.publicHomeContent);
      [1, 2, 3, 4].forEach(index => {
        delete config[`homeFeatureTitle${index}`];
        delete config[`homeFeatureDescription${index}`];
      });
      delete config.homeCtaLabel;
      delete config.homeCtaAction;
      delete config.showUpcoming;
      delete config.upcomingSkus;
      delete config.showFeatured;
      delete config.featuredSkus;
      delete config.showPromotions;
      delete config.canvaCatalogUrl;
      delete config.canvaCatalogMode;
      delete config.paletteSourceFile;
      config.dynamicHomeContentAvailable = currentData().config?.dynamicHomeContentAvailable === true;
      const rawHeroImageUrl = config.heroImageAvailable
        ? String(config.heroImageUrl || '').trim()
        : currentData().config?.heroImageUrl || '';
      config.heroMediaType = config.heroImageAvailable
        ? form.elements.heroMediaType.value
        : currentData().config?.heroMediaType || getHeroMediaType(rawHeroImageUrl);
      config.heroImageUrl = rawHeroImageUrl ? normalizeHeroMediaUrl(rawHeroImageUrl, config.heroMediaType) : '';
      if (!config.heroImageUrl) config.heroMediaType = 'image';
      config.initials = config.initials.trim() || 'NTW';
      config.bannerTitle = config.bannerTitle.trim() || 'Tu tienda, a tu estilo.';
      config.bannerSubtitle = config.bannerSubtitle.trim() || 'Productos seleccionados, precios claros y disponibilidad actualizada.';
      config.storeLayout = config.storeLayout || 'cards';
      config.headingFont = form.elements.headingFont.value || 'sans';
      config.requireCustomerDetails = form.elements.requireCustomerDetails.checked;
      config.seasonalMode = normalizeSeasonalMode(form.elements.seasonalMode.value);
      config.seasonalPresentation = normalizeSeasonalPresentation({
        bannerUrl: normalizePublicImageUrl(String(config.bannerImageUrl || '').trim()),
        bannerMediaType: form.elements.bannerImageFile.files[0]?.type.startsWith('video/')
          ? 'video'
          : (/\.(mp4|webm)(?:[?#].*)?$/i.test(String(config.bannerImageUrl || '').trim()) ? 'video' : 'image'),
        sideUrl: normalizePublicImageUrl(String(config.sideImageUrl || '').trim()),
        sideMirror: form.elements.sideMirror.checked,
        bannerFixed: form.elements.bannerFixed.checked,
        textMode: form.elements.seasonalTextMode.value,
        text: form.elements.seasonalText.value,
        textColor: form.elements.seasonalTextColor.value,
        textStyle: form.elements.seasonalTextStyle.value,
        textBold: form.elements.seasonalTextBold.checked,
        textUnderline: form.elements.seasonalTextUnderline.checked,
        overlayOpacity: Number(form.elements.seasonalOverlayOpacity.value)
      });
      config.paymentAccount = String(config.paymentAccount || '').trim();
      config.paymentInstructions = String(config.paymentInstructions || '').trim().slice(0, 500);
      config.paymentQrUrl = String(config.paymentQrUrl || '').trim();
      config.paymentLink = String(config.paymentLink || '').trim();
      config.paymentManualEnabled = form.elements.paymentManualEnabled.checked;
      config.paymentReceiptWhatsapp = form.elements.paymentReceiptWhatsapp.checked;
      config.paymentFeePercent = Number(config.paymentFeePercent || 0);
      config.paymentFeeFixedCop = Number(config.paymentFeeFixedCop || 0);
      if (!Number.isFinite(config.paymentFeePercent) || config.paymentFeePercent < 0 || config.paymentFeePercent > 20
        || !Number.isFinite(config.paymentFeeFixedCop) || config.paymentFeeFixedCop < 0 || config.paymentFeeFixedCop > 100000) {
        throw new Error('La comisión estimada debe estar entre 0 y 20% y el valor fijo entre $0 y $100.000 COP.');
      }
      if (config.paymentQrUrl && !/^https:\/\//i.test(config.paymentQrUrl)) {
        throw new Error('La URL de la imagen QR debe comenzar por https://.');
      }
      if (config.paymentLink && !normalizePublicLink(config.paymentLink)) {
        throw new Error('El enlace de Bold debe comenzar por https://.');
      }
      if (currentData().config?.plan !== 'pro' && currentData().config?.masterAccount !== true) {
        config.headingFont = currentData().config.headingFont || 'sans';
        config.textureUrl = currentData().config.textureUrl || '';
      }
      config.textureUrl = normalizePublicImageUrl(String(config.textureUrl || '').trim());
      const rawInstagramUrl = String(config.instagramUrl || '').trim();
      const rawTiktokUrl = String(config.tiktokUrl || '').trim();
      const rawFacebookUrl = String(config.facebookUrl || '').trim();
      const rawYoutubeUrl = String(config.youtubeUrl || '').trim();
      config.instagramUrl = normalizePublicLink(rawInstagramUrl);
      config.tiktokUrl = normalizePublicLink(rawTiktokUrl);
      config.facebookUrl = normalizePublicLink(rawFacebookUrl);
      config.youtubeUrl = normalizePublicLink(rawYoutubeUrl);
      if (rawInstagramUrl && !config.instagramUrl) throw new Error('La URL de Instagram debe comenzar por https://.');
      if (rawTiktokUrl && !config.tiktokUrl) throw new Error('La URL de TikTok debe comenzar por https://.');
      if (rawFacebookUrl && !config.facebookUrl) throw new Error('La URL de Facebook debe comenzar por https://.');
      if (rawYoutubeUrl && !config.youtubeUrl) throw new Error('La URL de YouTube debe comenzar por https://.');
      const logoFile = form.elements.logoFile.files[0];
      const textureFile = form.elements.textureFile.files[0];
      const heroImageFile = form.elements.heroImageFile.files[0];
      const bannerImageFile = form.elements.bannerImageFile.files[0];
      const sideImageFile = form.elements.sideImageFile.files[0];
      delete config.logoFile;
      delete config.textureFile;
      delete config.heroImageFile;
      delete config.bannerImageFile;
      delete config.sideImageFile;
      if (logoFile) {
        $('#settings-note').textContent = 'Subiendo logo original a Storage…';
        config.logo = await uploadImage(logoFile, 'logo');
        form.elements.logo.value = config.logo;
        form.elements.logoFile.value = '';
      }
      if (textureFile) {
        $('#settings-note').textContent = 'Subiendo textura original a Storage…';
        config.textureUrl = await uploadImage(textureFile, 'texture');
        form.elements.textureUrl.value = config.textureUrl;
        form.elements.textureFile.value = '';
      }
      if (heroImageFile) {
        config.heroMediaType = heroImageFile.type.startsWith('video/') ? 'video' : 'image';
        $('#hero-image-settings-status').textContent = 'Subiendo medio original a Storage…';
        $('#settings-note').textContent = 'Subiendo medio de portada…';
        config.heroImageUrl = await uploadImage(heroImageFile, 'hero');
        form.elements.heroImageUrl.value = config.heroImageUrl;
        form.elements.heroMediaType.value = config.heroMediaType;
        form.elements.heroImageFile.value = '';
        $('#hero-image-settings-status').textContent = 'Medio cargado en Storage; guardando la referencia de portada…';
      }
      if (bannerImageFile) {
        $('#settings-note').textContent = 'Subiendo banner estacional a Storage…';
        config.seasonalPresentation.bannerUrl = await uploadImage(bannerImageFile, 'season-banner');
        config.seasonalPresentation.bannerMediaType = bannerImageFile.type.startsWith('video/') ? 'video' : 'image';
        form.elements.bannerImageUrl.value = config.seasonalPresentation.bannerUrl;
        form.elements.bannerImageFile.value = '';
      }
      if (sideImageFile) {
        $('#settings-note').textContent = 'Subiendo adorno lateral a Storage…';
        config.seasonalPresentation.sideUrl = await uploadImage(sideImageFile, 'season-side');
        form.elements.sideImageUrl.value = config.seasonalPresentation.sideUrl;
        form.elements.sideImageFile.value = '';
      }
      ['storeName', 'initials', 'adminEmail', 'whatsapp', 'logo', 'instagramUrl', 'tiktokUrl', 'facebookUrl', 'youtubeUrl', 'pickupAddress', 'pickupLatitude', 'pickupLongitude'].forEach(key => delete config[key]);
      config.pickupLocationAvailable = false;
      $('#settings-note').textContent = 'Guardando configuración y referencias de medios…';
      const saveResult = await mutate({ action: 'saveConfig', config });
      await refreshData();
      const saved = currentData().config || {};
      const verifiedFields = ['theme', 'seasonalMode', 'primaryColor', 'accentColor', 'catalogLayout', 'storeLayout', 'bannerTitle', 'bannerSubtitle', 'headingFont', 'textureUrl', 'requireCustomerDetails', 'currency', 'footer', 'paymentProvider', 'paymentAccount', 'paymentInstructions', 'paymentQrUrl', 'paymentManualEnabled', 'paymentFeePercent', 'paymentFeeFixedCop', 'paymentLink'];
      const mismatchedField = verifiedFields.find(field => String(saved[field] || '') !== String(config[field] || ''));
      const presentationMismatch = JSON.stringify(saved.seasonalPresentation || {}) !== JSON.stringify(config.seasonalPresentation || {});
      const homeContentMismatch = saveResult.publicHomeContentSaved
        && JSON.stringify({ features: saved.publicHomeContent.features, ctaLabel: saved.publicHomeContent.ctaLabel, ctaAction: saved.publicHomeContent.ctaAction })
          !== JSON.stringify({ features: config.publicHomeContent.features, ctaLabel: config.publicHomeContent.ctaLabel, ctaAction: config.publicHomeContent.ctaAction });
      const dynamicHomeContentMismatch = saveResult.dynamicHomeContentSaved
        && JSON.stringify({
          sections: saved.publicHomeContent.sections,
          canvaCatalogUrl: saved.publicHomeContent.canvaCatalogUrl,
          canvaCatalogMode: saved.publicHomeContent.canvaCatalogMode
        }) !== JSON.stringify({
          sections: config.publicHomeContent.sections,
          canvaCatalogUrl: config.publicHomeContent.canvaCatalogUrl,
          canvaCatalogMode: config.publicHomeContent.canvaCatalogMode
        });
      const heroMediaMismatch = saveResult.heroImageSaved
        && (String(saved.heroImageUrl || '') !== String(config.heroImageUrl || '')
          || saved.heroMediaType !== config.heroMediaType);
      const paymentReceiptMismatch = saved.paymentReceiptWhatsapp !== config.paymentReceiptWhatsapp;
      if (mismatchedField || presentationMismatch || homeContentMismatch || dynamicHomeContentMismatch || heroMediaMismatch || paymentReceiptMismatch) {
        throw new Error(`Supabase no devolvió el valor guardado de «${mismatchedField || (presentationMismatch ? 'seasonalPresentation' : homeContentMismatch ? 'publicHomeContent' : dynamicHomeContentMismatch ? 'secciones dinámicas' : heroMediaMismatch ? 'heroMedia' : 'paymentReceiptWhatsapp')}». Revisa permisos y vuelve a intentarlo.`);
      }
      form.elements.logoFile.value = '';
      form.elements.textureFile.value = '';
      form.elements.heroImageFile.value = '';
      form.elements.bannerImageFile.value = '';
      form.elements.sideImageFile.value = '';
      settingsPreviewFile = null;
      if (settingsPreviewLogoUrl) URL.revokeObjectURL(settingsPreviewLogoUrl);
      settingsPreviewLogoUrl = '';
      settingsPreviewTextureFile = null;
      if (settingsPreviewTextureUrl) URL.revokeObjectURL(settingsPreviewTextureUrl);
      settingsPreviewTextureUrl = '';
      settingsPreviewHeroFile = null;
      if (settingsPreviewHeroUrl) URL.revokeObjectURL(settingsPreviewHeroUrl);
      settingsPreviewHeroUrl = '';
      settingsPreviewBannerFile = null;
      if (settingsPreviewBannerUrl) URL.revokeObjectURL(settingsPreviewBannerUrl);
      settingsPreviewBannerUrl = '';
      settingsPreviewSideFile = null;
      if (settingsPreviewSideUrl) URL.revokeObjectURL(settingsPreviewSideUrl);
      settingsPreviewSideUrl = '';
      syncSettingsPreview();
      $('#hero-image-settings-status').textContent = config.heroImageUrl
        ? `Medio de portada (${config.heroMediaType}) persistido en la tienda.`
        : 'Configuración guardada. No hay medio personalizado en la portada.';
      $('#hero-image-settings-status').classList.remove('warning');
      const pendingFeatures = [
        !saveResult.publicHomeContentSaved && 'Las tarjetas y el botón principal requieren la migración de portada.',
        !saveResult.dynamicHomeContentSaved && 'Los bloques dinámicos y Canva requieren la migración 20261226110000_store_dynamic_sections.sql.',
        !saveResult.heroImageSaved && 'La imagen de portada requiere la migración de imagen principal.'
      ].filter(Boolean);
      const savedMessage = pendingFeatures.length
        ? `Configuración guardada. ${pendingFeatures.join(' ')}`
        : 'Configuración y medios guardados correctamente.';
      $('#settings-note').textContent = savedMessage;
      toast(pendingFeatures.length ? 'Configuración guardada con elementos pendientes.' : 'Configuración guardada.');
      applySettingsPane('visual');
      const settingsHeading = $('#tab-settings .section-heading h1');
      settingsHeading?.focus({ preventScroll: true });
      settingsHeading?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
  $('#settings-form').addEventListener('input', event => {
    if (event.target.name === 'logo') formClearLogoFile($('#settings-form'));
    if (event.target.name === 'heroImageUrl') {
      const form = $('#settings-form');
      form.elements.heroImageFile.value = '';
      settingsPreviewHeroFile = null;
      if (settingsPreviewHeroUrl) URL.revokeObjectURL(settingsPreviewHeroUrl);
      settingsPreviewHeroUrl = '';
      $('#hero-image-settings-status').textContent = event.target.value.trim()
        ? 'Se usará el enlace de imagen o video indicado; la validación y persistencia se confirman al guardar.'
        : 'Elige un archivo o pega una URL HTTPS de imagen/video. El guardado no aplica recortes ni compresión.';
      $('#hero-image-settings-status').classList.remove('warning');
    }
    if (event.target.name === 'bannerImageUrl') {
      const form = $('#settings-form');
      form.elements.bannerImageFile.value = '';
      settingsPreviewBannerFile = null;
      if (settingsPreviewBannerUrl) URL.revokeObjectURL(settingsPreviewBannerUrl);
      settingsPreviewBannerUrl = '';
    }
    if (event.target.name === 'seasonalOverlayOpacity') {
      $('#seasonal-overlay-value').textContent = `${event.target.value}%`;
    }
    if (event.target.name === 'bannerImageFile' && event.target.files[0]) {
      $('#settings-form').elements.bannerImageUrl.value = '';
    }
    if (event.target.name === 'sideImageUrl') {
      const form = $('#settings-form');
      form.elements.sideImageFile.value = '';
      settingsPreviewSideFile = null;
      if (settingsPreviewSideUrl) URL.revokeObjectURL(settingsPreviewSideUrl);
      settingsPreviewSideUrl = '';
    }
    syncSettingsPreview();
  });
  $('#settings-form').addEventListener('change', event => {
    if (event.target.name === 'heroImageFile' && event.target.files[0]) {
      event.currentTarget.elements.heroMediaType.value = event.target.files[0].type.startsWith('video/') ? 'video' : 'image';
      void inspectHeroMediaResolution(event.target.files[0]);
    }
    syncSettingsPreview();
  });
  $('#settings-form').elements.paletteSourceFile.addEventListener('change', async event => {
    const file = event.currentTarget.files[0];
    suggestedLogoPalette = null;
    $('#apply-logo-palette').disabled = true;
    if (!file) {
      $('#logo-palette-status').textContent = 'Elige un logo o fondo para sugerir colores derivados.';
      return;
    }
    $('#logo-palette-status').textContent = `Analizando ${file.name} localmente…`;
    try {
      suggestedLogoPalette = await suggestPaletteFromLogo(file);
      $('#apply-logo-palette').disabled = false;
      $('#logo-palette-status').textContent = `Paleta suave sugerida: ${suggestedLogoPalette.primary} + ${suggestedLogoPalette.accent}; se comprobará contraste antes de aplicar.`;
    } catch (error) {
      $('#logo-palette-status').textContent = error.message;
    }
  });
  $('#sales-rows').addEventListener('click', event => {
    const button = event.target.closest('[data-receipt]');
    if (!button) return;
    const sale = currentData().sales.find(item => item.id === button.dataset.receipt);
    if (sale) sendReceipt(sale);
  });
  $('#sales-search')?.addEventListener('input', renderSalesHistory);
  const startupPromise = (async () => {
    try {
      if (recoveryToken) {
        showPasswordReset();
        return;
      }
      await startAdminSession(queryParams.get('registro') === 'negocio');
    } catch (error) {
      if (error?.category === 'authentication' && error.status === 401) {
        showLogin(error.message);
        return;
      }
      console.error('No se pudo iniciar el panel de administración.', error);
      if (state.token) showStartupError(error);
      else showLogin(error.message);
    }
  })();
  void finishCriticalLoading(startupPromise).catch(error => {
    console.error('No se pudo completar la carga crítica del panel:', error);
  });
  window.setInterval(() => {
    if (state.token && !document.hidden && $('#tab-dashboard').classList.contains('active')) {
      refreshData().catch(error => toast(error.message));
    }
  }, 60000);
}
document.addEventListener('DOMContentLoaded', init);
