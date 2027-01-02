import { applyBrandContrast, getHeroMediaType, getPromotionVideoEmbedUrl, getPromotionVideoFileUrl, getPublicData, getPublicDeliveryZones, getPublicPickupPoints, getPublicPromotions, getCustomerDeliveryOrders, updateCustomerDeliveryLocation, normalizePublicHomeContent, normalizePromotionMediaUrl, normalizePublicImageUrl, normalizePublicLink, postAction } from './api.js?v=20270104r55';
import { initAudienceUI } from './audience.js?v=20261231r51';
import { applySeasonalPresentation, getActivePromotions, getSeasonalExperience } from './seasonal.js?v=20261228r9';

const $ = selector => document.querySelector(selector);
let cart = {};
let orderAuthorization = { allowed: false, authenticated: false, isRoot: false, buyerStoreId: '' };
let audienceUI = null;
let customerProfile = { name: '', phone: '' };
let pendingQuote = false;
let pendingPromotion = null;
let lastQuoteText = '';
let pendingStorePaymentTrackingCode = '';
let quoteReference = '';
let products = [];
let promotions = [];
let upcomingItems = [];
let deliveryZones = [];
let pickupPoints = [];
let customerLocation = null;
let aboutMap;
let customerMap;
let customerLocationMarker;
const customerLocationWatches = new Map();
const customerLocationSendAt = new Map();
const customerLocationTokens = new Map();
let config = { storeId: '', slug: 'nico-the-world', storeName: 'Nico the World', initials: 'NTW', whatsapp: '', currency: 'COP', paymentAccount: '', paymentInstructions: '', paymentLink: '', paymentProvider: 'manual', paymentReceiptWhatsapp: true, paymentManualEnabled: true, paymentOnlineEnabled: false, paymentFeePercent: 0, paymentFeeFixedCop: 0, paymentQrUrl: '', requireCustomerDetails: false };
let formatter = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });

