import { applyBrandContrast, getPromotionVideoEmbedUrl, getPromotionVideoFileUrl, getPublicData, getPublicPromotions, normalizeCanvaCatalogUrl, normalizePromotionMediaUrl, normalizePublicHomeContent, normalizePublicImageUrl, normalizePublicLink, postAction } from './api.js?v=20261231r51';
import { initAudienceUI } from './audience.js?v=20261231r51';
import { applySeasonalPresentation, getActivePromotions, getSeasonalExperience } from './seasonal.js?v=20261228r1';
import { loadStoreTheme } from './store-theme.js?v=20261231r51';

const $ = selector => document.querySelector(selector);
let products = [];
let promotions = [];
let upcomingItems = [];
let config = {};
let mode = 'wholesale';
let layout = 'tarjetas-ntw';
let money = value => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(value) || 0);
function esc(value = '') { return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }
function toast(text) {
  const node = $('#toast');
  node.textContent = text;
  node.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 2500);
}
function productVideoButton(product) {
  return product.video
    ? `<button class="small-action product-video-button" type="button" data-product-video="${esc(product.sku)}">Ver video ↗</button>`
    : '';
}
function productPromotionSummary(product) {
  return getActivePromotions(publicSeasonalPromotions()).filter(promotion => promotion.productSku === product.sku).map(promotion =>
    `<small class="catalog-promo-summary">${esc(promotion.promoTag || promotion.title)} · ${(promotion.priceTiers || []).map(tier => `${Number(tier.quantity) || 1} x ${money(tier.price)}`).join(' / ')}</small>`
  ).join('');
}
function openProductVideo(sku) {
  const product = products.find(item => item.sku === sku);
  if (!product?.video) return;
  let videoUrl = '';
  try {
    videoUrl = normalizePromotionMediaUrl(product.video, 'video');
  } catch (error) {
    toast(error.message);
    return;
  }
  const embedUrl = getPromotionVideoEmbedUrl(videoUrl);
  const fileUrl = getPromotionVideoFileUrl(videoUrl);
  $('#product-video-title').textContent = product.name;
  $('#product-video-content').innerHTML = embedUrl
    ? `<iframe src="${esc(embedUrl)}" title="Video de ${esc(product.name)}" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-presentation" allow="fullscreen"></iframe>`
    : fileUrl
      ? `<video src="${esc(fileUrl)}" controls playsinline preload="metadata"></video>`
      : `<a class="button button-outline" href="${esc(videoUrl)}" target="_blank" rel="noopener noreferrer">Abrir video ↗</a>`;
  $('#product-video-dialog').showModal();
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
  const section = $('#catalog-promotions-section');
  const showPromotions = normalizePublicHomeContent(config.publicHomeContent).sections.showPromotions;
  const visiblePromotions = publicSeasonalPromotions();
  const seasonal = getSeasonalExperience(config.seasonalMode, visiblePromotions);
  const activePromotions = getActivePromotions(visiblePromotions);
  section.classList.toggle('hidden', !showPromotions || !activePromotions.length);
  $('#catalog-promotions').innerHTML = activePromotions.map(promotion => {
    const media = promotionMediaMarkup(promotion);
    const linkedProduct = products.find(product => product.sku === promotion.productSku);
    const regular = linkedProduct
      ? `<p>Precio regular: ${money(mode === 'retail' ? linkedProduct.retail : linkedProduct.wholesale)}</p>`
      : '';
    const tiers = promotion.priceTiers.map((tier, index) => `<option value="${index}">${Number(tier.quantity) || 1} x ${money(tier.price)}${tier.label ? ` · ${esc(tier.label)}` : ''}</option>`).join('');
    return `<article class="promotion-card ${seasonal.isBlackFriday ? 'is-black-friday' : ''}" data-public-promotion="${esc(promotion.id)}"><div class="promotion-media">${media}</div><div class="promotion-copy">${seasonal.isBlackFriday ? '<span class="campaign-offer-badge">VIERNES NEGRO · OFERTA ACTIVA</span>' : ''}${promotion.promoTag ? `<span class="campaign-offer-badge">${esc(promotion.promoTag)}</span>` : ''}<span class="eyebrow">PROMOCIÓN DESTACADA</span><h3>${esc(promotion.title)}</h3>${promotion.productName ? `<p>${esc(promotion.productName)}${promotion.productSku ? ` · ${esc(promotion.productSku)}` : ''}</p>` : ''}${regular}<label>Elige una escala<select data-promotion-tier>${tiers}</select></label><button class="button button-lime full-button" type="button" data-request-promotion="${esc(promotion.id)}" ${linkedProduct ? '' : 'disabled'}>Cotizar esta promoción ↗</button></div></article>`;
  }).join('');
}
function publicSeasonalPromotions() {
  return normalizePublicHomeContent(config.publicHomeContent).sections.showPromotions ? promotions : [];
}
async function requestPromotion(promotionId, card) {
  const promotion = getActivePromotions(promotions).find(item => item.id === promotionId);
  const tierIndex = Number($('[data-promotion-tier]', card)?.value) || 0;
  const tier = promotion?.priceTiers[tierIndex] || promotion?.priceTiers[0];
  const phone = String(config.whatsapp || '').replace(/\D/g, '');
  if (!promotion || !tier) return;
  const wholesale = mode === 'wholesale';
  const token = wholesale
    ? sessionStorage.getItem('ntw-admin-session-v3') || ''
    : sessionStorage.getItem(`ntw-person-session-v1:${config.slug}`) || '';
  if (!token) {
    toast('Inicia sesión para solicitar una promoción.');
    if (wholesale) {
      location.assign('../admin/');
      return;
    }
    const loginUrl = new URL('../ingreso/', location.href);
    loginUrl.searchParams.set('acceso', 'login');
    loginUrl.searchParams.set('audiencia', 'personas');
    loginUrl.searchParams.set('tienda', config.slug);
    location.assign(loginUrl.href);
    return;
  }
  let access;
  try {
    access = await postAction({
      action: 'orderAccess',
      token,
      storeSlug: config.slug,
      saleType: wholesale ? 'Mayorista' : 'Detal'
    });
  } catch (error) {
    toast(error.message || 'No se pudo validar la sesión de compra.');
    return;
  }
  if (!access.allowed) return toast('Tu cuenta no tiene un vínculo activo para solicitar pedidos a esta tienda.');
  if (!phone) return toast('Configura el WhatsApp de esta tienda en Administración.');
  let customerName = '';
  let customerPhone = '';
  try {
    const stored = JSON.parse(localStorage.getItem(`ntw-customer-profile-v1:${encodeURIComponent(config.slug)}`) || '{}');
    if (stored.slug === config.slug) {
      customerName = String(stored.name || '');
      customerPhone = String(stored.phone || '').replace(/\D/g, '');
    }
  } catch (error) {
    console.warn('No se pudo leer el perfil local del cliente.', error);
  }
  const product = products.find(item => item.sku === promotion.productSku);
  if (!product) return toast('Vincula esta promoción a un producto activo para validar precio y stock.');
  if (config.requireCustomerDetails && (!customerName || customerPhone.length < 7)) {
    toast('Completa tus datos desde la tienda para cotizar esta promoción.');
    const storefront = new URL('../', location.href);
    storefront.searchParams.set('tienda', config.slug);
    location.assign(storefront.href);
    return;
  }
  try {
    const quoteResponse = await postAction({
      action: 'submitQuote',
      token,
      storeSlug: config.slug,
      customerName: customerName && customerPhone ? customerName : '',
      customerPhone: customerName && customerPhone ? customerPhone : '',
      saleType: wholesale ? 'Mayorista' : 'Detal',
      reference: `Promoción: ${promotion.promoTag || promotion.title}`,
      items: [{
        sku: product.sku,
        variant: promotion.promoVariant || String(product.variants || '').split(',').map(value => value.trim()).filter(Boolean)[0] || 'Estándar',
        quantity: Number(tier.quantity) || 1,
        promoId: promotion.id,
        promoTierIndex: tierIndex
      }]
    });
    const text = `${promotion.promoTag ? `[${promotion.promoTag}] ` : ''}${promotion.title}\n${product.name} · ${product.sku}\n${Number(tier.quantity) || 1} x ${money(tier.price)}${tier.label ? ` · ${tier.label}` : ''}\nTotal confirmado: ${money(quoteResponse.total)}\nCotización ${quoteResponse.quote_number}${customerName ? `\nCliente: ${customerName}` : ''}\nTienda: ${config.slug}`;
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  } catch (error) {
    toast(error.message || 'No se pudo validar la promoción.');
  }
}
function render() {
  if (mode === 'wholesale' && config.allowWholesaleBoxes === false) {
    mode = config.allowRetailSales !== false ? 'retail' : 'availability';
  }
  if (mode === 'retail' && config.allowRetailSales === false) {
    mode = config.allowWholesaleBoxes !== false ? 'wholesale' : 'availability';
  }
  const seasonal = getSeasonalExperience(config.seasonalMode, publicSeasonalPromotions());
  const promotedSkus = new Set(seasonal.isBlackFriday
    ? seasonal.activePromotions.map(promotion => promotion.productSku).filter(Boolean)
    : []);
  const title = mode === 'wholesale' ? 'NEGOCIOS / DISTRIBUIDORES · MAYORISTA + SUGERIDO' : mode === 'retail' ? 'PERSONAS / COMPRA · PRECIOS AL DETAL' : 'DISPONIBILIDAD · SIN PRECIOS';
  $('#catalog-subtitle').textContent = title;
  const items = $('#catalog-items');
  items.classList.add('is-transitioning');
  items.classList.toggle('layout-print', layout === 'impresion');
  items.classList.toggle('layout-table', layout === 'tabla-mayorista');
  items.dataset.storeLayout = config.storeLayout || 'cards';
  document.querySelectorAll('[data-layout]').forEach(button => {
    const selected = button.dataset.layout === layout;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  document.querySelectorAll('[data-catalog-mode]').forEach(button => {
    button.classList.toggle('hidden',
      button.dataset.catalogMode === 'wholesale' && config.allowWholesaleBoxes === false
      || button.dataset.catalogMode === 'retail' && config.allowRetailSales === false
    );
    const selected = button.dataset.catalogMode === mode;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  document.documentElement.dataset.catalogLayout = layout;
  if (layout === 'tabla-mayorista') {
    const showCases = mode === 'wholesale' && config.allowWholesaleBoxes !== false && config.showWholesaleInStorefront === true;
    const caseHeaders = showCases ? '<th>Caja × 10</th><th>Caja × 15</th><th>Caja × 100</th>' : '';
    const priceHeaders = mode === 'wholesale' ? `<th>Mayorista</th><th>Sugerido</th>${caseHeaders}` : mode === 'retail' ? '<th>Detal</th>' : '<th>Disponibilidad</th>';
    items.innerHTML = products.length ? `<div class="catalog-table-wrap"><table class="catalog-table"><thead><tr><th>Producto</th><th>Marca</th><th>Sabores / variantes</th><th>Stock</th>${priceHeaders}</tr></thead><tbody>${products.map(product => {
      const hasBlackFridayOffer = promotedSkus.has(product.sku);
    const cases = showCases ? `<td>${Number(product.stock) >= 10 && product.casePrice10 ? money(product.casePrice10) : '—'}</td><td>${Number(product.stock) >= 15 && product.casePrice15 ? money(product.casePrice15) : '—'}</td><td>${Number(product.stock) >= 100 && product.casePrice100 ? money(product.casePrice100) : '—'}</td>` : '';
    const prices = mode === 'wholesale' ? `<td>${money(product.wholesale)}</td><td>${money(product.resale)}</td>${cases}` : mode === 'retail' ? `<td>${money(product.retail)}</td>` : `<td>${Number(product.stock) > 0 ? 'Disponible' : 'Agotado'}</td>`;
    return `<tr class="${hasBlackFridayOffer ? 'is-black-friday' : ''}"><td><div class="catalog-table-product">${product.image ? `<img src="${esc(product.image)}" alt="" loading="lazy">` : `<span>${esc(config.initials || 'NTW')}</span>`}<b>${esc(product.name)}<small>${esc(product.sku)}${product.puffs ? ` · ${Number(product.puffs).toLocaleString('es-CO')} puffs` : ''}${product.warrantyMonths ? ` · Garantía ${Number(product.warrantyMonths)} meses` : ' · Sin garantía declarada'}</small>${productPromotionSummary(product)}${productVideoButton(product)}</b></div></td><td>${esc(product.brand || '—')}</td><td>${esc(product.variants || 'Estándar')}</td><td>${Number(product.stock) > 0 ? `${Number(product.stock)} disp.` : 'Agotado'}</td>${prices}</tr>`;
    }).join('')}</tbody></table></div>` : '<p class="catalog-empty">No hay productos activos para mostrar.</p>';
  } else {
    items.innerHTML = products.length ? products.map(product => {
    const hasBlackFridayOffer = promotedSkus.has(product.sku);
    const showCases = mode === 'wholesale' && config.allowWholesaleBoxes !== false && config.showWholesaleInStorefront === true;
    const cases = showCases ? [
    Number(product.stock) >= 10 && product.casePrice10 > 0 ? `<small>Caja × 10: ${money(product.casePrice10)}</small>` : '',
    Number(product.stock) >= 15 && product.casePrice15 > 0 ? `<small>Caja × 15: ${money(product.casePrice15)}</small>` : '',
    Number(product.stock) >= 100 && product.casePrice100 > 0 ? `<small>Caja × 100: ${money(product.casePrice100)}</small>` : ''
    ].filter(Boolean).join('') : '';
    const price = mode === 'availability' ? '' : mode === 'retail'
      ? `<strong>${money(product.retail)}</strong>`
    : `<strong>${money(product.wholesale)}</strong><span>Sugerido: ${money(product.resale)}</span>${cases}`;
    const stock = product.stock > 0 ? `${product.stock} disponibles` : 'Agotado';
    return `<article class="catalog-card ${hasBlackFridayOffer ? 'is-black-friday' : ''}">${product.image ? `<img src="${esc(product.image)}" alt="${esc(product.name)}" loading="lazy">` : `<div class="catalog-photo-fallback">${esc(config.initials || 'NTW')}</div>`}<div><h3>${esc(product.name)}</h3>${hasBlackFridayOffer ? '<span class="campaign-offer-badge">PROMOCIÓN ACTIVA</span>' : ''}<p>${esc(product.brand)} · ${esc(product.category)} · SKU ${esc(product.sku)}</p><p>${esc(product.variants || 'Sin variantes')}</p><p>${product.puffs ? `${Number(product.puffs).toLocaleString('es-CO')} puffs · ` : ''}${esc(product.abvOrVolume || '')}${product.warrantyMonths ? ` · Garantía ${Number(product.warrantyMonths)} meses` : ' · Sin garantía declarada'}${product.warrantyNotes ? ` · ${esc(product.warrantyNotes)}` : ''}</p><p class="catalog-stock">${stock}</p>${productPromotionSummary(product)}${productVideoButton(product)}</div><div class="catalog-prices">${price}</div></article>`;
    }).join('') : '<p class="catalog-empty">No hay productos activos para mostrar.</p>';
  }
  $('#catalog-footer').textContent = config.footer || 'Precios sujetos a disponibilidad. Venta exclusiva para mayores de edad.';
  $('#catalog-date').textContent = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium' }).format(new Date());
  renderCatalogSections();
  renderCanvaCatalog();
  requestAnimationFrame(() => items.classList.remove('is-transitioning'));
}
function renderCatalogMerchandising(sectionId, listId, skus, upcoming = false) {
  const selected = new Set(skus);
  const items = products.filter(product => selected.has(product.sku));
  const section = $(`#${sectionId}`);
  section.classList.toggle('hidden', !items.length);
  $(`#${listId}`).innerHTML = items.map(product => {
    const image = normalizePublicLink(product.image);
    const price = mode === 'availability' ? '' : `<strong>${money(mode === 'retail' ? product.retail : product.wholesale)}</strong>`;
    return `<article class="merchandising-card">${image ? `<img src="${esc(image)}" alt="${esc(product.name)}" loading="lazy">` : `<span class="merchandising-image-fallback">${esc(config.initials || 'NTW')}</span>`}<div><span class="eyebrow">${upcoming ? 'PRÓXIMOS INGRESOS' : 'DESTACADO'}</span><h3>${esc(product.name)}</h3><p>${esc(product.brand || product.category || 'Producto')} · ${esc(product.variants || 'Variantes por confirmar')}</p>${upcoming ? '<small>Consulta disponibilidad y fecha de llegada.</small>' : `<small>${Number(product.stock) > 0 ? `${Number(product.stock)} disponibles` : 'Agotado'}</small>`}</div><div class="merchandising-card-action">${price}<a class="small-action" href="../#productos">${upcoming ? 'Ver en tienda' : 'Explorar tienda'} ↓</a></div></article>`;
  }).join('');
}
function renderCatalogSections() {
  const sections = normalizePublicHomeContent(config.publicHomeContent).sections;
  renderCatalogMerchandising('catalog-upcoming-section', 'catalog-upcoming-products', sections.upcomingSkus, true);
  if (upcomingItems.length) {
    $('#catalog-upcoming-products').innerHTML = upcomingItems.map(item => {
      const image = item.mediaType === 'video'
        ? `${item.posterUrl ? `<img src="${esc(item.posterUrl)}" alt="${esc(item.name)}" loading="lazy">` : `<span class="merchandising-image-fallback">${esc(config.initials || 'NTW')}</span>`}${item.mediaUrl ? `<a class="small-action" href="${esc(item.mediaUrl)}" target="_blank" rel="noopener noreferrer">Ver video ↗</a>` : ''}`
        : item.mediaUrl ? `<img src="${esc(item.mediaUrl)}" alt="${esc(item.name)}" loading="lazy">` : `<span class="merchandising-image-fallback">${esc(config.initials || 'NTW')}</span>`;
      return `<article class="merchandising-card">${image}<div><span class="eyebrow">PRÓXIMOS INGRESOS · NO DISPONIBLE PARA VENTA</span><h3>${esc(item.name)}</h3><p>${esc(item.brand || item.category || 'Producto')}${item.locationLabel ? ` · Destino: ${esc(item.locationLabel)}` : ''}</p><small>${item.expectedDate ? `Fecha estimada: ${esc(item.expectedDate)}` : 'Fecha estimada por confirmar'}</small></div></article>`;
    }).join('');
  }
  renderCatalogMerchandising('catalog-featured-section', 'catalog-featured-products', sections.featuredSkus);
  $('#catalog-upcoming-section').classList.toggle('hidden', !sections.showUpcoming || (!upcomingItems.length && !products.some(product => sections.upcomingSkus.includes(product.sku))));
  $('#catalog-featured-section').classList.toggle('hidden', !sections.showFeatured || !products.some(product => sections.featuredSkus.includes(product.sku)));
}
function renderCanvaCatalog() {
  const section = $('#catalog-canva-section');
  const content = normalizePublicHomeContent(config.publicHomeContent);
  if (!content.canvaCatalogUrl) {
    section.hidden = true;
    $('#catalog-canva-frame').removeAttribute('src');
    return;
  }
  let safeUrl = '';
  try {
    safeUrl = normalizeCanvaCatalogUrl(content.canvaCatalogUrl, content.canvaCatalogMode);
  } catch (error) {
    console.warn('Se omitió el enlace de Canva porque no pasó la validación.', error);
  }
  if (!safeUrl) {
    section.hidden = true;
    $('#catalog-canva-frame').removeAttribute('src');
    return;
  }
  section.hidden = false;
  $('#catalog-canva-link').href = safeUrl;
  const frame = $('#catalog-canva-frame');
  frame.dataset.canvaUrl = safeUrl;
  frame.dataset.canvaMode = content.canvaCatalogMode;
  frame.classList.toggle('hidden', content.canvaCatalogMode !== 'embed');
  if (content.canvaCatalogMode === 'embed' && section.open) {
    const embedUrl = new URL(safeUrl);
    embedUrl.searchParams.set('embed', '1');
    frame.src = embedUrl.href;
  } else frame.removeAttribute('src');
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
  applyBrandContrast(config.primaryColor || '#334155', config.accentColor || '#C8F169', theme);
  const badge = $('#catalog-seasonal-badge');
  badge.textContent = seasonal.label;
  badge.hidden = !seasonal.label;
  badge.classList.toggle('is-black-friday', seasonal.isBlackFriday);
}
function shareUrl() {
  const url = new URL(location.href);
  url.searchParams.set('modo', mode);
  url.searchParams.set('audiencia', document.documentElement.dataset.audience || 'personas');
  url.searchParams.set('layout', layout);
  return url.toString();
}
async function copyLink() {
  try { await navigator.clipboard.writeText(shareUrl()); toast('Enlace del catálogo copiado.'); }
  catch { toast('No se pudo copiar. Copia el enlace desde la barra del navegador.'); }
}
function whatsappShare() {
  const phone = String(config.whatsapp || '').replace(/\D/g, '');
  if (!phone) return toast('Configura el WhatsApp de la tienda en la pestaña Configuracion.');
  const message = `${config.storeName || 'Nico the World'} · Catálogo ${$('#catalog-subtitle').textContent}\n${shareUrl()}`;
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
}
function applyCatalogBrand() {
  document.querySelectorAll('[data-store-name]').forEach(node => { node.textContent = config.storeName || 'Nico the World'; });
  document.querySelectorAll('.brand-mark').forEach(node => { node.textContent = config.initials || 'NTW'; });
  const mark = $('#catalog-store-mark');
  const headerLogo = $('#catalog-store-logo');
  const footerMark = $('#catalog-footer-mark');
  const footerLogo = $('#catalog-footer-logo');
  [[headerLogo, mark], [footerLogo, footerMark]].forEach(([logo, brandMark]) => {
    if (config.logo) {
      logo.src = config.logo;
      logo.alt = `Logo de ${config.storeName || 'la tienda'}`;
      logo.onerror = () => {
        logo.classList.add('hidden');
        brandMark.classList.remove('hidden');
      };
      logo.classList.remove('hidden');
      brandMark.classList.add('hidden');
    } else {
      logo.removeAttribute('src');
      logo.alt = '';
      logo.classList.add('hidden');
      brandMark.classList.remove('hidden');
    }
  });
  $('#catalog-banner-title').textContent = config.bannerTitle || 'Tu tienda, a tu estilo.';
  $('#catalog-store-subtitle').textContent = config.bannerSubtitle || 'Productos y disponibilidad sincronizados con la tienda.';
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
  document.documentElement.style.setProperty('--brand-primary', config.primaryColor || '#334155');
  document.documentElement.style.setProperty('--brand-accent', config.accentColor || '#C8F169');
  updateSeasonalPresentation();
  const printLogo = $('#print-logo');
  printLogo.replaceChildren();
  if (config.logo) {
    const image = document.createElement('img');
    image.src = config.logo;
    image.alt = `Logo de ${config.storeName || 'la tienda'}`;
    image.addEventListener('error', () => {
      printLogo.textContent = config.initials || 'NTW';
    }, { once: true });
    printLogo.append(image);
  } else printLogo.textContent = config.initials || 'NTW';
}
function init() {
  $('#year').textContent = new Date().getFullYear();
  const defaultSeason = getSeasonalExperience('automatic', []);
  if (defaultSeason.id) document.documentElement.dataset.season = defaultSeason.id;
  else delete document.documentElement.dataset.season;
  if (defaultSeason.motif) document.body.dataset.motif = defaultSeason.motif;
  else delete document.body.dataset.motif;
  const defaultRibbonText = $('#seasonal-ribbon-text');
  defaultRibbonText.textContent = defaultSeason.title || defaultRibbonText.dataset.defaultText;
  if (defaultSeason.id) $('#seasonal-ribbon').dataset.season = defaultSeason.id;
  else delete $('#seasonal-ribbon').dataset.season;
  applySeasonalPresentation();
  const params = new URLSearchParams(location.search);
  if (['wholesale', 'retail', 'availability'].includes(params.get('modo'))) mode = params.get('modo');
  const storeSlug = params.get('tienda') || params.get('store') || 'nico-the-world';
  loadStoreTheme(storeSlug).catch(() => {});
  const audienceUI = initAudienceUI({
    storeSlug,
    adminHref: '../admin/',
    homeHref: '../ingreso/',
    defaultAudience: 'personas'
  });
  const nextPath = `${location.pathname}${location.search}`;
  const loginUrl = new URL('../ingreso/', location.href);
  loginUrl.searchParams.set('acceso', 'login');
  loginUrl.searchParams.set('tienda', storeSlug);
  loginUrl.searchParams.set('next', nextPath);
  const registerUrl = new URL('../ingreso/', location.href);
  registerUrl.searchParams.set('acceso', 'registro');
  registerUrl.searchParams.set('tienda', storeSlug);
  registerUrl.searchParams.set('next', nextPath);
  $('#catalog-gate-login').href = loginUrl.href;
  $('#catalog-gate-register').href = registerUrl.href;
  document.querySelectorAll('[data-account-action="login"]').forEach(node => { node.href = loginUrl.href; });
  document.querySelectorAll('[data-account-action="register"]').forEach(node => { node.href = registerUrl.href; });
  if (['tarjetas-ntw', 'tabla-mayorista', 'impresion'].includes(params.get('layout'))) layout = params.get('layout');
  document.querySelectorAll('[data-catalog-mode]').forEach(button => button.addEventListener('click', () => {
    mode = button.dataset.catalogMode;
    render();
  }));
  document.querySelectorAll('[data-layout]').forEach(button => button.addEventListener('click', () => {
    layout = button.dataset.layout;
    render();
  }));
  $('#copy-link').addEventListener('click', copyLink);
  $('#share-whatsapp').addEventListener('click', whatsappShare);
  $('#print-catalog').addEventListener('click', () => window.print());
  $('#catalog-items').addEventListener('click', event => {
    const button = event.target.closest('[data-product-video]');
    if (button) openProductVideo(button.dataset.productVideo);
  });
  $('#product-video-dialog').querySelector('[data-close-video]').addEventListener('click', () => $('#product-video-dialog').close());
  $('#product-video-dialog').addEventListener('close', () => $('#product-video-content').replaceChildren());
  $('#catalog-canva-section').addEventListener('toggle', event => {
    const section = event.currentTarget;
    const frame = $('#catalog-canva-frame');
    if (!section.open || frame.dataset.canvaMode !== 'embed' || !frame.dataset.canvaUrl) {
      frame.removeAttribute('src');
      return;
    }
    const embedUrl = new URL(frame.dataset.canvaUrl);
    embedUrl.searchParams.set('embed', '1');
    frame.src = embedUrl.href;
  });
  $('#catalog-promotions').addEventListener('click', event => {
    const button = event.target.closest('[data-request-promotion]');
    if (button) requestPromotion(button.dataset.requestPromotion, button.closest('[data-public-promotion]'));
  });
  async function loadBusinessCatalog() {
    const token = sessionStorage.getItem('ntw-admin-session-v3');
    if (!token) return;
    try {
      const account = await postAction({ action: 'resolveAccountContext', token });
      if (account.accountType !== 'business') return;
      audienceUI.setAccountSession({ accountType: 'business', isRoot: account.isRoot === true, storeSlug: account.storeSlug || '' });
      $('#catalog-access-gate').classList.add('hidden');
      $('#catalog-content').classList.remove('hidden');
      const data = await getPublicData();
      products = data.products;
      upcomingItems = data.upcomingItems || [];
      config = data.config;
      if (!['tarjetas-ntw', 'tabla-mayorista', 'impresion'].includes(params.get('layout')) && ['tarjetas-ntw', 'tabla-mayorista', 'impresion'].includes(config.catalogLayout)) layout = config.catalogLayout;
      money = value => new Intl.NumberFormat('es-CO', { style: 'currency', currency: config.currency || 'COP', maximumFractionDigits: 0 }).format(Number(value) || 0);
      applyCatalogBrand();
      render();
      getPublicPromotions(config.slug).then(items => {
        promotions = items;
        updateSeasonalPresentation();
        render();
        renderPromotions();
      }).catch(error => {
        console.error('No se pudieron cargar las promociones públicas.', error);
        promotions = [];
        updateSeasonalPresentation();
        render();
        renderPromotions();
        toast('Las promociones no están disponibles en este momento.');
      });
      if (data.demo) toast('Catálogo de demostración');
      window.setInterval(async () => {
        try {
          const fresh = await getPublicData();
          products = fresh.products;
          config = fresh.config;
          applyCatalogBrand();
          render();
          try {
            promotions = await getPublicPromotions(config.slug);
          } catch (error) {
            console.warn('No se pudieron actualizar las promociones públicas.', error);
            promotions = [];
          }
          updateSeasonalPresentation();
          render();
          renderPromotions();
        } catch (error) {
          console.warn('No se pudo actualizar el catálogo automáticamente.', error);
        }
      }, 30000);
    } catch (error) {
      console.error('No se pudo validar el acceso de negocio al catálogo.', error);
      toast(error.message || 'Inicia sesión con una cuenta de Negocio para ver el catálogo.');
    }
  }
  loadBusinessCatalog();
}
document.addEventListener('DOMContentLoaded', init);
