import { applyBrandContrast, getPublicData, getPublicPromotions, normalizePublicImageUrl, normalizePublicLink, postAction } from './api.js';
import { initAudienceUI } from './audience.js';

const $ = selector => document.querySelector(selector);
let products = [];
let promotions = [];
let config = {};
let mode = 'retail';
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
function renderPromotions() {
  const section = $('#catalog-promotions-section');
  section.classList.toggle('hidden', !promotions.length);
  $('#catalog-promotions').innerHTML = promotions.map(promotion => {
    const media = promotion.mediaType === 'video'
      ? `<video src="${esc(promotion.mediaUrl)}" muted playsinline controls preload="metadata"></video>`
      : `<img src="${esc(promotion.mediaUrl)}" alt="${esc(promotion.title)}" loading="lazy">`;
    const tiers = promotion.priceTiers.map((tier, index) => `<option value="${index}">${esc(tier.label)} · ${money(tier.price)}</option>`).join('');
    return `<article class="promotion-card" data-public-promotion="${esc(promotion.id)}"><div class="promotion-media">${media}</div><div class="promotion-copy"><span class="eyebrow">PROMOCIÓN DESTACADA</span><h3>${esc(promotion.title)}</h3>${promotion.productName ? `<p>${esc(promotion.productName)}${promotion.productSku ? ` · ${esc(promotion.productSku)}` : ''}</p>` : ''}<label>Elige una escala<select data-promotion-tier>${tiers}</select></label><button class="button button-lime full-button" type="button" data-request-promotion="${esc(promotion.id)}">Pedir esta promo por WhatsApp ↗</button></div></article>`;
  }).join('');
}
async function requestPromotion(promotionId, card) {
  const promotion = promotions.find(item => item.id === promotionId);
  const tier = promotion?.priceTiers[Number($('[data-promotion-tier]', card)?.value)] || promotion?.priceTiers[0];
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
    const loginUrl = new URL('../', location.href);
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
  try {
    const stored = JSON.parse(localStorage.getItem(`ntw-customer-profile-v1:${encodeURIComponent(config.slug)}`) || '{}');
    if (stored.slug === config.slug) customerName = String(stored.name || '');
  } catch (error) {
    console.warn('No se pudo leer el perfil local del cliente.', error);
  }
  const text = `${promotion.whatsappCopy || promotion.title}\n${promotion.productName ? `Producto: ${promotion.productName}\n` : ''}Escala elegida: ${tier.label} · ${money(tier.price)}\n${customerName ? `Cliente: ${customerName}\n` : ''}Tienda: ${config.slug}`;
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
}
function render() {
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
  document.querySelectorAll('[data-mode]').forEach(button => {
    const selected = button.dataset.audienceMode
      ? button.dataset.audienceMode === document.documentElement.dataset.audience
      : button.dataset.mode === mode;
    button.setAttribute('aria-pressed', String(selected));
  });
  document.documentElement.dataset.catalogLayout = layout;
  if (layout === 'tabla-mayorista') {
    const priceHeaders = mode === 'wholesale' ? '<th>Mayorista</th><th>Sugerido</th>' : mode === 'retail' ? '<th>Detal</th>' : '<th>Disponibilidad</th>';
    items.innerHTML = products.length ? `<div class="catalog-table-wrap"><table class="catalog-table"><thead><tr><th>Producto</th><th>Marca</th><th>Sabores / variantes</th><th>Stock</th>${priceHeaders}</tr></thead><tbody>${products.map(product => {
      const prices = mode === 'wholesale' ? `<td>${money(product.wholesale)}</td><td>${money(product.resale)}</td>` : mode === 'retail' ? `<td>${money(product.retail)}</td>` : `<td>${Number(product.stock) > 0 ? 'Disponible' : 'Agotado'}</td>`;
      return `<tr><td><div class="catalog-table-product">${product.image ? `<img src="${esc(product.image)}" alt="" loading="lazy">` : `<span>${esc(config.initials || 'NTW')}</span>`}<b>${esc(product.name)}<small>${esc(product.sku)}</small></b></div></td><td>${esc(product.brand || '—')}</td><td>${esc(product.variants || 'Estándar')}</td><td>${Number(product.stock) > 0 ? `${Number(product.stock)} disp.` : 'Agotado'}</td>${prices}</tr>`;
    }).join('')}</tbody></table></div>` : '<p class="catalog-empty">No hay productos activos para mostrar.</p>';
  } else {
    items.innerHTML = products.length ? products.map(product => {
    const price = mode === 'availability' ? '' : mode === 'retail'
      ? `<strong>${money(product.retail)}</strong>`
      : `<strong>${money(product.wholesale)}</strong><span>Sugerido: ${money(product.resale)}</span>`;
    const stock = product.stock > 0 ? `${product.stock} disponibles` : 'Agotado';
    return `<article class="catalog-card">${product.image ? `<img src="${esc(product.image)}" alt="${esc(product.name)}" loading="lazy">` : `<div class="catalog-photo-fallback">${esc(config.initials || 'NTW')}</div>`}<div><h3>${esc(product.name)}</h3><p>${esc(product.brand)} · ${esc(product.category)} · SKU ${esc(product.sku)}</p><p>${esc(product.variants || 'Sin variantes')}</p><p class="catalog-stock">${stock}</p></div><div class="catalog-prices">${price}</div></article>`;
    }).join('') : '<p class="catalog-empty">No hay productos activos para mostrar.</p>';
  }
  $('#catalog-footer').textContent = config.footer || 'Precios sujetos a disponibilidad. Venta exclusiva para mayores de edad.';
  $('#catalog-date').textContent = new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium' }).format(new Date());
  requestAnimationFrame(() => items.classList.remove('is-transitioning'));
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
  applyBrandContrast(config.primaryColor || '#334155', config.accentColor || '#C8F169');
  document.documentElement.dataset.theme = config.theme || 'minimal';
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
  const params = new URLSearchParams(location.search);
  if (['wholesale', 'retail', 'availability'].includes(params.get('modo'))) mode = params.get('modo');
  if (params.get('audiencia') === 'negocios') mode = 'wholesale';
  if (params.get('audiencia') === 'personas') mode = 'retail';
  const audienceUI = initAudienceUI({
    storeSlug: params.get('tienda') || params.get('store') || 'nico-the-world',
    adminHref: '../admin/',
    homeHref: '../',
    defaultAudience: mode === 'wholesale' ? 'negocios' : 'personas'
  });
  if (!['wholesale', 'retail', 'availability'].includes(params.get('modo')) && !params.has('audiencia')) {
    mode = audienceUI.getAudience() === 'negocios' ? 'wholesale' : 'retail';
  }
  if (['tarjetas-ntw', 'tabla-mayorista', 'impresion'].includes(params.get('layout'))) layout = params.get('layout');
  document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => {
    mode = button.dataset.mode;
    if (mode === 'wholesale' || mode === 'retail') {
      audienceUI.setAudience(mode === 'wholesale' ? 'negocios' : 'personas');
    }
    if (mode === 'availability') {
      button.classList.add('selected');
      button.setAttribute('aria-pressed', 'true');
    } else {
      document.querySelectorAll('[data-mode="availability"]').forEach(item => {
        item.classList.remove('selected');
        item.setAttribute('aria-pressed', 'false');
      });
      document.querySelectorAll('[data-audience-mode]').forEach(item => {
        const selected = item.dataset.mode === mode;
        item.classList.toggle('selected', selected);
        item.setAttribute('aria-pressed', String(selected));
      });
    }
    render();
  }));
  document.querySelectorAll('[data-layout]').forEach(button => button.addEventListener('click', () => {
    layout = button.dataset.layout;
    render();
  }));
  $('#copy-link').addEventListener('click', copyLink);
  $('#share-whatsapp').addEventListener('click', whatsappShare);
  $('#print-catalog').addEventListener('click', () => window.print());
  $('#catalog-promotions').addEventListener('click', event => {
    const button = event.target.closest('[data-request-promotion]');
    if (button) requestPromotion(button.dataset.requestPromotion, button.closest('[data-public-promotion]'));
  });
  document.querySelectorAll('[data-mode]').forEach(button => {
    const selected = button.dataset.audienceMode
      ? button.dataset.audienceMode === audienceUI.getAudience()
      : button.dataset.mode === mode;
    button.classList.toggle('selected', selected);
  });
  getPublicData().then(data => {
    products = data.products;
    config = data.config;
    if (!['tarjetas-ntw', 'tabla-mayorista', 'impresion'].includes(params.get('layout')) && ['tarjetas-ntw', 'tabla-mayorista', 'impresion'].includes(config.catalogLayout)) layout = config.catalogLayout;
    money = value => new Intl.NumberFormat('es-CO', { style: 'currency', currency: config.currency || 'COP', maximumFractionDigits: 0 }).format(Number(value) || 0);
    applyCatalogBrand();
    render();
    getPublicPromotions(config.slug).then(items => {
      promotions = items;
      renderPromotions();
    }).catch(error => {
      console.error('No se pudieron cargar las promociones públicas.', error);
      toast('Las promociones no están disponibles en este momento.');
    });
    if (data.demo) toast('Catálogo de demostración');
  }).catch(error => { $('#catalog-items').textContent = error.message; toast(error.message); });
  window.setInterval(async () => {
    try {
      const data = await getPublicData();
      products = data.products;
      config = data.config;
      if (!['tarjetas-ntw', 'tabla-mayorista', 'impresion'].includes(params.get('layout')) && ['tarjetas-ntw', 'tabla-mayorista', 'impresion'].includes(config.catalogLayout)) layout = config.catalogLayout;
      applyCatalogBrand();
      render();
      const nextPromotions = await getPublicPromotions(config.slug);
      promotions = nextPromotions;
      renderPromotions();
    } catch (error) {
      console.warn('No se pudo actualizar el catálogo automáticamente.', error);
    }
  }, 30000);
}
document.addEventListener('DOMContentLoaded', init);