function esc(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function money(value) { return formatter.format(Number(value) || 0); }
function cartStorageKey(type = $('#sale-type')?.value || 'Detal') {
  const storeId = encodeURIComponent(config.storeId || config.slug || 'nico-the-world');
  return type === 'Mayorista'
    ? `cart:wholesale:${encodeURIComponent(orderAuthorization.buyerStoreId || 'sin-contexto')}:${storeId}`
    : `cart:retail:${storeId}`;
}
function customerStorageKey() { return `ntw-customer-profile-v1:${encodeURIComponent(config.slug || 'nico-the-world')}`; }
function loadCart() {
  try {
    const parsed = JSON.parse(localStorage.getItem(cartStorageKey()) || '{}');
    cart = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.fromEntries(Object.entries(parsed)
        .filter(([, item]) => item && typeof item.sku === 'string' && Number.isInteger(Number(item.quantity)) && Number(item.quantity) > 0)
        .map(([key, item]) => [key, { ...item, key, quantity: Number(item.quantity), unitsPerPack: Number(item.unitsPerPack) || 1, variant: String(item.variant || 'Estándar') }]))
      : {};
  } catch (error) {
    console.warn('No se pudo leer el carrito local.', error);
    cart = {};
  }
  renderCart();
}
function loadStoreLocalData() {
  loadCart();
  try {
    const saved = JSON.parse(localStorage.getItem(customerStorageKey()) || '{}');
    customerProfile = saved && saved.slug === config.slug
      ? { name: String(saved.name || ''), phone: String(saved.phone || '') }
      : { name: '', phone: '' };
  } catch (error) {
    console.warn('No se pudo leer el perfil local del cliente.', error);
    customerProfile = { name: '', phone: '' };
  }
  renderCustomerProfile();
}

function renderCustomerProfile() {
  const hasProfile = Boolean(customerProfile.phone);
  $('#customer-profile-name').textContent = hasProfile
    ? customerProfile.name || customerProfile.phone
    : orderAuthorization.authenticated ? 'Agrega tus datos para cotizar' : 'Inicia sesión para cotizar';
  $('#customer-profile-note').textContent = hasProfile
    ? `${customerProfile.phone} · Datos guardados en este navegador para esta tienda.`
    : orderAuthorization.authenticated
      ? 'Tu sesión está activa. Agrega nombre y WhatsApp para preparar un pedido.'
      : 'Inicia sesión o regístrate para pedir en esta tienda.';
  $('#edit-customer').textContent = hasProfile ? 'Editar mis datos' : 'Agregar mis datos';
  $('#forget-customer').classList.toggle('hidden', !hasProfile);
}
function toast(message) {
  const element = $('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove('show'), 2600);
}
function orderToken() {
  const saleType = $('#sale-type').value;
  const personToken = sessionStorage.getItem(`ntw-person-session-v1:${config.slug}`) || '';
  const businessToken = sessionStorage.getItem('ntw-admin-session-v3') || '';
  return saleType === 'Mayorista' ? businessToken : personToken || businessToken;
}
function renderPurchaseAccess() {
  const note = $('#purchase-access-note');
  const message = $('#purchase-access-message');
  const action = $('#purchase-access-action');
  const saleType = $('#sale-type');
  if (!note || !message || !action) return;
  const isRoot = orderAuthorization.isRoot;
  const retailEnabled = config.allowRetailSales !== false;
  const wholesaleEnabled = config.allowWholesaleBoxes !== false;
  const buttons = [...document.querySelectorAll('[data-price-mode]')];
  buttons.forEach(button => button.classList.toggle('hidden',
    isRoot || button.dataset.priceMode === 'Detal' && !retailEnabled
      || button.dataset.priceMode === 'Mayorista' && !wholesaleEnabled
  ));
  [...saleType.options].forEach(option => {
    option.disabled = option.value === 'Detal' && !retailEnabled || option.value === 'Mayorista' && !wholesaleEnabled;
    option.hidden = option.disabled;
  });
  const fallbackType = retailEnabled ? 'Detal' : wholesaleEnabled ? 'Mayorista' : 'Detal';
  const nextType = isRoot ? 'Detal'
    : saleType.value === 'Detal' && retailEnabled || saleType.value === 'Mayorista' && wholesaleEnabled
      ? saleType.value : fallbackType;
  const rootChangedSaleType = saleType.value !== nextType;
  saleType.value = nextType;
  saleType.closest('label')?.classList.toggle('hidden', isRoot);
  if (rootChangedSaleType) {
    loadCart();
    renderProducts();
  }
  const wholesale = $('#sale-type').value === 'Mayorista';
  const canRequestLink = wholesale && Boolean(orderAuthorization.buyerStoreId) && !orderAuthorization.isRoot;
  note.classList.toggle('hidden', orderAuthorization.allowed || orderAuthorization.isRoot);
  if (orderAuthorization.isRoot) {
    message.textContent = 'Modo operador NTW POS: la cuenta raíz no puede comprar a su propia tienda.';
    action.textContent = 'Volver a administración';
  } else if (canRequestLink) {
    message.textContent = 'Tu sesión está activa. Para pedir al por mayor, hace falta aprobar el vínculo con esta tienda.';
    action.textContent = 'Solicitar vínculo';
  } else if (wholesale) {
    message.textContent = orderAuthorization.authenticated
      ? 'Tu sesión está activa; esta acción requiere una cuenta Negocio con vínculo aprobado.'
      : 'La vitrina es pública. Para pedir al por mayor, accede con una cuenta Negocio.';
    action.textContent = 'Acceso de Negocio';
  } else {
    message.textContent = orderAuthorization.authenticated
      ? 'Tu sesión está activa; esta cuenta no tiene permiso para realizar pedidos al detal en esta tienda.'
      : 'La vitrina es pública y puedes explorarla. Inicia sesión para realizar pedidos.';
    action.textContent = orderAuthorization.authenticated ? 'Cambiar cuenta' : 'Iniciar sesión';
  }
  document.querySelectorAll('[data-add]').forEach(button => {
    const product = products.find(item => item.sku === button.closest('[data-sku]')?.dataset.sku);
    button.disabled = !orderAuthorization.allowed || Number(product?.stock) <= 0;
  });
  document.querySelectorAll('[data-request-promotion]').forEach(button => {
    button.disabled = !orderAuthorization.allowed;
  });
  $('#send-order').disabled = !orderAuthorization.allowed || !cartRows().length;
  $('#open-cart').classList.toggle('hidden', !orderAuthorization.authenticated || isRoot);
  $('#welcome-dashboard')?.classList.toggle('hidden', orderAuthorization.authenticated);
  renderCustomerProfile();
}
async function refreshOrderAccess() {
  const token = orderToken();
  if (!token) {
    orderAuthorization = { allowed: false, authenticated: false, isRoot: false, buyerStoreId: '' };
    renderPurchaseAccess();
    return orderAuthorization;
  }
  const previousKey = cartStorageKey();
  try {
    const access = await postAction({
      action: 'orderAccess',
      token,
      storeSlug: config.slug,
      saleType: $('#sale-type').value
    });
    orderAuthorization = {
      allowed: access.allowed === true,
      authenticated: access.authenticated === true,
      isRoot: access.isRoot === true,
      buyerStoreId: access.buyerStoreId || ''
    };
    if (previousKey !== cartStorageKey()) loadCart();
  } catch (error) {
    console.warn('No se pudo validar la autorización de compra.', error);
    orderAuthorization = { allowed: false, authenticated: false, isRoot: false, buyerStoreId: '' };
    const accessMessage = $('#purchase-access-message');
    if (accessMessage) accessMessage.textContent = `No se pudo validar la sesión: ${error.message}`;
  }
  renderPurchaseAccess();
  return orderAuthorization;
}
function options(product, selectedVariant = '') {
  const variants = String(product.variants || '').split(',').map(value => value.trim()).filter(Boolean);
  return variants.length
    ? `<select class="variant-choice" aria-label="Sabor o variante">${variants.map(value => `<option ${value === selectedVariant ? 'selected' : ''}>${esc(value)}</option>`).join('')}</select>`
    : '<select class="variant-choice"><option>Estándar</option></select>';
}
function filteredProducts() {
  const query = $('#search').value.trim().toLocaleLowerCase('es');
  return products.filter(product => {
    const text = `${product.name} ${product.brand} ${product.category} ${product.variants} ${product.sku}`.toLocaleLowerCase('es');
    return text.includes(query)
      && (!$('#category').value || product.category === $('#category').value)
      && (!$('#brand').value || product.brand === $('#brand').value);
  });
}
function renderFilters() {
  const selectedCategory = $('#category').value;
  const selectedBrand = $('#brand').value;
  const categories = [...new Set(products.map(product => product.category).filter(Boolean))].sort();
  const brands = [...new Set(products.map(product => product.brand).filter(Boolean))].sort();
  $('#category').innerHTML = '<option value="">Todas</option>' + categories.map(value => `<option>${esc(value)}</option>`).join('');
  $('#brand').innerHTML = '<option value="">Todas</option>' + brands.map(value => `<option>${esc(value)}</option>`).join('');
  $('#category').value = categories.includes(selectedCategory) ? selectedCategory : '';
  $('#brand').value = brands.includes(selectedBrand) ? selectedBrand : '';
}
function renderProducts() {
  const matches = filteredProducts();
  const saleType = $('#sale-type').value;
  const seasonal = getSeasonalExperience(config.seasonalMode, publicSeasonalPromotions());
  const promotedSkus = new Set(seasonal.isBlackFriday
    ? seasonal.activePromotions.map(promotion => promotion.productSku).filter(Boolean)
    : []);
  $('#products').dataset.storeLayout = config.storeLayout || 'cards';
  const welcomeProductCount = $('#welcome-product-count');
  if (welcomeProductCount) welcomeProductCount.textContent = String(products.length);
  const previousChoices = new Map([...$('#products').querySelectorAll('.product-card')].map(card => [
    card.dataset.sku,
    {
      variant: $('.variant-choice', card).value,
      quantity: Number($('.quantity-choice', card).value) || 1,
      unitsPerPack: Number($('.pack-choice', card)?.value) || 1
    }
  ]));
  const productCount = $('#product-count');
  if (productCount) productCount.textContent = `${matches.length} PRODUCTO${matches.length === 1 ? '' : 'S'} DISPONIBLE${matches.length === 1 ? '' : 'S'}`;
  const emptyState = $('#empty');
  if (emptyState) emptyState.classList.toggle('hidden', matches.length > 0);
  $('#products').innerHTML = matches.map(product => {
    const stockState = product.stock <= 0 ? 'out' : product.stock <= product.minStock ? 'low' : '';
    const stockText = product.stock <= 0 ? 'Agotado' : `${product.stock} disponibles`;
    const price = activePrice(product, saleType);
    const previous = previousChoices.get(product.sku);
    const caseOptions = saleType === 'Mayorista' && config.allowWholesaleBoxes !== false && config.showWholesaleInStorefront === true
      ? [[10, product.casePrice10], [15, product.casePrice15], [100, product.casePrice100]].filter(([units, amount]) => Number(amount) > 0 && Number(product.stock) >= units)
      : [];
    const selectedPack = caseOptions.some(([units]) => units === previous?.unitsPerPack) ? previous.unitsPerPack : 1;
    const maxQuantity = Math.max(1, Math.floor((Number(product.stock) || 0) / selectedPack));
    const quantity = Math.min(previous?.quantity || 1, maxQuantity);
    const hasBlackFridayOffer = promotedSkus.has(product.sku);
    const pricePromotions = getActivePromotions(publicSeasonalPromotions()).filter(promotion => promotion.productSku === product.sku);
    const promoSummary = pricePromotions.map(promotion =>
      `<p class="product-promo-details"><b>${esc(promotion.promoTag || promotion.title)}</b>${promotion.priceTiers.map(tier => `<span>${Number(tier.quantity) || 1} x ${money(tier.price)}</span>`).join('')}</p>`
    ).join('');
    const packSelector = caseOptions.length
      ? `<label class="pack-choice-wrap">Presentación<select class="pack-choice" aria-label="Presentación">${[['1', 'Unidad'], ...caseOptions.map(([units, amount]) => [String(units), `Caja × ${units} · ${money(amount)}`])].map(([value, label]) => `<option value="${value}" ${Number(value) === selectedPack ? 'selected' : ''}>${label}</option>`).join('')}</select></label>`
      : '';
    return `<article class="product-card ${hasBlackFridayOffer ? 'is-black-friday' : ''}" data-sku="${esc(product.sku)}">
      <div class="product-photo">${product.image ? `<img src="${esc(product.image)}" alt="${esc(product.name)}" loading="lazy">` : `<span class="photo-mark">${esc(config.initials || 'NTW')}</span>`}<span class="tag">${esc(product.category || 'Producto')}</span><span class="stock-indicator ${stockState}">${stockText}</span></div>
      <div class="product-copy"><h3>${esc(product.name)}</h3><p class="subtle">${esc(product.brand)} · SKU ${esc(product.sku)}</p>
        ${hasBlackFridayOffer ? '<span class="campaign-offer-badge">DÍA NEGRO · OFERTA ACTIVA</span>' : ''}
        <p class="product-attributes">${product.puffs ? `${Number(product.puffs).toLocaleString('es-CO')} puffs · ` : ''}${esc(product.abvOrVolume || '')}${product.warrantyMonths ? ` · Garantía ${Number(product.warrantyMonths)} meses` : ' · Sin garantía declarada'}${product.warrantyNotes ? ` · ${esc(product.warrantyNotes)}` : ''}</p>
        <div class="product-options">${options(product, previous?.variant)}${packSelector}<input class="quantity-choice" type="number" min="1" max="${maxQuantity}" value="${quantity}" aria-label="Cantidad"></div>
        <div class="product-price-row"><div class="product-price">${money(price)}<small>PRECIO ${saleType === 'Mayorista' ? 'MAYORISTA REGULAR' : 'AL DETAL REGULAR'}</small></div><button class="add-cart" data-add aria-label="Añadir al pedido" ${product.stock <= 0 || !orderAuthorization.allowed ? 'disabled' : ''}>+</button></div>${promoSummary}
      </div></article>`;
  }).join('');
  renderMerchandisingSections();
}
function activePrice(product, type, unitsPerPack = 1) {
  if (type === 'Mayorista' && unitsPerPack > 1) {
    const casePrice = Number(product[`casePrice${unitsPerPack}`]) || 0;
    if (casePrice > 0) return casePrice;
  }
  return type === 'Mayorista' ? Number(product.wholesale) : Number(product.retail);
}
function renderMerchandisingSection(sectionId, listId, skus, eyebrow, title, upcoming = false) {
  const section = $(`#${sectionId}`);
  const selected = new Set(skus);
  const items = products.filter(product => selected.has(product.sku));
  section.classList.toggle('hidden', !items.length);
  $(`#${listId}`).innerHTML = items.map(product => {
    const image = normalizePublicLink(product.image);
    const price = upcoming ? '' : `<strong>${money(activePrice(product, $('#sale-type').value))}</strong>`;
    return `<article class="merchandising-card">${image ? `<img src="${esc(image)}" alt="${esc(product.name)}" loading="lazy">` : `<span class="merchandising-image-fallback">${esc(config.initials || 'NTW')}</span>`}<div><span class="eyebrow">${eyebrow}</span><h3>${esc(product.name)}</h3><p>${esc(product.brand || product.category || 'Producto')} · ${esc(product.variants || 'Variantes por confirmar')}</p>${upcoming ? '<small>Consulta disponibilidad y fecha de llegada.</small>' : `<small>${Number(product.stock) > 0 ? `${Number(product.stock)} disponibles` : 'Agotado'}</small>`}</div><div class="merchandising-card-action">${price}<a class="small-action" href="#productos">${upcoming ? 'Consultar en tienda' : 'Ver producto'} ↓</a></div></article>`;
  }).join('');
  if (!items.length) section.classList.add('hidden');
  const heading = section.querySelector('h2');
  if (heading) heading.textContent = title;
}
function renderMerchandisingSections() {
  const sections = normalizePublicHomeContent(config.publicHomeContent).sections;
  renderMerchandisingSection('upcoming-section', 'upcoming-products', sections.upcomingSkus, 'PRÓXIMOS INGRESOS', 'Próximos ingresos', true);
  if (upcomingItems.length) {
    const list = $('#upcoming-products');
    list.innerHTML = upcomingItems.map(item => {
      const media = item.mediaType === 'video'
        ? `${item.posterUrl ? `<img src="${esc(item.posterUrl)}" alt="${esc(item.name)}" loading="lazy">` : ''}${item.mediaUrl ? `<a class="small-action" href="${esc(item.mediaUrl)}" target="_blank" rel="noopener noreferrer">Ver video ↗</a>` : ''}`
        : item.mediaUrl
          ? `<img src="${esc(item.mediaUrl)}" alt="${esc(item.name)}" loading="lazy">`
        : `<span class="merchandising-image-fallback">${esc(config.initials || 'NTW')}</span>`;
      const arrival = item.expectedDate ? `Fecha estimada: ${esc(item.expectedDate)}` : 'Fecha estimada por confirmar';
      return `<article class="merchandising-card">${media}<div><span class="eyebrow">PRÓXIMOS INGRESOS · NO DISPONIBLE PARA VENTA</span><h3>${esc(item.name)}</h3><p>${esc(item.brand || item.category || 'Producto')}${item.locationLabel ? ` · Destino: ${esc(item.locationLabel)}` : ''}</p><small>${arrival}</small></div></article>`;
    }).join('');
  }
  renderMerchandisingSection('featured-section', 'featured-products', sections.featuredSkus, 'SELECCIÓN DE LA TIENDA', 'Destacados / Más vendidos');
  $('#upcoming-section').classList.toggle('hidden', !sections.showUpcoming || (!upcomingItems.length && !products.some(product => sections.upcomingSkus.includes(product.sku))));
  $('#featured-section').classList.toggle('hidden', !sections.showFeatured || !products.some(product => sections.featuredSkus.includes(product.sku)));
}
function promotionMediaMarkup(promotion) {
  if (promotion.mediaType === 'video') {
    const embedUrl = getPromotionVideoEmbedUrl(promotion.mediaUrl);
    if (embedUrl) return `<iframe src="${esc(embedUrl)}" title="Video de ${esc(promotion.title)}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-presentation" allow="fullscreen"></iframe>`;
    const fileUrl = getPromotionVideoFileUrl(promotion.mediaUrl);
    if (fileUrl) return `<video src="${esc(fileUrl)}" controls playsinline preload="none"></video>`;
    const link = normalizePublicLink(promotion.mediaUrl);
    return link ? `<a class="promotion-video-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Ver video ↗</a>` : '';
  }
  let imageUrl = '';
  try { imageUrl = normalizePromotionMediaUrl(promotion.mediaUrl, 'image'); } catch { return ''; }
  return `<img src="${esc(imageUrl)}" alt="${esc(promotion.title)}" loading="lazy">`;
}
function renderPromotions() {
  const showPromotions = normalizePublicHomeContent(config.publicHomeContent).sections.showPromotions;
  const visiblePromotions = publicSeasonalPromotions();
  const seasonal = getSeasonalExperience(config.seasonalMode, visiblePromotions);
  const activePromotions = getActivePromotions(visiblePromotions);
  $('#promotions-section').classList.toggle('hidden', !showPromotions || !activePromotions.length);
  $('#store-promotions').innerHTML = activePromotions.map(promotion => {
    const media = promotionMediaMarkup(promotion);
    const linkedProduct = products.find(product => product.sku === promotion.productSku);
    const regular = linkedProduct
      ? `<p>Precio regular: ${money(activePrice(linkedProduct, $('#sale-type').value))} por unidad</p>`
      : '';
    const tiers = promotion.priceTiers.map((tier, index) => `<option value="${index}">${Number(tier.quantity) || 1} x ${money(tier.price)}${tier.label ? ` · ${esc(tier.label)}` : ''}</option>`).join('');
    return `<article class="promotion-card ${seasonal.isBlackFriday ? 'is-black-friday' : ''}" data-public-promotion="${esc(promotion.id)}"><div class="promotion-media">${media}</div><div class="promotion-copy">${seasonal.isBlackFriday ? '<span class="campaign-offer-badge">VIERNES NEGRO · OFERTA ACTIVA</span>' : ''}${promotion.promoTag ? `<span class="campaign-offer-badge">${esc(promotion.promoTag)}</span>` : ''}<span class="eyebrow">PROMOCIÓN DESTACADA</span><h3>${esc(promotion.title)}</h3>${promotion.productName ? `<p>${esc(promotion.productName)}${promotion.productSku ? ` · ${esc(promotion.productSku)}` : ''}</p>` : ''}${regular}<label>Elige una escala<select data-promotion-tier>${tiers}</select></label><button class="button button-lime full-button" type="button" data-request-promotion="${esc(promotion.id)}" ${orderAuthorization.allowed && linkedProduct ? '' : 'disabled'}>Cotizar esta promoción ↗</button></div></article>`;
  }).join('');
}
function publicSeasonalPromotions() {
  return normalizePublicHomeContent(config.publicHomeContent).sections.showPromotions ? promotions : [];
}
function updateSeasonalPresentation() {
  const seasonal = getSeasonalExperience(config.seasonalMode, publicSeasonalPromotions());
  const theme = seasonal.isBlackFriday ? 'oscuro' : config.theme || 'minimal';
  const root = document.documentElement;
  root.dataset.theme = theme;
  if (seasonal.id) root.dataset.season = seasonal.id;
  else delete root.dataset.season;
  if (seasonal.motif) document.body.dataset.motif = seasonal.motif;
  else delete document.body.dataset.motif;
  const ribbon = $('#seasonal-ribbon');
  const ribbonText = $('#seasonal-ribbon-text');
  ribbonText.textContent = seasonal.title || ribbonText.dataset.defaultText;
  if (seasonal.id) ribbon.dataset.season = seasonal.id;
  else delete ribbon.dataset.season;
  applySeasonalPresentation(config.seasonalPresentation);
  const accountRibbon = $('#account-seasonal-ribbon');
  accountRibbon.textContent = seasonal.title || '';
  accountRibbon.hidden = !seasonal.title;
  accountRibbon.classList.toggle('is-year-end', seasonal.isYearEndClose);
  applyBrandContrast(config.primaryColor || '#334155', config.accentColor || '#C8F169', theme);
  const badge = $('#store-seasonal-badge');
  badge.textContent = seasonal.label;
  badge.hidden = !seasonal.label;
  badge.classList.toggle('is-black-friday', seasonal.isBlackFriday);
}
async function requestPromotion(promotionId, card) {
  const promotion = getActivePromotions(publicSeasonalPromotions()).find(item => item.id === promotionId);
  const tierIndex = Number($('[data-promotion-tier]', card)?.value) || 0;
  const tier = promotion?.priceTiers[tierIndex] || promotion?.priceTiers[0];
  if (!promotion || !tier) return;
  const access = await refreshOrderAccess();
  if (!access.allowed) {
    toast(access.isRoot
      ? 'La cuenta raíz no puede comprar a su propia tienda.'
      : access.authenticated
        ? 'Tu sesión está activa, pero esta cuenta no tiene permisos para pedir esta promoción.'
        : 'Inicia sesión para realizar pedidos; puedes seguir explorando la vitrina.');
    return;
  }
  if (config.requireCustomerDetails && (!customerProfile.name || !customerProfile.phone)) {
    pendingPromotion = { promotionId, tierIndex };
    openCustomerDialog();
    return;
  }
  await sendPromotionRequest(promotion, tier, tierIndex);
}
async function sendPromotionRequest(promotion, tier, tierIndex) {
  const product = products.find(item => item.sku === promotion.productSku);
  if (!product) return toast('Vincula esta promoción a un producto activo para validar precio y stock.');
  try {
    const quote = await postAction({
      action: 'submitQuote',
      token: orderToken(),
      storeSlug: config.slug,
      customerName: customerProfile.name && customerProfile.phone ? customerProfile.name : '',
      customerPhone: customerProfile.name && customerProfile.phone ? customerProfile.phone : '',
      saleType: $('#sale-type').value,
      reference: `Promoción: ${promotion.promoTag || promotion.title}`,
      items: [{
        sku: product.sku,
        variant: promotion.promoVariant || String(product.variants || '').split(',').map(value => value.trim()).filter(Boolean)[0] || 'Estándar',
        quantity: Number(tier.quantity) || 1,
        promoId: promotion.id,
        promoTierIndex: tierIndex
      }]
    });
    const total = Number(quote.total) || 0;
    const text = `${promotion.promoTag ? `[${promotion.promoTag}] ` : ''}${promotion.title}\n${product.name} · ${product.sku}\n${Number(tier.quantity) || 1} x ${money(tier.price)}${tier.label ? ` · ${tier.label}` : ''}\nTotal confirmado: ${money(total)}\nCotización ${quote.quote_number}${customerProfile.name ? `\nCliente: ${customerProfile.name} · ${customerProfile.phone}` : ''}\nTienda: ${config.slug}`;
    const url = phoneUrl(text);
    if (!url) return toast(`Cotización ${quote.quote_number} confirmada. Configura el WhatsApp de esta tienda para compartirla.`);
    window.open(url, '_blank', 'noopener,noreferrer');
  } catch (error) {
    toast(error.message);
  }
}
function renderDeliveryZones() {
  const select = $('#delivery-zone');
  const selected = select.value;
  select.innerHTML = deliveryZones.length
    ? '<option value="">Selecciona una zona</option>' + deliveryZones.map(zone => `<option value="${esc(zone.id)}">${esc(zone.name)} · base ${money(zone.referencePrice)}${zone.distanceRatePerKm > 0 ? ` + ${money(zone.distanceRatePerKm)}/km` : ''}</option>`).join('')
    : '<option value="">No hay zonas activas configuradas</option>';
  if (deliveryZones.some(zone => zone.id === selected)) select.value = selected;
  updateDeliveryFields();
}
function selectedPickupPoint() {
  const id = $('#pickup-point')?.value || '';
  return pickupPoints.find(point => point.id === id) || null;
}
function renderPickupPoints() {
  const select = $('#pickup-point');
  const selected = select.value;
  const activePoints = pickupPoints.filter(point => point.active !== false);
  select.innerHTML = activePoints.length
    ? activePoints.map(point => `<option value="${esc(point.id)}">${esc(point.label)}${point.address ? ` · ${esc(point.address)}` : ''}${point.isDefault ? ' · Predeterminada' : ''}</option>`).join('')
    : `<option value="">${esc(config.pickupAddress || 'Punto de recogida de la tienda')}</option>`;
  if (activePoints.some(point => point.id === selected)) select.value = selected;
  else select.value = activePoints.find(point => point.isDefault)?.id || activePoints[0]?.id || '';
  updateDeliveryFields();
}
function haversineKm(originLat, originLng, targetLat, targetLng) {
  const toRadians = degrees => degrees * Math.PI / 180;
  const latitudeDelta = toRadians(targetLat - originLat);
  const longitudeDelta = toRadians(targetLng - originLng);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(originLat))
      * Math.cos(toRadians(targetLat))
      * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}
function pointInGeoJsonPolygon(lat, lng, polygon) {
  if (!polygon || polygon.type !== 'Polygon' || !Array.isArray(polygon.coordinates?.[0])) return false;
  const ring = polygon.coordinates[0];
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersects = ((yi > lat) !== (yj > lat))
      && (lng < (xj - xi) * (lat - yi) / ((yj - yi) || Number.EPSILON) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}
function coverageMatchForLocation(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const zones = (deliveryZones || []).filter(zone => zone.active);
  const pointInZone = zone => {
    if (zone.polygonGeoJson) return pointInGeoJsonPolygon(lat, lng, zone.polygonGeoJson);
    const centerLat = zone.centerLat == null ? selectedPickupPoint()?.latitude : zone.centerLat;
    const centerLng = zone.centerLng == null ? selectedPickupPoint()?.longitude : zone.centerLng;
    return centerLat != null && centerLng != null
      && Number(zone.radiusKm) > 0
      && haversineKm(centerLat, centerLng, lat, lng) <= Number(zone.radiusKm);
  };

  const excluded = zones.filter(zone => zone.excluded || zone.coverageType === 'excluded').filter(pointInZone);
  if (excluded.length) return excluded.sort((a, b) => (Number(a.priority) || 100) - (Number(b.priority) || 100))[0];

  const pickup = selectedPickupPoint();
  if (pickup?.latitude != null && pickup?.longitude != null) {
    const nearby = zones.filter(zone =>
      !zone.excluded
      && zone.coverageType !== 'excluded'
      && zone.coverageType === 'distance'
      && pointInZone({ ...zone, centerLat: zone.centerLat ?? pickup.latitude, centerLng: zone.centerLng ?? pickup.longitude })
    );
    if (nearby.length) {
      nearby.sort((a, b) => Number(a.radiusKm || 0) - Number(b.radiusKm || 0));
      return { ...nearby[0], __coverageRule: 'Franja cercana de la sede activa' };
    }
  }

  const corridor = zones.filter(zone =>
    !zone.excluded
    && zone.coverageType === 'corridor'
    && pointInZone(zone)
  );
  if (corridor.length) {
    corridor.sort((a, b) => (Number(a.priority) || 100) - (Number(b.priority) || 100));
    return { ...corridor[0], __coverageRule: 'Corredor o zona de congestión' };
  }

  const distance = zones.filter(zone =>
    !zone.excluded
    && zone.coverageType === 'distance'
    && pointInZone(zone)
  );
  if (distance.length) {
    distance.sort((a, b) => (Number(b.radiusKm) || 0) - (Number(a.radiusKm) || 0));
    return { ...distance[0], __coverageRule: 'Franja por distancia' };
  }
  return null;
}
function estimateDeliveryFee(zone) {
  if (!zone) return 0;
  let fee = (Number(zone.referencePrice) || 0) + (Number(zone.courierAdjustment) || 0);
  const point = selectedPickupPoint();
  const originLat = point?.latitude ?? zone.pickupLat;
  const originLng = point?.longitude ?? zone.pickupLng;
  if (!customerLocation || originLat == null || originLng == null || !zone.distanceRatePerKm) return fee;
  const distanceKm = haversineKm(originLat, originLng, customerLocation.lat, customerLocation.lng);
  const chargeableKm = Math.ceil(Math.max(0, distanceKm - (Number(zone.includedDistanceKm) || 0)));
  return fee + chargeableKm * Number(zone.distanceRatePerKm);
}
function updateDeliveryFields() {
  const isDelivery = $('#fulfillment-type').value === 'delivery';
  $('#delivery-fields').classList.toggle('hidden', !isDelivery);
  if (!isDelivery) {
    $('#delivery-fee').textContent = money(0);
    $('#delivery-zone-note').textContent = 'Recogida física en sede: sin cotización ni tarifa de domicilio.';
    $('#delivery-checkout-note').textContent = 'Recogida en punto físico seleccionada.';
    const sendOrder = $('#send-order');
    if (sendOrder) sendOrder.disabled = !cartRows().length;
    updateCustomerLocationMode();
    renderPayment();
    return;
  }
  let zone = deliveryZones.find(item => item.id === $('#delivery-zone').value);
  const coverageZone = customerLocation
    ? coverageMatchForLocation(customerLocation.lat, customerLocation.lng)
    : null;
  if (coverageZone) zone = coverageZone;
  const excluded = isDelivery && coverageZone?.excluded === true;
  const estimatedFee = excluded ? 0 : estimateDeliveryFee(zone);
  $('#delivery-fee').textContent = money(isDelivery ? estimatedFee : 0);
  const distanceNote = zone?.distanceRatePerKm
    ? ` Incluye ${Number(zone.includedDistanceKm) || 0} km; luego ${money(zone.distanceRatePerKm)} por km iniciado.`
    : '';
  const pickup = selectedPickupPoint();
  if (excluded) {
    $('#delivery-zone-note').textContent = `Sin cobertura de domicilio en esta ubicación: ${zone.description || zone.name}.`;
    $('#delivery-checkout-note').textContent = 'Sin cobertura en este sector. Elige recogida en sede o consulta por WhatsApp.';
  } else {
    $('#delivery-zone-note').textContent = zone
      ? `${coverageZone?.__coverageRule ? `Regla aplicada: ${coverageZone.__coverageRule}. ` : ''}${zone.description ? `${zone.description} ` : ''}Tarifa estimada desde ${pickup?.label || 'el punto de recogida predeterminado'}${customerLocation ? ' y distancia GPS aproximada en línea recta' : ''}.${distanceNote}${Number(zone.courierAdjustment) > 0 ? ` Ajuste domiciliario adicional: ${money(zone.courierAdjustment)}.` : ''} Sujeta a confirmación con el domiciliario.`
      : 'Tarifa de referencia sujeta a confirmación con el domiciliario.';
  }
  if (isDelivery && !deliveryZones.length) {
    $('#delivery-checkout-note').textContent = 'La tienda aún no tiene zonas de domicilio activas. Puedes escoger recoger en tienda.';
  } else if (!excluded) {
    $('#delivery-checkout-note').textContent = 'Elige una modalidad de ubicación. El GPS en vivo requiere tu consentimiento y se limita a este pedido activo.';
  }
  const sendOrder = $('#send-order');
  if (sendOrder) sendOrder.disabled = excluded || (!cartRows().length);
  updateCustomerLocationMode();
  renderPayment();
}
function locationMode() {
  return document.querySelector('[name="customer-location-mode"]:checked')?.value || 'manual';
}
function updateCustomerLocationMode() {
  const isDelivery = $('#fulfillment-type').value === 'delivery';
  const isLive = locationMode() === 'live';
  $('#live-location-consent-wrap').classList.toggle('hidden', !isDelivery || !isLive);
  $('#customer-location-map').classList.toggle('hidden', !isDelivery);
  if (isDelivery) {
    initCustomerMap();
    window.setTimeout(() => customerMap?.invalidateSize(), 100);
  }
}
function setCustomerLocation(latitude, longitude, source = 'Ubicación agregada') {
  customerLocation = { lat: latitude, lng: longitude };
  initCustomerMap();
  if (customerMap && window.L) {
    const leaflet = window.L;
    if (!customerLocationMarker) {
      customerLocationMarker = leaflet.marker([latitude, longitude], { draggable: true }).addTo(customerMap);
      customerLocationMarker.on('dragend', () => {
        const point = customerLocationMarker.getLatLng();
        setCustomerLocation(point.lat, point.lng, 'Pin ajustado');
      });
    } else customerLocationMarker.setLatLng([latitude, longitude]);
    customerMap.setView([latitude, longitude], Math.max(customerMap.getZoom(), 15));
  }
  $('#delivery-location-note').textContent = `${source}: ${latitude.toFixed(5)}, ${longitude.toFixed(5)}.`;
  updateDeliveryFields();
}
function initCustomerMap() {
  if (customerMap || !window.L || !$('#customer-location-map')) return;
  const leaflet = window.L;
  const pickup = selectedPickupPoint();
  const latitude = customerLocation?.lat ?? pickup?.latitude ?? config.pickupLat ?? 3.4516;
  const longitude = customerLocation?.lng ?? pickup?.longitude ?? config.pickupLng ?? -76.532;
  customerMap = leaflet.map('customer-location-map', { scrollWheelZoom: true }).setView([latitude, longitude], 14);
  leaflet.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap'
  }).addTo(customerMap);
  deliveryZones.filter(zone => zone.active).forEach(zone => {
    const color = /^#[0-9a-f]{6}$/i.test(zone.color || '') ? zone.color : (zone.excluded ? '#ef4444' : '#22c55e');
    if (zone.polygonGeoJson) {
      try {
        leaflet.geoJSON(zone.polygonGeoJson, {
          style: { color, weight: 2, fillColor: color, fillOpacity: zone.excluded ? 0.28 : 0.12 }
        }).bindTooltip(`${zone.name} · ${money(zone.referencePrice)}${zone.excluded ? ' · Sin cobertura' : ''}`).addTo(customerMap);
      } catch {}
      return;
    }
    const lat = zone.centerLat == null ? latitude : zone.centerLat;
    const lng = zone.centerLng == null ? longitude : zone.centerLng;
    if (Number(zone.radiusKm) <= 0) return;
    leaflet.circle([lat, lng], {
      radius: Number(zone.radiusKm) * 1000,
      color,
      weight: 2,
      fillColor: color,
      fillOpacity: zone.excluded ? 0.28 : 0.12
    }).bindTooltip(`${zone.name} · ${money(zone.referencePrice)}${zone.excluded ? ' · Sin cobertura' : ''}`).addTo(customerMap);
  });
  customerMap.on('click', event => setCustomerLocation(event.latlng.lat, event.latlng.lng, 'Pin ajustado'));
  if (customerLocation) {
    customerLocationMarker = leaflet.marker([customerLocation.lat, customerLocation.lng], { draggable: true }).addTo(customerMap);
    customerLocationMarker.on('dragend', () => {
      const point = customerLocationMarker.getLatLng();
      setCustomerLocation(point.lat, point.lng, 'Pin ajustado');
    });
  }
}
function renderPublicProfile() {
  if (!$('#about-store')) return;
  $('#about-store-name').textContent = config.storeName || 'Nuestra tienda';
  $('#about-store-description').textContent = config.businessDescription || '';
  $('#about-store-description').classList.toggle('hidden', !config.businessDescription);
  $('#about-store-address').textContent = config.businessAddress ? `Dirección principal: ${config.businessAddress}` : '';
  const phone = String(config.whatsapp || '').replace(/\D/g, '');
  const whatsapp = $('#about-store-whatsapp');
  whatsapp.href = phone ? `https://wa.me/${phone}?text=${encodeURIComponent(`Hola, quiero información de ${config.storeName || 'la tienda'}.`)}` : '#';
  whatsapp.classList.toggle('hidden', !phone);
  $('#about-pickup-points').innerHTML = pickupPoints.filter(point => point.active !== false).map(point =>
    `<article class="about-pickup-card"><b>${esc(point.label)}</b><span>${esc(point.address || 'Dirección por confirmar')}</span>${point.contactPhone ? `<a href="https://wa.me/${esc(point.contactPhone.replace(/\D/g, ''))}">WhatsApp sede ↗</a>` : ''}</article>`
  ).join('') || (config.pickupAddress ? `<article class="about-pickup-card"><b>Punto de recogida</b><span>${esc(config.pickupAddress)}</span></article>` : '<p class="form-note">La tienda aún no publica puntos de recogida.</p>');
  const socials = [['Instagram', config.instagramUrl], ['TikTok', config.tiktokUrl], ['Facebook', config.facebookUrl], ['YouTube', config.youtubeUrl]]
    .map(([label, url]) => [label, normalizePublicLink(url)])
    .filter(([, url]) => url);
  $('#about-store-socials').innerHTML = socials.map(([label, url]) =>
    `<a class="small-action" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`
  ).join('');
  const locatedPoints = pickupPoints.filter(point => point.active !== false && point.latitude != null && point.longitude != null);
  const legacyPoint = !locatedPoints.length && config.pickupLat != null && config.pickupLng != null
    ? [{ label: 'Punto de recogida', latitude: config.pickupLat, longitude: config.pickupLng }]
    : [];
  renderAboutMap([...locatedPoints, ...legacyPoint]);
}
function renderAboutMap(points) {
  const node = $('#about-store-map');
  if (!points.length) {
    if (aboutMap) {
      aboutMap.remove();
      aboutMap = null;
    }
    node.innerHTML = '<div class="about-map-empty"><b>Ubicación por publicar</b><p>La tienda aún no ha publicado coordenadas de sus sedes.</p></div>';
    return;
  }
  if (!window.L) {
    node.textContent = 'El mapa no está disponible en este momento.';
    return;
  }
  node.querySelector('.about-map-empty')?.remove();
  const leaflet = window.L;
  if (!aboutMap) {
    aboutMap = leaflet.map(node).setView([points[0].latitude, points[0].longitude], 14);
    leaflet.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '&copy; OpenStreetMap'
    }).addTo(aboutMap);
  }
  if (aboutMap.pickupLayer) aboutMap.removeLayer(aboutMap.pickupLayer);
  aboutMap.pickupLayer = leaflet.featureGroup(points.map(point =>
    leaflet.marker([point.latitude, point.longitude]).bindPopup(esc(point.label))
  )).addTo(aboutMap);
  if (points.length > 1) aboutMap.fitBounds(aboutMap.pickupLayer.getBounds().pad(0.15));
  else aboutMap.setView([points[0].latitude, points[0].longitude], 14);
  window.setTimeout(() => aboutMap.invalidateSize(), 50);
}
function deliveryTrackingUrl(code) {
  const url = new URL('seguimiento/', new URL('./', location.href));
  url.searchParams.set('codigo', code);
  url.searchParams.set('tienda', config.slug);
  return url.href;
}
function paymentStatusLabel(status) {
  return status === 'paid' ? 'Pagado'
    : status === 'cash_on_delivery' ? 'Contraentrega'
      : 'En espera de pago';
}
function renderCustomerOrders(orders) {
  const container = $('#customer-orders-list');
  container.innerHTML = orders.length ? orders.map(order => {
    const active = ['pendiente', 'asignado', 'en_camino'].includes(order.status);
    const courierPhone = active ? String(order.courierPhone || '').replace(/\D/g, '') : '';
    const timeline = order.timeline.map(event => {
      const eventLabel = ({
        pendiente: 'Pedido recibido', asignado: 'Domiciliario asignado', aceptado: 'Pedido aceptado',
        recogida: 'Llegó al punto de recogida', producto_recogido: 'Producto recogido',
        en_camino: 'En camino', entregado: 'Entregado', cancelado: 'Cancelado'
      })[event.event] || event.event;
      const when = event.created_at ? new Intl.DateTimeFormat('es-CO', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(event.created_at)) : '';
      return `<li><span>${esc(eventLabel)}</span><small>${esc(when)}</small></li>`;
    }).join('');
    const mapLink = order.courierLat != null && order.courierLng != null
      ? `<a class="small-action" href="https://maps.google.com/?q=${order.courierLat},${order.courierLng}" target="_blank" rel="noopener">Ubicación del domiciliario asignado ↗</a>`
      : '';
    const storePhone = String(config.whatsapp || '').replace(/\D/g, '');
    const storeWhatsapp = storePhone
      ? `<a class="small-action" href="https://wa.me/${storePhone}?text=${encodeURIComponent(`Hola, consulto por el pedido ${order.trackingCode}.`)}" target="_blank" rel="noopener">WhatsApp tienda ↗</a>`
      : '';
    return `<article class="customer-order-card"><div class="customer-order-heading"><div><span class="eyebrow">${esc(order.trackingCode)}</span><h3>${esc(order.pickupLabel || 'Pedido')}</h3></div><span class="status-pill">${esc(order.status.replace('_', ' '))}</span></div><p>Pago: <b>${esc(paymentStatusLabel(order.paymentStatus))}</b> · Productos ${money(order.orderTotal)} · Domicilio ${money(order.estimatedFee)}</p><p>${esc(order.address || 'Recoger en tienda')}${order.customerReference ? ` · ${esc(order.customerReference)}` : ''}</p>${order.courierName && active ? `<p>Domiciliario asignado: <b>${esc(order.courierName)}</b>${courierPhone ? ` · <a href="https://wa.me/${esc(courierPhone)}?text=${encodeURIComponent(`Hola, consulto por el pedido ${order.trackingCode}.`)}" target="_blank" rel="noopener">WhatsApp ↗</a>` : ''}</p>` : ''}<div class="row-actions"><a class="small-action" href="${esc(deliveryTrackingUrl(order.trackingCode))}" target="_blank" rel="noopener">Seguimiento privado ↗</a>${mapLink}${storeWhatsapp}${order.customerLocationMode === 'live' && active ? `<button class="small-action" type="button" data-stop-customer-location="${esc(order.trackingCode)}">Dejar de compartir ubicación</button>` : ''}</div>${timeline ? `<ol class="customer-order-timeline">${timeline}</ol>` : ''}</article>`;
  }).join('') : '<p class="form-note">Aún no tienes pedidos de domicilio asociados a esta cuenta.</p>';
}
async function loadCustomerOrders() {
  const section = $('#customer-orders-section');
  if (!section) return;
  const token = orderToken();
  if (!token) {
    section.classList.add('hidden');
    stopAllCustomerLocationSharing('');
    return;
  }
  section.classList.remove('hidden');
  $('#customer-orders-note').textContent = 'Cargando tus pedidos…';
  try {
    const orders = await getCustomerDeliveryOrders(token, config.slug);
    renderCustomerOrders(orders);
    $('#customer-orders-note').textContent = 'Solo se muestran pedidos vinculados a tu cuenta en esta tienda.';
    syncCustomerLocationSharing(orders, token);
  } catch (error) {
    $('#customer-orders-note').textContent = `No se pudieron cargar tus pedidos: ${error.message}`;
    console.error('No se pudieron cargar los pedidos de la cuenta.');
  }
}
function startCustomerLocationSharing(trackingCode, token) {
  if (!navigator.geolocation) {
    $('#customer-orders-note').textContent = 'Este navegador no permite compartir ubicación. El seguimiento del pedido sigue disponible sin coordenadas del cliente.';
    updateCustomerDeliveryLocation(token, trackingCode, null).catch(() => {
      $('#customer-orders-note').textContent = 'No se pudo pausar la ubicación del pedido en Supabase.';
    });
    return;
  }
  if (customerLocationWatches.has(trackingCode)) return;
  customerLocationTokens.set(trackingCode, token);
  $('#delivery-location-note').textContent = 'Solicitando permiso para compartir ubicación durante este pedido activo…';
  const watchId = navigator.geolocation.watchPosition(position => {
    const location = { lat: position.coords.latitude, lng: position.coords.longitude };
    const lastSent = customerLocationSendAt.get(trackingCode) || 0;
    if (Date.now() - lastSent < 20000) return;
    customerLocationSendAt.set(trackingCode, Date.now());
    setCustomerLocation(location.lat, location.lng, 'Ubicación compartida');
    updateCustomerDeliveryLocation(token, trackingCode, location)
      .then(() => {
        $('#delivery-location-note').textContent = 'Ubicación compartida con el domiciliario asignado a este pedido.';
        $('#customer-orders-note').textContent = 'Ubicación compartida solo con el domiciliario asignado a este pedido activo.';
      })
      .catch(error => { $('#customer-orders-note').textContent = `No se pudo actualizar la ubicación compartida: ${error.message}`; });
  }, error => {
    navigator.geolocation.clearWatch(watchId);
    customerLocationWatches.delete(trackingCode);
    const message = error.code === 1 ? 'Permiso de ubicación denegado.' : 'No se pudo obtener señal GPS.';
    $('#delivery-location-note').textContent = message;
    $('#customer-orders-note').textContent = `${message} El pedido se creó, pero no se enviarán más coordenadas.`;
    updateCustomerDeliveryLocation(token, trackingCode, null).catch(() => {
      $('#customer-orders-note').textContent = `${message} No se pudo confirmar la pausa de ubicación en Supabase.`;
    });
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  customerLocationWatches.set(trackingCode, watchId);
}
async function stopCustomerLocationSharing(trackingCode, token) {
  const watchId = customerLocationWatches.get(trackingCode);
  if (watchId != null) navigator.geolocation?.clearWatch(watchId);
  customerLocationWatches.delete(trackingCode);
  customerLocationSendAt.delete(trackingCode);
  const activeToken = token || customerLocationTokens.get(trackingCode) || '';
  customerLocationTokens.delete(trackingCode);
  if (!activeToken) return;
  try {
    await updateCustomerDeliveryLocation(activeToken, trackingCode, null);
    $('#delivery-location-note').textContent = 'Compartir ubicación está pausado para este pedido.';
  } catch {
    $('#customer-orders-note').textContent = 'No se pudo confirmar la pausa de ubicación en Supabase.';
  }
}
function stopAllCustomerLocationSharing(token) {
  [...customerLocationWatches.keys()].forEach(code => { void stopCustomerLocationSharing(code, token); });
}
function syncCustomerLocationSharing(orders, token) {
  const activeOrders = new Map(orders
    .filter(order => order.customerLocationMode === 'live' && ['pendiente', 'asignado', 'en_camino'].includes(order.status))
    .map(order => [order.trackingCode, order]));
  for (const code of customerLocationWatches.keys()) {
    if (!activeOrders.has(code)) void stopCustomerLocationSharing(code, token);
  }
  activeOrders.forEach(order => startCustomerLocationSharing(order.trackingCode, token));
}
function requestCustomerLocation() {
  if (!navigator.geolocation) return toast('Este navegador no ofrece geolocalización.');
  $('#delivery-location-note').textContent = 'Solicitando ubicación…';
  navigator.geolocation.getCurrentPosition(position => {
    setCustomerLocation(position.coords.latitude, position.coords.longitude, 'Ubicación agregada');
  }, error => {
    $('#delivery-location-note').textContent = '';
    const messages = {
      1: 'Permite el acceso a la ubicación para compartirla.',
      2: 'No se pudo determinar la ubicación.',
      3: 'La solicitud de ubicación tardó demasiado.'
    };
    toast(messages[error.code] || 'No se pudo obtener la ubicación.');
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
}
async function loadPublicExtras() {
  const [promoResult, zonesResult, pickupResult] = await Promise.allSettled([
    getPublicPromotions(config.slug),
    getPublicDeliveryZones(config.slug),
    getPublicPickupPoints(config.slug)
  ]);
  if (promoResult.status === 'fulfilled') {
    promotions = promoResult.value;
  } else {
    console.error('No se pudieron cargar las promociones públicas.', promoResult.reason);
    promotions = [];
    toast('Las promociones no están disponibles en este momento.');
  }
  updateSeasonalPresentation();
  renderPromotions();
  renderProducts();
  if (zonesResult.status === 'fulfilled') {
    deliveryZones = zonesResult.value;
    renderDeliveryZones();
  } else {
    console.error('No se pudieron cargar las zonas de entrega.', zonesResult.reason);
    $('#delivery-checkout-note').textContent = 'No se pudieron cargar las tarifas de domicilio. Intenta de nuevo más tarde.';
  }
  if (pickupResult.status === 'fulfilled') {
    pickupPoints = pickupResult.value;
    renderPickupPoints();
    renderPublicProfile();
  } else {
    console.error('No se pudieron cargar los puntos de recogida públicos.', pickupResult.reason);
    pickupPoints = [];
    renderPickupPoints();
    renderPublicProfile();
    $('#delivery-checkout-note').textContent = 'No se pudieron cargar las sedes de recogida. La dirección heredada de la tienda sigue disponible.';
  }
}
function cartRows() {
  return Object.values(cart).map(item => ({ ...item, product: products.find(product => product.sku === item.sku) })).filter(item => item.product);
}
function saveCart() {
  try {
    localStorage.setItem(cartStorageKey(), JSON.stringify(cart));
  } catch (error) {
    console.warn('No se pudo guardar el carrito en este navegador.', error);
    toast('No se pudo guardar el carrito en este navegador.');
  }
  renderCart();
}
function renderCart() {
  const type = $('#sale-type').value;
  document.querySelectorAll('[data-price-mode]').forEach(button => {
    const selected = button.dataset.priceMode === type;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  const rows = cartRows();
  const quantity = rows.reduce((sum, item) => sum + item.quantity * (item.unitsPerPack || 1), 0);
  $('#cart-count').textContent = quantity;
  $('#cart-count').classList.toggle('hidden', quantity === 0);
  $('#open-cart').setAttribute('aria-label', quantity ? `Abrir carrito, ${quantity} productos` : 'Abrir carrito');
  const total = rows.reduce((sum, item) => sum + activePrice(item.product, type, item.unitsPerPack) * item.quantity, 0);
  $('#cart-total').textContent = money(total);
  $('#cart-lines').innerHTML = rows.length ? rows.map(item => {
    const unitsPerPack = item.unitsPerPack || 1;
    const price = activePrice(item.product, type, unitsPerPack);
    const packLabel = unitsPerPack === 1 ? `${money(price)} c/u` : `Caja × ${unitsPerPack} · ${money(price)}`;
    return `<article class="cart-row"><div><h4>${esc(item.product.name)}</h4><small>${esc(item.variant)} · ${packLabel} · ${item.quantity * unitsPerPack} unidades</small><div class="cart-row-actions"><button data-cart-change="-1" data-key="${esc(item.key)}">−</button><span>${item.quantity}</span><button data-cart-change="1" data-key="${esc(item.key)}">+</button><button data-cart-remove data-key="${esc(item.key)}">Quitar</button></div></div><b>${money(price * item.quantity)}</b></article>`;
  }).join('') : '<div class="cart-empty">Tu carrito está vacío.<br>Añade productos para preparar tu pedido.</div>';
  updateDeliveryFields();
  $('#send-order').disabled = !orderAuthorization.allowed || !rows.length;
  renderPayment();
}
function setSaleType(type) {
  if (type === 'Detal' && config.allowRetailSales === false) type = 'Mayorista';
  if (type === 'Mayorista' && config.allowWholesaleBoxes === false) type = 'Detal';
  const previousKey = cartStorageKey();
  try { localStorage.setItem(previousKey, JSON.stringify(cart)); }
  catch (error) { console.warn('No se pudo guardar el carrito anterior.', error); }
  $('#sale-type').value = type;
  document.querySelectorAll('[data-price-mode]').forEach(button => {
    const selected = button.dataset.priceMode === type;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  loadCart();
  renderProducts();
  renderCart();
  refreshOrderAccess();
}
function cartKeyFor(sku, variant, unitsPerPack = 1) { return `${sku}::${variant}::${unitsPerPack}`; }
function addItem(card) {
  if (!orderAuthorization.allowed) return toast(orderAuthorization.authenticated
    ? 'Tu sesión está activa, pero esta cuenta no tiene permisos de compra para esta tienda.'
    : 'Inicia sesión para realizar pedidos; puedes seguir explorando la vitrina.');
  const product = products.find(item => item.sku === card.dataset.sku);
  if (!product) return;
  const variant = $('.variant-choice', card).value;
  const unitsPerPack = Number($('.pack-choice', card)?.value) || 1;
  const quantity = Number($('.quantity-choice', card).value);
  if (!Number.isInteger(quantity) || quantity < 1) return toast('Ingresa una cantidad válida.');
  const key = cartKeyFor(product.sku, variant, unitsPerPack);
  const next = (cart[key]?.quantity || 0) + quantity;
  if (next * unitsPerPack > product.stock) return toast(`Solo quedan ${product.stock} unidades.`);
  cart[key] = { key, sku: product.sku, variant, unitsPerPack, quantity: next };
  saveCart();
  toast('Producto añadido al pedido.');
}
function phoneUrl(message) {
  const phone = String(config.whatsapp || '').replace(/\D/g, '');
  if (!phone) return '';
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}
function renderPayment() {
  const methodSelect = $('#order-payment-method');
  const wompiOption = methodSelect.querySelector('option[value="wompi"]');
  const transferOption = methodSelect.querySelector('option[value="transferencia"]');
  const paymentLink = config.paymentProvider === 'bold' ? normalizePublicLink(config.paymentLink) : '';
  const onlineEnabled = config.paymentProvider === 'wompi' && config.paymentOnlineEnabled === true;
  const manualEnabled = config.paymentManualEnabled !== false || Boolean(paymentLink);
  wompiOption.hidden = !onlineEnabled;
  wompiOption.disabled = !onlineEnabled;
  transferOption.hidden = !manualEnabled;
  transferOption.disabled = !manualEnabled;
  if (methodSelect.value === 'wompi' && !onlineEnabled || methodSelect.value === 'transferencia' && !manualEnabled) {
    methodSelect.value = manualEnabled ? 'transferencia' : 'contra_entrega';
  }

  const block = $('#payment-block');
  const account = config.paymentAccount || '';
  const qrUrl = normalizePublicImageUrl(config.paymentQrUrl);
  const transferSelected = methodSelect.value === 'transferencia';
  const onlineSelected = methodSelect.value === 'wompi';
  block.classList.toggle('hidden', !(transferSelected && (account || paymentLink || qrUrl)));
  $('#payment-method-label').textContent = paymentLink ? 'Enlace externo · Bold (verificación manual)' : 'Cuenta Móvil / transferencia';
  $('#payment-account').textContent = account;
  $('#payment-account').classList.toggle('hidden', !account);
  $('#payment-instructions').textContent = config.paymentInstructions || '';
  const qr = $('#payment-qr');
  qr.classList.toggle('hidden', !(transferSelected && qrUrl));
  if (qrUrl && qr.src !== qrUrl) {
    qr.src = qrUrl;
    qr.onerror = () => qr.classList.add('hidden');
  } else if (!qrUrl) {
    qr.removeAttribute('src');
  }
  $('#payment-public-link').href = paymentLink || '#';
  $('#payment-public-link').classList.toggle('hidden', !paymentLink);
  $('#copy-payment').classList.toggle('hidden', !account);
  $('#payment-receipt-note').textContent = paymentLink
    ? 'Este enlace externo no confirma el pago ni fija el total; la tienda debe verificar el ingreso.'
    : config.paymentReceiptWhatsapp
      ? 'El pedido queda pendiente hasta que la tienda confirme el ingreso; envía el comprobante por WhatsApp.'
      : 'El pedido queda pendiente hasta que la tienda confirme el ingreso.';

  const rows = cartRows();
  const saleType = $('#sale-type').value;
  const productsTotal = rows.reduce((sum, item) =>
    sum + activePrice(item.product, saleType, item.unitsPerPack) * item.quantity, 0);
  const deliveryFee = Number($('#delivery-fee').textContent.replace(/\D/g, '')) || 0;
  const feePercent = Number(config.paymentFeePercent) || 0;
  const fixedFee = Number(config.paymentFeeFixedCop) || 0;
  const gatewayFee = Math.round((productsTotal + deliveryFee) * feePercent / 100) + fixedFee;
  const gatewayTotal = productsTotal + deliveryFee + gatewayFee;
  $('#payment-gateway-fee-row').classList.toggle('hidden', !onlineSelected);
  $('#payment-total-row').classList.toggle('hidden', !onlineSelected);
  $('#payment-online-note').classList.toggle('hidden', !onlineSelected);
  $('#payment-gateway-fee').textContent = money(gatewayFee);
  $('#payment-total').textContent = money(gatewayTotal);
  $('#send-order').textContent = onlineSelected
    ? 'Continuar al checkout seguro →'
    : 'Confirmar pedido por WhatsApp ↗';
}
async function retryStoreWompiPayment() {
  const trackingCode = pendingStorePaymentTrackingCode;
  if (!trackingCode) return;
  const button = $('#quote-payment-retry');
  const note = $('#quote-payment-error');
  button.disabled = true;
  if (note) note.textContent = 'Validando el pedido y preparando el checkout seguro…';
  try {
    const redirectUrl = new URL('seguimiento/', location.href);
    redirectUrl.searchParams.set('tienda', config.slug);
    redirectUrl.searchParams.set('codigo', trackingCode);
    const checkout = await postAction({
      action: 'createStoreWompiCheckout',
      token: orderToken(),
      trackingCode,
      redirectUrl: redirectUrl.href
    });
    if (!checkout.checkoutUrl) throw new Error('Wompi no devolvió un enlace de checkout.');
    location.assign(checkout.checkoutUrl);
  } catch (error) {
    if (note) note.textContent = `No se pudo abrir el pago: ${error.message}. El pedido sigue pendiente y no se ha cobrado.`;
  } finally {
    button.disabled = false;
  }
}
async function sendOrder() {
  const access = await refreshOrderAccess();
  if (!access.allowed) {
    if (access.isRoot) return toast('La cuenta raíz no puede comprar a su propia tienda.');
    return toast(access.authenticated
      ? 'Tu sesión está activa; verifica el permiso o vínculo requerido para pedir.'
      : 'Inicia sesión para realizar pedidos; puedes seguir explorando la vitrina.');
  }
  const rows = cartRows();
  if (!rows.length) return toast('Añade productos antes de enviar el pedido.');
  if ($('#fulfillment-type').value === 'delivery') {
    if (!deliveryZones.length) return toast('Esta tienda aún no tiene zonas de domicilio activas.');
    if (!$('#delivery-zone').value) return toast('Selecciona una zona de entrega.');
    if (!$('#delivery-address').value.trim()) return toast('Escribe la dirección de entrega.');
    if (customerProfile.phone.replace(/\D/g, '').length < 7 || customerProfile.phone.replace(/\D/g, '').length > 15) {
      pendingQuote = true;
      openCustomerDialog();
      $('#customer-note').textContent = 'Ingresa un WhatsApp válido de 7 a 15 dígitos para recibir cambios de tu domicilio.';
      return;
    }
    if (locationMode() === 'live' && !$('#live-location-consent').checked) {
      return toast('Confirma tu consentimiento para compartir ubicación durante la entrega activa.');
    }
    if (locationMode() === 'current' && !customerLocation) {
      return toast('Captura tu ubicación actual o selecciona manualmente un pin en el mapa.');
    }
  }
  if (config.requireCustomerDetails && (!customerProfile.name || !customerProfile.phone)) {
    pendingQuote = true;
    openCustomerDialog();
    return;
  }
  return createQuote();
}
async function createQuote() {
  const rows = cartRows();
  if (!rows.length) return toast('Añade productos antes de enviar el pedido.');
  const button = $('#send-order');
  button.disabled = true;
  try {
    const type = $('#sale-type').value;
    const fulfillmentType = $('#fulfillment-type').value;
    const zone = deliveryZones.find(item => item.id === $('#delivery-zone').value);
    const delivery = await postAction({
      action: 'createDelivery',
      token: orderToken(),
      storeSlug: config.slug,
      customerName: customerProfile.name,
      customerPhone: customerProfile.phone,
      saleType: type,
      notes: quoteReference,
      fulfillmentType,
      paymentMethod: $('#order-payment-method').value,
      zoneId: fulfillmentType === 'delivery' ? zone?.id : null,
      address: fulfillmentType === 'delivery' ? $('#delivery-address').value.trim() : '',
      customerLat: fulfillmentType === 'delivery' ? customerLocation?.lat ?? null : null,
      customerLng: fulfillmentType === 'delivery' ? customerLocation?.lng ?? null : null,
      pickupPointId: $('#pickup-point').value || null,
      customerLocationMode: fulfillmentType === 'delivery' ? locationMode() : 'pickup',
      customerReference: fulfillmentType === 'delivery' ? $('#delivery-reference').value.trim() : '',
      items: rows.map(item => ({ sku: item.sku, variant: item.variant, quantity: item.quantity, unitsPerPack: item.unitsPerPack || 1 }))
    });
    if (fulfillmentType === 'delivery' && locationMode() === 'live') {
      startCustomerLocationSharing(delivery.tracking_code, orderToken());
    }
    await loadCustomerOrders();
    const quoteItems = Array.isArray(delivery.quote_items) ? delivery.quote_items : [];
    const total = Number(delivery.order_total) || 0;
    const estimatedFee = Number(delivery.estimated_fee) || 0;
    const paymentMethod = delivery.payment_method === 'contra_entrega' ? 'Contra entrega'
      : delivery.payment_method === 'wompi' ? 'Checkout virtual Wompi'
        : 'Transferencia / QR';
    const fulfillment = delivery.fulfillment_type === 'pickup'
      ? 'Recoger en tienda · $0'
      : `Domicilio · ${delivery.zone_name || zone?.name || 'Zona seleccionada'} · tarifa estimada ${money(estimatedFee)}`;
    const customerLine = customerProfile.name
      ? `Cliente: ${customerProfile.name} · ${customerProfile.phone}`
      : customerProfile.phone ? `WhatsApp: ${customerProfile.phone}` : 'Cliente: Sin datos registrados';
    const lines = quoteItems.map(item =>
      `• ${item.sku} | ${item.name} | ${item.variant} | ${item.pack_label || 'Unidad'}${item.pack_count > 1 ? ` × ${item.pack_count}` : ''} | Cant: ${item.quantity} | Subtotal: ${money(item.subtotal)}`
    );
    const payment = delivery.payment_method === 'transferencia' && config.paymentAccount
      ? `\n\nTRANSFERENCIA: ${config.paymentAccount}${config.paymentInstructions ? `\n${config.paymentInstructions}` : ''}${config.paymentReceiptWhatsapp ? '\nEnviaré el comprobante por este WhatsApp.' : ''}\nPedido pendiente hasta la verificación de la tienda.`
      : delivery.payment_method === 'transferencia' && config.paymentProvider === 'bold' && config.paymentLink
        ? `\n\nENLACE EXTERNO BOLD (requiere verificación manual): ${normalizePublicLink(config.paymentLink)}`
      : '';
    const trackingUrl = new URL('seguimiento/', new URL('./', location.href));
    trackingUrl.searchParams.set('codigo', delivery.tracking_code);
    trackingUrl.searchParams.set('tienda', config.slug);
    const mapUrl = fulfillmentType === 'delivery' && customerLocation
      ? `https://maps.google.com/?q=${customerLocation.lat},${customerLocation.lng}`
      : '';
    const collectionTotal = total + estimatedFee;
    let paymentCheckoutError = '';
    pendingStorePaymentTrackingCode = delivery.payment_method === 'wompi' ? delivery.tracking_code : '';
    if (delivery.payment_method === 'wompi') {
      try {
        const redirectUrl = new URL('seguimiento/', location.href);
        redirectUrl.searchParams.set('tienda', config.slug);
        redirectUrl.searchParams.set('codigo', delivery.tracking_code);
        const checkout = await postAction({
          action: 'createStoreWompiCheckout',
          token: orderToken(),
          trackingCode: delivery.tracking_code,
          redirectUrl: redirectUrl.href
        });
        if (!checkout.checkoutUrl) throw new Error('Wompi no devolvió un enlace de checkout.');
        location.assign(checkout.checkoutUrl);
        return;
      } catch (error) {
        paymentCheckoutError = error.message || 'No se pudo abrir el checkout Wompi.';
      }
    }
    const gatewayFee = Math.round((total + estimatedFee) * (Number(config.paymentFeePercent) || 0) / 100)
      + (Number(config.paymentFeeFixedCop) || 0);
    const gatewayTotal = total + estimatedFee + gatewayFee;
    const paymentCheckoutNote = delivery.payment_method === 'wompi'
      ? `<div class="payment-block"><span>Checkout de ventas · Wompi</span><p id="quote-payment-error">${esc(paymentCheckoutError ? `No se pudo abrir el pago: ${paymentCheckoutError}. El pedido sigue pendiente y no se ha cobrado.` : 'El pedido espera el checkout seguro de esta tienda.')}</p><p>Subtotal ${money(total)} · entrega ${money(estimatedFee)} · tarifa estimada ${money(gatewayFee)} · total estimado ${money(gatewayTotal)}.</p><small>El pedido permanece pendiente hasta la confirmación firmada de Wompi.</small></div>`
      : delivery.payment_method === 'transferencia' && (config.paymentAccount || config.paymentQrUrl)
        ? `<div class="payment-block"><span>Transferencia / QR manual</span><b>${esc(config.paymentAccount || '')}</b><p>${esc(config.paymentInstructions || '')}</p>${config.paymentQrUrl ? `<img class="payment-qr" src="${esc(normalizePublicImageUrl(config.paymentQrUrl))}" alt="QR de transferencia de esta tienda">` : ''}<small>El pedido queda pendiente hasta que la tienda confirme el ingreso.</small></div>`
        : delivery.payment_method === 'transferencia' && config.paymentProvider === 'bold' && config.paymentLink
          ? `<div class="payment-block"><span>Enlace externo · Bold</span><p><a href="${esc(normalizePublicLink(config.paymentLink))}" target="_blank" rel="noopener">Abrir enlace externo ↗</a></p><small>El total no se envía al enlace y el pago requiere verificación manual.</small></div>`
          : '';
    lastQuoteText = `Pedido ${delivery.quote_number} · ${config.storeName}\nTienda: ${config.slug}\n${customerLine}${delivery.notes ? `\nNota: ${delivery.notes}` : ''}\nCompra: ${type === 'Mayorista' ? 'Mayorista' : 'Detal'}\n\n${lines.join('\n')}\n\nTOTAL PRODUCTOS: ${money(total)}\nEntrega: ${fulfillment}\nPago: ${paymentMethod}${delivery.payment_method === 'wompi' ? `\nTarifa estimada: ${money(gatewayFee)}\nTotal estimado a pagar: ${money(gatewayTotal)}` : ''}${delivery.payment_method === 'contra_entrega' ? `\nValor estimado a cobrar: ${money(collectionTotal)}` : ''}${mapUrl ? `\nUbicación: ${mapUrl}` : ''}\nSeguimiento: ${trackingUrl.href}${payment}${paymentCheckoutError ? `\nNo se pudo abrir Wompi: ${paymentCheckoutError}\nEl pedido sigue pendiente y no se ha cobrado.` : ''}\nPrecio, disponibilidad y tarifa sujetos a confirmación.`;
    $('#quote-result-content').innerHTML = `<p class="quote-number">${esc(delivery.quote_number)} · ${esc(config.slug)}</p><p>${esc(customerLine)}</p>${delivery.notes ? `<p class="quote-reference">${esc(delivery.notes)}</p>` : ''}<p class="quote-sale-type">${type === 'Mayorista' ? 'Precio mayorista' : 'Precio al detal'} · ${esc(fulfillment)}</p><div class="quote-items">${quoteItems.map(item => `<div><span>${Number(item.quantity)} × ${esc(item.name)}<small>${esc(item.sku)} · ${esc(item.variant)}</small></span><b>${money(item.subtotal)}</b></div>`).join('')}</div><p class="quote-total"><span>Total productos</span><b>${money(total)}</b></p><p>Pago: ${esc(paymentMethod)}${delivery.payment_method === 'contra_entrega' ? ` · Estimado a cobrar ${money(collectionTotal)}` : ''}</p>${delivery.payment_method === 'wompi' ? `<p class="quote-total"><span>Comisión estimada</span><b>${money(gatewayFee)}</b></p><p class="quote-total"><span>Total estimado a pagar</span><b>${money(gatewayTotal)}</b></p>` : ''}${mapUrl ? `<p><a href="${esc(mapUrl)}" target="_blank" rel="noopener">Abrir ubicación en Google Maps ↗</a></p>` : ''}<p>Código de seguimiento: <b>${esc(delivery.tracking_code)}</b><br><a href="${esc(trackingUrl.href)}" target="_blank" rel="noopener">Consultar seguimiento ↗</a></p>${paymentCheckoutNote}`;
    $('[data-store-slug]').textContent = `TIENDA · ${config.slug}`;
    const logo = $('#quote-store-logo');
    const mark = $('#quote-store-mark');
    if (config.logo) {
      logo.src = config.logo;
      logo.alt = `Logo de ${config.storeName}`;
      logo.classList.remove('hidden');
      mark.classList.add('hidden');
      logo.onerror = () => {
        logo.classList.add('hidden');
        mark.textContent = config.initials || 'NTW';
        mark.classList.remove('hidden');
      };
    } else {
      logo.removeAttribute('src');
      logo.classList.add('hidden');
      mark.textContent = config.initials || 'NTW';
      mark.classList.remove('hidden');
    }
    const whatsappUrl = phoneUrl(lastQuoteText);
    $('#quote-whatsapp').href = whatsappUrl || '#';
    $('#quote-whatsapp').setAttribute('aria-disabled', String(!whatsappUrl));
    $('#quote-payment-retry').classList.toggle('hidden', !paymentCheckoutError);
    toggleDrawer(false);
    $('#quote-result-dialog').showModal();
    quoteReference = '';
    pendingQuote = false;
    pendingPromotion = null;
  } catch (error) {
    toast(error.message || 'No se pudo crear la cotización.');
  } finally {
    button.disabled = false;
  }
}
function openCustomerDialog() {
  const form = $('#customer-form');
  form.elements.name.value = customerProfile.name;
  form.elements.phone.value = customerProfile.phone;
  form.elements.reference.value = quoteReference;
  const deliveryRequiresPhone = pendingQuote && $('#fulfillment-type').value === 'delivery';
  form.elements.name.required = config.requireCustomerDetails;
  form.elements.phone.required = config.requireCustomerDetails || deliveryRequiresPhone;
  $('#customer-skip').classList.toggle('hidden', config.requireCustomerDetails || deliveryRequiresPhone);
  $('#customer-note').textContent = deliveryRequiresPhone
    ? 'Ingresa un WhatsApp válido de 7 a 15 dígitos para recibir actualizaciones.'
    : config.requireCustomerDetails ? 'Completa nombre y WhatsApp para continuar.' : '';
  $('#customer-dialog').showModal();
}
function saveCustomerProfile() {
  const form = $('#customer-form');
  const name = form.elements.name.value.trim();
  const phone = form.elements.phone.value.replace(/\D/g, '');
  const phoneRequired = config.requireCustomerDetails || (pendingQuote && $('#fulfillment-type').value === 'delivery');
  if ((config.requireCustomerDetails && !name) || (phoneRequired && (phone.length < 7 || phone.length > 15))
    || (phone && (phone.length < 7 || phone.length > 15))) {
    $('#customer-note').textContent = phoneRequired
      ? 'Ingresa un WhatsApp válido de 7 a 15 dígitos para continuar.'
      : 'Ingresa nombre y un WhatsApp válido de 7 a 15 dígitos.';
    return false;
  }
  customerProfile = name || phone ? { name, phone } : { name: '', phone: '' };
  quoteReference = form.elements.reference.value.trim();
  try {
    if (customerProfile.name || customerProfile.phone) {
      localStorage.setItem(customerStorageKey(), JSON.stringify({ ...customerProfile, slug: config.slug }));
    } else {
      localStorage.removeItem(customerStorageKey());
    }
  } catch (error) {
    console.warn('No se pudo guardar el perfil del cliente en este navegador.', error);
    toast('Datos usados solo para esta cotización; no se pudieron guardar en este navegador.');
  }
  renderCustomerProfile();
  $('#customer-dialog').close();
  $('#customer-note').textContent = '';
  if (pendingPromotion) {
    const { promotionId, tierIndex } = pendingPromotion;
    const promotion = promotions.find(item => item.id === promotionId);
    const tier = promotion?.priceTiers[tierIndex];
    pendingPromotion = null;
    if (promotion && tier) sendPromotionRequest(promotion, tier, tierIndex);
  } else if (pendingQuote) createQuote();
  return true;
}
function forgetCustomerProfile() {
  try {
    localStorage.removeItem(customerStorageKey());
  } catch (error) {
    console.warn('No se pudo borrar el perfil del navegador.', error);
    toast('No se pudo borrar el perfil guardado en este navegador.');
    return;
  }
  customerProfile = { name: '', phone: '' };
  renderCustomerProfile();
  toast('Se borraron tus datos guardados en este navegador.');
}
function chatLink(message = 'Hola, tengo una consulta sobre el catálogo de Nico the World.') {
  $('#chat-whatsapp').href = phoneUrl(message) || '#';
}
function applyStoreBrand() {
  document.querySelectorAll('[data-store-name]').forEach(node => { node.textContent = config.storeName || 'Nico the World'; });
  document.querySelectorAll('.brand-mark').forEach(node => { node.textContent = config.initials || 'NTW'; });
  const logoNodes = [
    [$('#store-logo'), $('#store-mark')],
    [$('#footer-store-logo'), $('#footer-store-mark')]
  ];
  logoNodes.forEach(([logo, mark]) => {
    if (config.logo) {
      logo.src = config.logo;
      logo.alt = `Logo de ${config.storeName || 'la tienda'}`;
      logo.onerror = () => {
        logo.classList.add('hidden');
        mark.classList.remove('hidden');
      };
      mark.classList.add('hidden');
      logo.classList.remove('hidden');
    } else {
      logo.removeAttribute('src');
      logo.alt = '';
      mark.classList.remove('hidden');
      logo.classList.add('hidden');
    }
  });
  $('#store-banner-title').textContent = config.bannerTitle || 'Tu tienda, a tu estilo.';
  $('#store-banner-subtitle').textContent = config.bannerSubtitle || 'Productos seleccionados, precios claros y disponibilidad actualizada.';
  $('[data-footer-note]').textContent = config.footer || 'Vape shop · Venta exclusiva para mayores de edad.';
  const footerPhone = String(config.whatsapp || '').replace(/\D/g, '');
  const footerWhatsApp = $('[data-footer-whatsapp]');
  footerWhatsApp.href = footerPhone ? `https://wa.me/${footerPhone}?text=${encodeURIComponent(`Hola, quiero información de ${config.storeName || 'la tienda'}.`)}` : '#';
  footerWhatsApp.classList.toggle('hidden', !footerPhone);
  let hasSocialLink = false;
  [['instagram', config.instagramUrl], ['facebook', config.facebookUrl], ['tiktok', config.tiktokUrl], ['youtube', config.youtubeUrl]].forEach(([network, link]) => {
    const anchor = $(`[data-footer-social="${network}"]`);
    const safeLink = normalizePublicLink(link);
    anchor.href = safeLink || '#';
    anchor.classList.toggle('hidden', !safeLink);
    hasSocialLink = hasSocialLink || Boolean(safeLink);
  });
  $('[data-footer-social-empty]').classList.toggle('hidden', hasSocialLink);
  document.documentElement.dataset.brandFont = config.headingFont === 'rounded' ? 'rounded' : 'sans';
  let textureUrl = '';
  try {
    const candidate = new URL(normalizePublicImageUrl(config.textureUrl));
    if (candidate.protocol === 'https:' || candidate.origin === location.origin) textureUrl = candidate.href;
  } catch { /* An unset or invalid optional texture is omitted. */ }
  document.documentElement.style.setProperty('--brand-texture-image', textureUrl ? `url(${JSON.stringify(textureUrl)})` : 'none');
  document.body.classList.toggle('brand-texture-enabled', Boolean(textureUrl));
  const productsLabel = $('#store-products-label');
  if (productsLabel) productsLabel.textContent = `SELECCIÓN ${config.initials || 'NTW'}`;
  $('#hero-sticker-initials').textContent = config.initials || 'NTW';
  const heroArt = $('#hero-art');
  const heroImage = $('#hero-product-image');
  const heroVideo = $('#hero-product-video');
  const heroFrame = $('#hero-product-frame');
  const heroLayer = $('#hero-media-layer');
  const heroSection = heroArt.closest('.hero');
  const clearHeroMedia = () => {
    heroSection.classList.remove('has-hero-media');
    heroLayer.classList.add('hidden');
    heroArt.classList.remove('hidden');
    heroImage.hidden = true;
    heroImage.removeAttribute('src');
    heroVideo.pause();
    heroVideo.hidden = true;
    heroVideo.removeAttribute('src');
    heroFrame.hidden = true;
    heroFrame.removeAttribute('src');
  };
  clearHeroMedia();
  const heroMediaType = config.heroMediaType || getHeroMediaType(config.heroImageUrl);
  if (config.heroImageUrl && heroMediaType === 'video') {
    const embedUrl = getPromotionVideoEmbedUrl(config.heroImageUrl);
    const videoUrl = getPromotionVideoFileUrl(config.heroImageUrl);
    if (embedUrl) {
      const safeEmbed = new URL(embedUrl);
      if (safeEmbed.hostname === 'www.youtube-nocookie.com') {
        const videoId = safeEmbed.pathname.split('/').filter(Boolean).pop();
        safeEmbed.searchParams.set('autoplay', '1');
        safeEmbed.searchParams.set('mute', '1');
        safeEmbed.searchParams.set('controls', '0');
        safeEmbed.searchParams.set('loop', '1');
        safeEmbed.searchParams.set('playlist', videoId);
        safeEmbed.searchParams.set('playsinline', '1');
      } else if (safeEmbed.hostname === 'player.vimeo.com') {
        safeEmbed.searchParams.set('autoplay', '1');
        safeEmbed.searchParams.set('muted', '1');
        safeEmbed.searchParams.set('background', '1');
        safeEmbed.searchParams.set('loop', '1');
      }
      heroFrame.src = safeEmbed.href;
      heroFrame.hidden = false;
      heroLayer.classList.remove('hidden');
      heroArt.classList.add('hidden');
      heroSection.classList.add('has-hero-media');
    } else if (videoUrl) {
      heroVideo.src = videoUrl;
      heroVideo.hidden = false;
      heroLayer.classList.remove('hidden');
      heroArt.classList.add('hidden');
      heroSection.classList.add('has-hero-media');
      heroVideo.onerror = () => {
        clearHeroMedia();
        console.warn('No se pudo reproducir el video de portada.');
      };
    }
  } else if (config.heroImageUrl) {
    try {
      const candidate = new URL(normalizePublicImageUrl(config.heroImageUrl));
      if (candidate.protocol === 'https:' || candidate.origin === location.origin) {
        heroImage.src = candidate.href;
        heroImage.hidden = false;
        heroImage.onerror = () => {
          clearHeroMedia();
          console.warn('No se pudo cargar la imagen de portada.');
        };
        heroLayer.classList.remove('hidden');
        heroArt.classList.add('hidden');
        heroSection.classList.add('has-hero-media');
      }
    } catch { /* An unset or invalid hero URL keeps the default illustration. */ }
  }
  const homeContent = normalizePublicHomeContent(config.publicHomeContent);
  const publicHomeFeatures = $('#public-home-features');
  if (publicHomeFeatures) {
    publicHomeFeatures.innerHTML = homeContent.features.map((feature, index) =>
      `<article class="platform-feature-card"><span aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><h3>${esc(feature.title)}</h3><p>${esc(feature.description)}</p></article>`
    ).join('');
  }
  const homeCta = $('#store-hero-cta');
  homeCta.textContent = homeContent.ctaLabel;
  homeCta.dataset.action = homeContent.ctaAction;
  if (homeContent.ctaAction === 'products') {
    homeCta.href = '#productos';
  } else if (homeContent.ctaAction === 'login') {
    homeCta.href = '#account-dialog';
  } else {
    const businessRegistration = new URL('admin/', location.href);
    businessRegistration.searchParams.set('registro', 'negocio');
    businessRegistration.searchParams.set('ecosistema', config.slug);
    homeCta.href = businessRegistration.href;
  }
  document.documentElement.style.setProperty('--brand-primary', config.primaryColor || '#334155');
  document.documentElement.style.setProperty('--brand-accent', config.accentColor || '#C8F169');
  updateSeasonalPresentation();
  document.documentElement.dataset.storeLayout = config.storeLayout || 'cards';
}
function init() {
  $('#year').textContent = new Date().getFullYear();
  const pageParams = new URLSearchParams(location.search);
  audienceUI = initAudienceUI({
    storeSlug: pageParams.get('tienda') || pageParams.get('store') || 'nico-the-world',
    adminHref: 'admin/',
    homeHref: './',
    defaultAudience: 'personas'
  });
  window.addEventListener('ntw:customer-auth', event => {
    customerProfile = { name: event.detail.name || '', phone: event.detail.phone || '' };
    renderCustomerProfile();
    refreshOrderAccess();
    loadCustomerOrders();
  });
  window.addEventListener('ntw:account-auth', event => {
    if (!event.detail || !products.length) return;
    setSaleType(event.detail.isRoot ? 'Detal' : event.detail.accountType === 'business' ? 'Mayorista' : 'Detal');
    loadCustomerOrders();
  });
  window.addEventListener('ntw:customer-logout', () => {
    stopAllCustomerLocationSharing('');
    $('#customer-orders-section')?.classList.add('hidden');
    refreshOrderAccess();
  });
  $('#search')?.addEventListener('input', renderProducts);
  $('#brand')?.addEventListener('change', renderProducts);
  $('#category')?.addEventListener('change', renderProducts);
  const catalogToolbar = $('#catalog-toolbar');
  const searchToggle = $('#catalog-search-toggle');
  const collapsedKey = 'ntw-catalog-search-collapsed';
  let searchCollapsed = false;
  try { searchCollapsed = localStorage.getItem(collapsedKey) === 'true'; } catch {}
  const applySearchCollapsed = () => {
    if (!catalogToolbar || !searchToggle) return;
    catalogToolbar.classList.toggle('is-collapsed', searchCollapsed);
    searchToggle.setAttribute('aria-expanded', String(!searchCollapsed));
    searchToggle.setAttribute('aria-label', searchCollapsed ? 'Mostrar buscador' : 'Ocultar buscador');
    searchToggle.textContent = searchCollapsed ? '▾' : '▴';
  };
  applySearchCollapsed();
  searchToggle?.addEventListener('click', () => {
    searchCollapsed = !searchCollapsed;
    try { localStorage.setItem(collapsedKey, String(searchCollapsed)); } catch {}
    applySearchCollapsed();
  });
  $('#store-hero-cta').addEventListener('click', event => {
    if (event.currentTarget.dataset.action !== 'login') return;
    event.preventDefault();
    audienceUI?.openAccount('login');
  });
  $('#products').addEventListener('click', event => {
    const button = event.target.closest('[data-add]');
    if (button) addItem(button.closest('[data-sku]'));
  });
  $('#products').addEventListener('change', event => {
    if (event.target.matches('.pack-choice')) renderProducts();
  });
  $('#store-promotions').addEventListener('click', event => {
    const button = event.target.closest('[data-request-promotion]');
    if (button) requestPromotion(button.dataset.requestPromotion, button.closest('[data-public-promotion]'));
  });
  $('#sale-type').addEventListener('change', () => {
    setSaleType($('#sale-type').value);
  });
  $('#fulfillment-type').addEventListener('change', updateDeliveryFields);
  $('#delivery-zone').addEventListener('change', updateDeliveryFields);
  $('#pickup-point').addEventListener('change', () => {
    updateDeliveryFields();
    renderPublicProfile();
  });
  document.querySelectorAll('[name="customer-location-mode"]').forEach(radio =>
    radio.addEventListener('change', updateCustomerLocationMode)
  );
  $('#order-payment-method').addEventListener('change', renderPayment);
  $('#use-location').addEventListener('click', requestCustomerLocation);
  $('#refresh-customer-orders')?.addEventListener('click', loadCustomerOrders);
  $('#customer-orders-list')?.addEventListener('click', event => {
    const button = event.target.closest('[data-stop-customer-location]');
    if (button) void stopCustomerLocationSharing(button.dataset.stopCustomerLocation, orderToken());
  });
  $('#open-cart').addEventListener('click', () => toggleDrawer(true));
  $('#purchase-access-action')?.addEventListener('click', async () => {
    if (orderAuthorization.isRoot) return location.assign('admin/');
    if ($('#sale-type').value === 'Mayorista') {
      const token = sessionStorage.getItem('ntw-admin-session-v3');
      if (!token) return location.assign('admin/');
      try {
        await postAction({ action: 'requestPurchaseRelationship', token, supplierSlug: config.slug });
        toast('Solicitud enviada. El proveedor debe aprobar el vínculo.');
        await refreshOrderAccess();
      } catch (error) {
        toast(error.message);
      }
      return;
    }
    audienceUI?.openAccount('login');
  });
  $('#close-cart').addEventListener('click', () => toggleDrawer(false));
  $('#backdrop').addEventListener('click', () => toggleDrawer(false));
  $('#send-order').addEventListener('click', sendOrder);
  $('#edit-customer').addEventListener('click', openCustomerDialog);
  $('#forget-customer').addEventListener('click', forgetCustomerProfile);
  $('#customer-form').addEventListener('submit', event => {
    event.preventDefault();
    saveCustomerProfile();
  });
  $('#customer-skip').addEventListener('click', () => {
    if (config.requireCustomerDetails) return;
    const promotionRequest = pendingPromotion;
    const quotePending = pendingQuote;
    pendingPromotion = null;
    pendingQuote = false;
    $('#customer-dialog').close();
    if (promotionRequest) {
      const promotion = getActivePromotions(publicSeasonalPromotions()).find(item => item.id === promotionRequest.promotionId);
      const tier = promotion?.priceTiers[promotionRequest.tierIndex];
      if (promotion && tier) sendPromotionRequest(promotion, tier, tierIndex);
    } else if (quotePending) createQuote();
  });
  document.querySelectorAll('[data-close-customer]').forEach(button =>
    button.addEventListener('click', () => {
      $('#customer-dialog').close();
      pendingQuote = false;
      pendingPromotion = null;
    })
  );
  $('#customer-dialog').addEventListener('close', () => {
    if ((!customerProfile.name && !customerProfile.phone)
      || (config.requireCustomerDetails && (!customerProfile.name || !customerProfile.phone))) {
      pendingQuote = false;
      pendingPromotion = null;
    }
  });
  document.querySelectorAll('[data-close-quote]').forEach(button =>
    button.addEventListener('click', () => $('#quote-result-dialog').close())
  );
  $('#quote-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(lastQuoteText);
      toast('Cotización copiada.');
    } catch {
      toast('No se pudo copiar. Selecciona el texto de la cotización.');
    }
  });
  $('#quote-payment-retry').addEventListener('click', retryStoreWompiPayment);
  $('#quote-print').addEventListener('click', () => window.print());
  $('#quote-whatsapp').addEventListener('click', event => {
    if (event.currentTarget.getAttribute('aria-disabled') === 'true') {
      event.preventDefault();
      toast('Configura el WhatsApp de esta tienda en Administración.');
    }
  });
  $('#copy-payment').addEventListener('click', async () => {
    if (!config.paymentAccount) return;
    try {
      await navigator.clipboard.writeText(config.paymentAccount);
      toast('Cuenta de pago copiada.');
    } catch {
      toast('No se pudo copiar. Selecciona la cuenta manualmente.');
    }
  });
  $('#whatsapp-business').addEventListener('click', event => {
    if (!config.whatsapp) { event.preventDefault(); toast('Configura el WhatsApp de la tienda en el panel.'); }
  });
  $('#chat-whatsapp').addEventListener('click', event => {
    if (!config.whatsapp) { event.preventDefault(); toast('Configura el WhatsApp de la tienda en el panel.'); }
  });
  const chatToggle = $('#chat-toggle');
  const chatPanel = $('#chat-panel');
  chatToggle.addEventListener('click', () => {
    const open = chatPanel.classList.contains('hidden');
    chatPanel.classList.toggle('hidden', !open);
    chatToggle.setAttribute('aria-expanded', String(open));
  });
  $('#chat-close').addEventListener('click', () => {
    chatPanel.classList.add('hidden');
    chatToggle.setAttribute('aria-expanded', 'false');
  });
  const chatAnswers = {
    mayorista: ['Para cotizar al por mayor, indícanos los productos y cantidades que necesitas.', 'Hola, quiero consultar precios y condiciones de compra al por mayor.'],
    sabores: ['Los sabores disponibles aparecen en cada producto del catálogo y se actualizan con el inventario.', 'Hola, ¿me confirman los sabores disponibles de los productos que me interesan?'],
    envios: ['La cobertura y el tiempo de envío se confirman según tu ciudad y disponibilidad.', 'Hola, quiero consultar cobertura y tiempos de envío para mi ciudad.']
  };
  document.querySelectorAll('[data-chat-question]').forEach(button => button.addEventListener('click', () => {
    const [answer, message] = chatAnswers[button.dataset.chatQuestion];
    $('#chat-answer').textContent = answer;
    chatLink(message);
  }));
  chatLink();
  renderPayment();
  $('#cart-lines').addEventListener('click', event => {
    const change = event.target.closest('[data-cart-change]');
    const remove = event.target.closest('[data-cart-remove]');
    const key = change?.dataset.key || remove?.dataset.key;
    if (!key || !cart[key]) return;
    if (remove) delete cart[key];
    else {
      const product = products.find(item => item.sku === cart[key].sku);
      const next = cart[key].quantity + Number(change.dataset.cartChange);
      const unitsPerPack = cart[key].unitsPerPack || 1;
      if (next <= 0) delete cart[key];
      else if (next * unitsPerPack > product.stock) return toast('No hay suficiente inventario.');
      else cart[key].quantity = next;
    }
    saveCart();
  });
  document.addEventListener('keydown', event => {
    if (!$('#drawer').classList.contains('open')) return;
    if (event.key === 'Escape') {
      toggleDrawer(false);
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...$('#drawer').querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled), a[href]')]
      .filter(element => element.getClientRects().length > 0);
    if (!focusable.length) return;
    if (event.shiftKey && document.activeElement === focusable[0]) {
      event.preventDefault();
      focusable.at(-1).focus();
    } else if (!event.shiftKey && document.activeElement === focusable.at(-1)) {
      event.preventDefault();
      focusable[0].focus();
    }
  });
  getPublicData().then(data => {
    products = data.products;
    upcomingItems = data.upcomingItems || [];
    config = data.config;
    loadStoreLocalData();
    formatter = new Intl.NumberFormat('es-CO', { style: 'currency', currency: config.currency || 'COP', maximumFractionDigits: 0 });
    applyStoreBrand();
    renderFilters();
    setSaleType(audienceUI.getAudience() === 'negocios' ? 'Mayorista' : 'Detal');
    renderPurchaseAccess();
    $('#whatsapp-business').href = phoneUrl('Hola, tengo un negocio y quiero consultar precios al por mayor.') || '#';
    chatLink();
    renderPayment();
    renderCart();
    if (data.demo) toast('Modo de prueba local · los pedidos son de muestra.');
    return loadPublicExtras().then(() => {
      if (orderToken()) loadCustomerOrders();
    }).finally(() => finishStoreLoading());
  }).catch(error => {
    const productCount = $('#product-count');
    if (productCount) productCount.textContent = 'CATÁLOGO NO DISPONIBLE';
    const emptyState = $('#empty');
    if (emptyState) emptyState.classList.remove('hidden');
    const emptyTitle = $('#empty h3');
    if (emptyTitle) emptyTitle.textContent = 'No se pudo cargar el inventario';
    const emptyText = $('#empty p');
    if (emptyText) emptyText.textContent = error.message;
    toast(error.message);
    finishStoreLoading();
  });
  window.setInterval(async () => {
    try {
      const data = await getPublicData();
      products = data.products;
      upcomingItems = data.upcomingItems || [];
      config = data.config;
      loadStoreLocalData();
      formatter = new Intl.NumberFormat('es-CO', { style: 'currency', currency: config.currency || 'COP', maximumFractionDigits: 0 });
      applyStoreBrand();
      renderFilters();
      renderProducts();
      $('#whatsapp-business').href = phoneUrl('Hola, tengo un negocio y quiero consultar precios al por mayor.') || '#';
      chatLink();
      renderPayment();
      renderCart();
      await refreshOrderAccess();
      await loadPublicExtras();
      if (orderToken()) await loadCustomerOrders();
    } catch (error) {
      console.warn('No se pudo actualizar el catálogo automáticamente.', error);
    }
  }, 30000);
  window.setInterval(() => {
    if (orderToken() && !document.hidden) loadCustomerOrders();
  }, 30000);
  window.addEventListener('beforeunload', () => {
    for (const watchId of customerLocationWatches.values()) navigator.geolocation?.clearWatch(watchId);
    stopAllCustomerLocationSharing('');
  });
  renderCart();
}
function toggleDrawer(open) {
  const drawer = $('#drawer');
  if (open && !drawer.classList.contains('open')) toggleDrawer.previousFocus = document.activeElement;
  drawer.classList.toggle('open', open);
  drawer.inert = !open;
  drawer.setAttribute('aria-hidden', String(!open));
  $('#backdrop').classList.toggle('open', open);
  document.body.style.overflow = open ? 'hidden' : '';
  if (open) $('#close-cart').focus();
  else toggleDrawer.previousFocus?.focus?.();
}

function finishStoreLoading(timeout = 5000) {
  const criticalImages = [...document.querySelectorAll('.storefront-page .brand-logo:not([hidden])')]
    .filter(image => !image.classList.contains('hidden'));
  const imagesReady = criticalImages.length
    ? Promise.all(criticalImages.map(image => {
        if (image.complete && image.naturalWidth > 0) return Promise.resolve();
        return new Promise(resolve => {
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', resolve, { once: true });
        });
      }))
    : Promise.resolve();
  return Promise.race([
    Promise.all([
      document.readyState === 'complete'
        ? Promise.resolve()
        : new Promise(resolve => window.addEventListener('load', resolve, { once: true })),
      imagesReady
    ]),
    new Promise(resolve => window.setTimeout(resolve, timeout))
  ]).finally(() => window.ntwHideAppLoader?.());
}
document.addEventListener('DOMContentLoaded', init);
