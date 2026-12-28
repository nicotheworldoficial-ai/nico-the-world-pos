import { acceptCourierInvitation, applyBrandContrast, getCourierData, getPublicData, getPublicPromotions, resetCourierPassword, signInCourier, signUpCourier, updateCourierPassword, updateCourierDelivery } from './api.js';
import { applySeasonalPresentation, getSeasonalExperience } from './seasonal.js';

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const storeSlug = String(params.get('tienda') || params.get('store') || 'nico-the-world').trim().toLowerCase();
const inviteToken = String(params.get('invite') || '').trim();
const tokenKey = `ntw-courier-session-v1:${encodeURIComponent(storeSlug)}`;
let token = sessionStorage.getItem(tokenKey) || '';
let deliveries = [];
let watchId = null;
let watchingDeliveryId = '';
let lastLocationSentAt = 0;
const money = value => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(value) || 0);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 2600);
}
function getCourierFormSubmitButton(form) {
  const button = form.querySelector('button[type="submit"], button:not([type])');
  if (!button) {
    $('#courier-login-note').textContent = 'No se encontró el botón de envío. Recarga la página e inténtalo de nuevo.';
    return null;
  }
  return button;
}
function clearInvitationParam() {
  const url = new URL(location.href);
  url.searchParams.delete('invite');
  history.replaceState({}, '', url);
}
function applyCourierSeason(config = {}, promotions = []) {
  const seasonal = getSeasonalExperience(config.seasonalMode, promotions);
  const theme = seasonal.isBlackFriday ? 'oscuro' : config.theme || 'minimal';
  document.documentElement.dataset.theme = theme;
  applyBrandContrast(config.primaryColor || '#334155', config.accentColor || '#C8F169', theme);
  const ribbon = $('#seasonal-ribbon');
  const ribbonText = $('#seasonal-ribbon-text');
  ribbonText.textContent = seasonal.title || ribbonText.dataset.defaultText;
  if (seasonal.id) {
    document.documentElement.dataset.season = seasonal.id;
    ribbon.dataset.season = seasonal.id;
  } else {
    delete document.documentElement.dataset.season;
    delete ribbon.dataset.season;
  }
  if (seasonal.motif) document.body.dataset.motif = seasonal.motif;
  else delete document.body.dataset.motif;
  applySeasonalPresentation(config.seasonalPresentation);
}
function applyCourierBrand(config = {}) {
  const fallbackName = storeSlug.split(/[-_]/).filter(Boolean).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ') || 'Tienda';
  const storeName = String(config.storeName || fallbackName).trim();
  $('#courier-store-slug').textContent = storeName;
  $('#courier-auth-store-name').textContent = storeName;
  for (const image of [$('#courier-header-logo'), $('#courier-auth-logo')]) {
    const source = String(config.logo || '').trim();
    image.classList.add('hidden');
    image.removeAttribute('src');
    if (!source) continue;
    try {
      const logoUrl = new URL(source);
      if (logoUrl.protocol !== 'https:') continue;
      image.alt = `Logotipo de ${storeName}`;
      image.onerror = () => image.classList.add('hidden');
      image.src = logoUrl.href;
      image.classList.remove('hidden');
    } catch {
      image.removeAttribute('src');
    }
  }
}
function trackingUrl(code) {
  const url = new URL('../seguimiento/', location.href);
  url.searchParams.set('codigo', code);
  url.searchParams.set('tienda', storeSlug);
  return url.href;
}
function routeLinks(delivery) {
  const query = delivery.customerLat != null && delivery.customerLng != null
    ? `${delivery.customerLat},${delivery.customerLng}`
    : delivery.address;
  const google = delivery.customerLat != null && delivery.customerLng != null
    ? `https://maps.google.com/?q=${encodeURIComponent(query)}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  const waze = delivery.customerLat != null && delivery.customerLng != null
    ? `https://waze.com/ul?ll=${encodeURIComponent(query)}&navigate=yes`
    : `https://waze.com/ul?q=${encodeURIComponent(query)}&navigate=yes`;
  return { google, waze };
}
function renderDeliveries() {
  $('#courier-deliveries').innerHTML = deliveries.length ? deliveries.map(delivery => {
    const routes = routeLinks(delivery);
    const fee = delivery.finalFee ?? delivery.estimatedFee;
    const collect = delivery.paymentMethod === 'contra_entrega' ? delivery.orderTotal + fee : null;
    const nextButton = delivery.status === 'asignado'
      ? `<button class="button button-lime full-button" data-status-delivery="${esc(delivery.id)}" data-next-status="en_camino">Iniciar ruta · En camino</button>`
      : `<button class="button button-lime full-button" data-status-delivery="${esc(delivery.id)}" data-next-status="entregado">Marcar como entregado</button>`;
    return `<article class="courier-card" data-courier-delivery="${esc(delivery.id)}"><div class="courier-card-heading"><div><span class="eyebrow">${delivery.fulfillmentType === 'pickup' ? 'RECOGER EN TIENDA' : 'DOMICILIO · ' + esc(delivery.zoneName || '')}</span><h2>${esc(delivery.customerName || 'Cliente')}</h2></div><span class="status-pill">${delivery.status.replace('_', ' ')}</span></div><p class="courier-address">${esc(delivery.address || 'Recogida en tienda')}</p><div class="courier-payment"><span>${delivery.paymentMethod === 'contra_entrega' ? 'Contra entrega' : 'Transferencia'}</span><b>${collect == null ? `Pedido ${money(delivery.orderTotal)}` : `Cobrar ${money(collect)}`}</b><small>${delivery.paymentMethod === 'contra_entrega' ? `Incluye domicilio ${money(fee)}${delivery.finalFee == null ? ' estimado' : ' confirmado'}` : `Domicilio ${money(fee)} · sujeto a confirmación`}</small></div><div class="courier-links"><a class="small-action" href="${esc(routes.google)}" target="_blank" rel="noopener">Google Maps ↗</a><a class="small-action" href="${esc(routes.waze)}" target="_blank" rel="noopener">Waze ↗</a>${delivery.customerPhone ? `<a class="small-action" href="https://wa.me/${esc(delivery.customerPhone.replace(/\D/g, ''))}" target="_blank" rel="noopener">WhatsApp cliente ↗</a>` : ''}<a class="small-action" href="${esc(trackingUrl(delivery.trackingCode))}" target="_blank" rel="noopener">Seguimiento ↗</a></div>${nextButton}${delivery.status === 'en_camino' ? `<button class="button button-outline full-button" data-share-location="${esc(delivery.id)}">${watchingDeliveryId === delivery.id ? 'Dejar de compartir ubicación' : 'Compartir mi ubicación'}</button>` : ''}<small class="form-note">Pedido ${esc(delivery.trackingCode)} · ${new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(delivery.createdAt))}</small></article>`;
  }).join('') : '<div class="panel-card courier-empty"><h2>No tienes entregas pendientes</h2><p>Las entregas aparecerán aquí cuando la tienda te las asigne.</p></div>';
}
async function refreshDeliveries() {
  deliveries = await getCourierData(token, storeSlug);
  renderDeliveries();
}
function stopLocationSharing() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  watchingDeliveryId = '';
}
function startLocationSharing(deliveryId) {
  if (!navigator.geolocation) return toast('Este dispositivo no ofrece geolocalización.');
  if (watchingDeliveryId === deliveryId) {
    stopLocationSharing();
    renderDeliveries();
    return;
  }
  stopLocationSharing();
  watchingDeliveryId = deliveryId;
  lastLocationSentAt = 0;
  watchId = navigator.geolocation.watchPosition(async position => {
    if (Date.now() - lastLocationSentAt < 20000) return;
    lastLocationSentAt = Date.now();
    try {
      await updateCourierDelivery(token, storeSlug, deliveryId, null, {
        lat: position.coords.latitude,
        lng: position.coords.longitude
      });
      toast('Ubicación actualizada para el cliente.');
    } catch (error) {
      stopLocationSharing();
      renderDeliveries();
      toast(error.message || 'No se pudo compartir la ubicación.');
    }
  }, error => {
    stopLocationSharing();
    renderDeliveries();
    toast(error.code === 1 ? 'Permite la ubicación para compartirla.' : 'No se pudo obtener tu ubicación.');
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  renderDeliveries();
  toast('Compartiendo ubicación mientras esta pantalla esté abierta.');
}
async function showApp(assignedDeliveries) {
  deliveries = assignedDeliveries || await getCourierData(token, storeSlug);
  $('#courier-login-panel').classList.add('hidden');
  $('#courier-app').classList.remove('hidden');
  $('#courier-logout').classList.remove('hidden');
  renderDeliveries();
}
function init() {
  applyCourierBrand();
  applyCourierSeason();
  Promise.all([getPublicData(storeSlug), getPublicPromotions(storeSlug)])
    .then(([data, promotions]) => {
      applyCourierBrand(data.config);
      applyCourierSeason(data.config, promotions);
    })
    .catch(error => console.warn('No se pudo cargar la presentación estacional del repartidor.', error));
  const authPanels = [...document.querySelectorAll('[data-courier-auth-panel]')];
  const authTabs = [...document.querySelectorAll('[data-courier-auth-tab]')];
  function selectCourierAuthTab(name) {
    authTabs.forEach(button => {
      const selected = button.dataset.courierAuthTab === name;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-selected', String(selected));
    });
    authPanels.forEach(panel => panel.classList.toggle('hidden', panel.dataset.courierAuthPanel !== name));
  }
  authTabs.forEach(button => button.addEventListener('click', () => selectCourierAuthTab(button.dataset.courierAuthTab)));

  const recoveryParams = new URLSearchParams(location.hash.startsWith('#') ? location.hash.slice(1) : location.search);
  if (recoveryParams.get('type') === 'recovery') {
    const recoveryToken = recoveryParams.get('access_token') || '';
    if (recoveryToken) token = recoveryToken;
    authPanels.forEach(panel => panel.classList.add('hidden'));
    $('#courier-reset-form').classList.remove('hidden');
  } else if (inviteToken) {
    selectCourierAuthTab('activate');
  } else {
    selectCourierAuthTab('login');
  }

  $('#courier-activate-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form).entries());
    if (fields.password !== fields.confirmation) {
      $('#courier-login-note').textContent = 'Las contraseñas no coinciden.';
      return;
    }
    const button = getCourierFormSubmitButton(form);
    if (!button) return;
    button.disabled = true;
    try {
      const redirectUrl = new URL('../domicilios/', location.href);
      redirectUrl.searchParams.set('tienda', storeSlug);
      if (inviteToken) redirectUrl.searchParams.set('invite', inviteToken);
      const data = await signUpCourier(
        fields.email.trim(),
        fields.password,
        redirectUrl.href,
        storeSlug,
        inviteToken
      );
      if (data.access_token) {
        token = data.access_token;
        sessionStorage.setItem(tokenKey, token);
        if (inviteToken) await acceptCourierInvitation(token, storeSlug, inviteToken);
        clearInvitationParam();
        const assigned = await getCourierData(token, storeSlug);
        await showApp(assigned);
        toast('Cuenta creada y vinculada.');
      } else {
        $('#courier-login-note').textContent = 'Cuenta creada. Confirma el correo recibido y luego inicia sesión con tu contraseña.';
        selectCourierAuthTab('login');
      }
    } catch (error) {
      $('#courier-login-note').textContent = error.message || 'No se pudo crear la cuenta.';
    } finally {
      button.disabled = false;
    }
  });

  $('#courier-login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = getCourierFormSubmitButton(form);
    if (!button) return;
    button.disabled = true;
    $('#courier-login-note').textContent = 'Verificando acceso…';
    try {
      const auth = await signInCourier(form.elements.email.value.trim(), form.elements.password.value);
      token = auth.access_token;
      if (!token) throw new Error('Supabase no devolvió una sesión activa.');
      if (inviteToken) {
        await acceptCourierInvitation(token, storeSlug, inviteToken);
        clearInvitationParam();
      }
      const assignedDeliveries = await getCourierData(token, storeSlug);
      sessionStorage.setItem(tokenKey, token);
      $('#courier-login-note').textContent = '';
      await showApp(assignedDeliveries);
    } catch (error) {
      token = '';
      sessionStorage.removeItem(tokenKey);
      $('#courier-login-note').textContent = error.message || 'No se pudo validar la cuenta de domiciliario.';
    } finally {
      button.disabled = false;
    }
  });
  $('#courier-recover-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = getCourierFormSubmitButton(form);
    if (!button) return;
    button.disabled = true;
    try {
      await resetCourierPassword(
        form.elements.email.value.trim(),
        new URL(`../domicilios/?tienda=${encodeURIComponent(storeSlug)}&type=recovery`, location.href).href
      );
      $('#courier-login-note').textContent = 'Revisa tu correo. El enlace abrirá el formulario para crear una contraseña nueva.';
    } catch (error) {
      $('#courier-login-note').textContent = error.message || 'No se pudo enviar el enlace de recuperación.';
    } finally {
      button.disabled = false;
    }
  });
  $('#courier-reset-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form).entries());
    if (fields.password !== fields.confirmation) {
      $('#courier-login-note').textContent = 'Las contraseñas no coinciden.';
      return;
    }
    const button = getCourierFormSubmitButton(form);
    if (!button) return;
    button.disabled = true;
    try {
      if (!token) throw new Error('El enlace de recuperación ya venció o no contiene una sesión válida.');
      await updateCourierPassword(token, fields.password);
      authPanels.forEach(panel => panel.classList.add('hidden'));
      selectCourierAuthTab('login');
      $('#courier-login-note').textContent = 'Contraseña actualizada. Ya puedes iniciar sesión.';
      history.replaceState({}, '', new URL(`../domicilios/?tienda=${encodeURIComponent(storeSlug)}`, location.href).href);
    } catch (error) {
      $('#courier-login-note').textContent = error.message || 'No se pudo actualizar la contraseña.';
    } finally {
      button.disabled = false;
    }
  });
  $('#courier-refresh').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await refreshDeliveries(); } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  });
  $('#courier-logout').addEventListener('click', () => {
    stopLocationSharing();
    token = '';
    sessionStorage.removeItem(tokenKey);
    $('#courier-app').classList.add('hidden');
    $('#courier-login-panel').classList.remove('hidden');
    $('#courier-logout').classList.add('hidden');
    $('#courier-login-form').reset();
  });
  $('#courier-deliveries').addEventListener('click', async event => {
    const statusButton = event.target.closest('[data-status-delivery]');
    const locationButton = event.target.closest('[data-share-location]');
    if (locationButton) return startLocationSharing(locationButton.dataset.shareLocation);
    if (!statusButton) return;
    statusButton.disabled = true;
    try {
      stopLocationSharing();
      await updateCourierDelivery(token, storeSlug, statusButton.dataset.statusDelivery, statusButton.dataset.nextStatus);
      await refreshDeliveries();
      toast(statusButton.dataset.nextStatus === 'entregado' ? 'Entrega marcada como realizada.' : 'Pedido marcado en camino.');
    } catch (error) {
      toast(error.message || 'No se pudo actualizar el estado.');
    } finally {
      statusButton.disabled = false;
    }
  });
  window.addEventListener('beforeunload', stopLocationSharing);
  if (token) (async () => {
    if (inviteToken) {
      await acceptCourierInvitation(token, storeSlug, inviteToken);
      clearInvitationParam();
    }
    await showApp();
  })().catch(error => {
    token = '';
    sessionStorage.removeItem(tokenKey);
    $('#courier-login-note').textContent = error.message;
  });
  window.setInterval(() => {
    if (token && !document.hidden) refreshDeliveries().catch(error => toast(error.message));
  }, 30000);
}
document.addEventListener('DOMContentLoaded', init);
