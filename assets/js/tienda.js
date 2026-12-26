import { getPublicData } from './api.js';

const $ = selector => document.querySelector(selector);
const cartKey = 'vapornorte-cart-v1';
let cart = {};
try { cart = JSON.parse(localStorage.getItem(cartKey) || '{}'); } catch { localStorage.removeItem(cartKey); }
let products = [];
let config = { storeName: 'Nico the World', initials: 'NTW', whatsapp: '', currency: 'COP', paymentAccount: '', paymentInstructions: '', paymentReceiptWhatsapp: true };
let formatter = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });

function esc(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function money(value) { return formatter.format(Number(value) || 0); }
function toast(message) {
  const element = $('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.classList.remove('show'), 2600);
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
    return text.includes(query) && (!$('#category').value || product.category === $('#category').value) && (!$('#brand').value || product.brand === $('#brand').value);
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
  $('#category-pills').innerHTML = [['', 'Todas'], ...categories.map(value => [value, value])].map(([value, label]) =>
    `<button class="category-pill ${value === $('#category').value ? 'selected' : ''}" type="button" data-category="${esc(value)}" aria-pressed="${value === $('#category').value}">${esc(label)}</button>`
  ).join('');
}
function renderProducts() {
  const matches = filteredProducts();
  const saleType = $('#sale-type').value;
  const previousChoices = new Map([...$('#products').querySelectorAll('.product-card')].map(card => [
    card.dataset.sku,
    {
      variant: $('.variant-choice', card).value,
      quantity: Number($('.quantity-choice', card).value) || 1
    }
  ]));
  $('#product-count').textContent = `${matches.length} PRODUCTO${matches.length === 1 ? '' : 'S'} DISPONIBLE${matches.length === 1 ? '' : 'S'}`;
  $('#empty').classList.toggle('hidden', matches.length > 0);
  $('#products').innerHTML = matches.map(product => {
    const stockState = product.stock <= 0 ? 'out' : product.stock <= product.minStock ? 'low' : '';
    const stockText = product.stock <= 0 ? 'Agotado' : `${product.stock} disponibles`;
    const price = activePrice(product, saleType);
    const previous = previousChoices.get(product.sku);
    const quantity = Math.min(previous?.quantity || 1, Math.max(1, Number(product.stock) || 1));
    return `<article class="product-card" data-sku="${esc(product.sku)}">
      <div class="product-photo">${product.image ? `<img src="${esc(product.image)}" alt="${esc(product.name)}" loading="lazy">` : `<span class="photo-mark">${esc(config.initials || 'NTW')}</span>`}<span class="tag">${esc(product.category || 'Producto')}</span><span class="stock-indicator ${stockState}">${stockText}</span></div>
      <div class="product-copy"><h3>${esc(product.name)}</h3><p class="subtle">${esc(product.brand)} · SKU ${esc(product.sku)}</p>
        <div class="product-options">${options(product, previous?.variant)}<input class="quantity-choice" type="number" min="1" max="${Math.max(1, product.stock)}" value="${quantity}" aria-label="Cantidad"></div>
        <div class="product-price-row"><div class="product-price">${money(price)}<small>PRECIO ${saleType === 'Mayorista' ? 'MAYORISTA' : 'AL DETAL'}</small></div><button class="add-cart" data-add aria-label="Añadir al pedido" ${product.stock <= 0 ? 'disabled' : ''}>+</button></div>
      </div></article>`;
  }).join('');
}
function activePrice(product, type) {
  return type === 'Mayorista' ? Number(product.wholesale) : Number(product.retail);
}
function cartRows() {
  return Object.values(cart).map(item => ({ ...item, product: products.find(product => product.sku === item.sku) })).filter(item => item.product);
}
function saveCart() {
  localStorage.setItem(cartKey, JSON.stringify(cart));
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
  $('#cart-count').textContent = rows.reduce((sum, item) => sum + item.quantity, 0);
  const total = rows.reduce((sum, item) => sum + activePrice(item.product, type) * item.quantity, 0);
  $('#cart-total').textContent = money(total);
  $('#cart-lines').innerHTML = rows.length ? rows.map(item => {
    const price = activePrice(item.product, type);
    return `<article class="cart-row"><div><h4>${esc(item.product.name)}</h4><small>${esc(item.variant)} · ${money(price)} c/u</small><div class="cart-row-actions"><button data-cart-change="-1" data-key="${esc(item.key)}">−</button><span>${item.quantity}</span><button data-cart-change="1" data-key="${esc(item.key)}">+</button><button data-cart-remove data-key="${esc(item.key)}">Quitar</button></div></div><b>${money(price * item.quantity)}</b></article>`;
  }).join('') : '<div class="cart-empty">Tu carrito está vacío.<br>Añade productos para preparar tu pedido.</div>';
}
function setSaleType(type) {
  $('#sale-type').value = type;
  renderProducts();
  renderCart();
}
function cartKeyFor(sku, variant) { return `${sku}::${variant}`; }
function addItem(card) {
  const product = products.find(item => item.sku === card.dataset.sku);
  if (!product) return;
  const variant = $('.variant-choice', card).value;
  const quantity = Number($('.quantity-choice', card).value);
  if (!Number.isInteger(quantity) || quantity < 1) return toast('Ingresa una cantidad válida.');
  const key = cartKeyFor(product.sku, variant);
  const next = (cart[key]?.quantity || 0) + quantity;
  if (next > product.stock) return toast(`Solo quedan ${product.stock} unidades.`);
  cart[key] = { key, sku: product.sku, variant, quantity: next };
  saveCart();
  toast('Producto añadido al pedido.');
}
function phoneUrl(message) {
  const phone = String(config.whatsapp || '').replace(/\D/g, '');
  if (!phone) return '';
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}
function renderPayment() {
  const block = $('#payment-block');
  const account = config.paymentAccount || '';
  block.classList.toggle('hidden', !account);
  $('#payment-account').textContent = account;
  $('#payment-instructions').textContent = config.paymentInstructions || '';
  $('#payment-receipt-note').textContent = config.paymentReceiptWhatsapp
    ? 'Envía el comprobante por WhatsApp.'
    : 'Confirma el pago con la tienda.';
}
function sendOrder() {
  const rows = cartRows();
  if (!rows.length) return toast('Añade productos antes de enviar el pedido.');
  const type = $('#sale-type').value;
  const total = rows.reduce((sum, item) => sum + activePrice(item.product, type) * item.quantity, 0);
  const details = rows.map(item => {
    const subtotal = activePrice(item.product, type) * item.quantity;
    return `• ${item.product.sku} | ${item.product.name} | ${item.variant} | Cant: ${item.quantity} | Subtotal: ${money(subtotal)}`;
  });
  const payment = config.paymentAccount
    ? `\n\nPAGO: ${config.paymentAccount}${config.paymentInstructions ? `\n${config.paymentInstructions}` : ''}${config.paymentReceiptWhatsapp ? '\nEnviaré el comprobante por este WhatsApp.' : ''}`
    : '';
  const message = `Hola, quiero realizar este pedido ${type === 'Mayorista' ? 'al por mayor' : 'al detal'}:\n\n${details.join('\n')}\n\nTOTAL: ${money(total)}${payment}\n¿Me confirman disponibilidad?`;
  const url = phoneUrl(message);
  if (!url) return toast('Configura el WhatsApp de la tienda en la pestaña Configuracion.');
  window.open(url, '_blank', 'noopener,noreferrer');
}
function chatLink(message = 'Hola, tengo una consulta sobre el catálogo de Nico the World.') {
  $('#chat-whatsapp').href = phoneUrl(message) || '#';
}
function applyStoreBrand() {
  document.querySelectorAll('[data-store-name]').forEach(node => { node.textContent = config.storeName || 'Nico the World'; });
  document.querySelectorAll('.brand-mark').forEach(node => { node.textContent = config.initials || 'NTW'; });
  const logo = $('#store-logo');
  if (config.logo) logo.src = config.logo;
  else logo.removeAttribute('src');
  logo.classList.toggle('hidden', !config.logo);
  $('#store-mark').classList.toggle('hidden', Boolean(config.logo));
  document.documentElement.style.setProperty('--brand-primary', config.primaryColor || '#334155');
  document.documentElement.style.setProperty('--brand-accent', config.accentColor || '#C8F169');
  document.documentElement.dataset.theme = config.theme || 'minimal';
}
function init() {
  $('#year').textContent = new Date().getFullYear();
  $('#search').addEventListener('input', renderProducts);
  $('#category').addEventListener('change', renderProducts);
  $('#brand').addEventListener('change', renderProducts);
  $('#category-pills').addEventListener('click', event => {
    const button = event.target.closest('[data-category]');
    if (!button) return;
    $('#category').value = button.dataset.category;
    document.querySelectorAll('[data-category]').forEach(item => {
      const selected = item === button;
      item.classList.toggle('selected', selected);
      item.setAttribute('aria-pressed', String(selected));
    });
    renderProducts();
  });
  $('#store-price-modes').addEventListener('click', event => {
    const button = event.target.closest('[data-price-mode]');
    if (button) setSaleType(button.dataset.priceMode);
  });
  $('#products').addEventListener('click', event => {
    const button = event.target.closest('[data-add]');
    if (button) addItem(button.closest('[data-sku]'));
  });
  $('#sale-type').addEventListener('change', () => {
    renderProducts();
    renderCart();
  });
  $('#open-cart').addEventListener('click', () => toggleDrawer(true));
  $('#close-cart').addEventListener('click', () => toggleDrawer(false));
  $('#backdrop').addEventListener('click', () => toggleDrawer(false));
  $('#send-order').addEventListener('click', sendOrder);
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
      if (next <= 0) delete cart[key];
      else if (next > product.stock) return toast('No hay suficiente inventario.');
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
    config = data.config;
    formatter = new Intl.NumberFormat('es-CO', { style: 'currency', currency: config.currency || 'COP', maximumFractionDigits: 0 });
    applyStoreBrand();
    renderFilters();
    renderProducts();
    $('#whatsapp-business').href = phoneUrl('Hola, tengo un negocio y quiero consultar precios al por mayor.') || '#';
    chatLink();
    renderPayment();
    if (data.demo) toast('Modo de prueba local · los pedidos son de muestra.');
  }).catch(error => {
    $('#product-count').textContent = 'CATÁLOGO NO DISPONIBLE';
    $('#empty').classList.remove('hidden');
    $('#empty h3').textContent = 'No se pudo cargar el inventario';
    $('#empty p').textContent = error.message;
    toast(error.message);
  });
  window.setInterval(async () => {
    try {
      const data = await getPublicData();
      products = data.products;
      config = data.config;
      formatter = new Intl.NumberFormat('es-CO', { style: 'currency', currency: config.currency || 'COP', maximumFractionDigits: 0 });
      applyStoreBrand();
      renderFilters();
      renderProducts();
      $('#whatsapp-business').href = phoneUrl('Hola, tengo un negocio y quiero consultar precios al por mayor.') || '#';
      chatLink();
    } catch (error) {
      console.warn('No se pudo actualizar el catálogo automáticamente.', error);
    }
  }, 30000);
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
document.addEventListener('DOMContentLoaded', init);
