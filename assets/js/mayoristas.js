import { getPublicData, postAction } from './api.js?v=20270103r54';
import { loadStoreTheme } from './store-theme.js?v=20261231r51';

const params = new URLSearchParams(location.search);
const supplierSlug = (params.get('proveedor') || params.get('tienda') || 'nico-the-world').trim().toLowerCase();
const token = sessionStorage.getItem('ntw-admin-session-v3') || '';
const status = document.querySelector('#wholesale-status');

loadStoreTheme(supplierSlug).catch(() => {});

function esc(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

async function loadPortal() {
  if (!token) {
    status.textContent = 'Inicia sesión con tu cuenta de empresa/cuenta hija.';
    document.querySelector('#wholesale-link-status').textContent = 'Sin sesión';
    return;
  }
  try {
    const context = await postAction({ action: 'resolveAccountContext', token });
    document.querySelector('#wholesale-account').textContent = context.storeSlug || 'Cuenta hija';
    const access = await postAction({
      action: 'orderAccess',
      token,
      storeSlug: supplierSlug,
      saleType: 'Mayorista'
    });
    document.querySelector('#wholesale-link-status').textContent = access.allowed ? 'Activo' : 'Pendiente / no autorizado';
    status.textContent = access.allowed
      ? 'Vínculo activo. Solo se muestran precios y disponibilidad autorizados.'
      : 'No tienes vínculo activo para comprar al por mayor en esta tienda.';
    if (!access.allowed) return;
    const publicData = await getPublicData(supplierSlug);
    document.querySelector('#wholesale-supplier').textContent = publicData.config.storeName || supplierSlug;
    document.querySelector('#wholesale-catalog').innerHTML = (publicData.products || []).length
      ? publicData.products.map(product => {
        const price = Number(product.wholesale) || 0;
        return `<article class="panel-card"><div class="eyebrow">${esc(product.sku)}</div><h2>${esc(product.name)}</h2><p>${esc(product.brand)} · ${esc(product.category)}</p><strong>${new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:0}).format(price)}</strong><small>${Number(product.stock) > 0 ? `${Number(product.stock)} disponibles` : 'Disponible por pedido'}</small></article>`;
      }).join('')
      : '<p class="form-note">No hay productos mayoristas publicados para este vínculo.</p>';
  } catch (error) {
    status.textContent = error.message;
    document.querySelector('#wholesale-link-status').textContent = 'No verificable';
  }
}

loadPortal();
