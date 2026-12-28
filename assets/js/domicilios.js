import { acceptCourierInvitation, applyBrandContrast, getCourierData, getCourierEarnings, getCourierProfile, getPublicData, getPublicPromotions, resetCourierPassword, signInCourier, signUpCourier, updateCourierPassword, updateCourierDelivery, updateCourierProfile, stopCourierDeliveryLocation } from './api.js';
import { applySeasonalPresentation, getSeasonalExperience } from './seasonal.js';

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const storeSlug = String(params.get('tienda') || params.get('store') || 'nico-the-world').trim().toLowerCase();
const inviteToken = String(params.get('invite') || '').trim();
const tokenKey = `ntw-courier-session-v1:${encodeURIComponent(storeSlug)}`;
let token = sessionStorage.getItem(tokenKey) || '';
let deliveries = [];
let courierProfile = null;
let earnings = { today: 0, month: 0, pending: 0, paid: 0 };
let profileFormDirty = false;
let watchId = null;
let watchingDeliveryId = '';
let locationShareGeneration = 0;
let locationUpdatePromise = Promise.resolve();
let locationUpdatePending = false;
let lastLocationSentAt = 0;
let pendingLocation = null;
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
  const destinationLat = delivery.customerLat ?? (delivery.fulfillmentType === 'pickup' ? courierProfile?.pickupLat : null);
  const destinationLng = delivery.customerLng ?? (delivery.fulfillmentType === 'pickup' ? courierProfile?.pickupLng : null);
  const hasDestinationCoordinates = destinationLat != null && destinationLng != null;
  const query = hasDestinationCoordinates
    ? `${destinationLat},${destinationLng}`
    : delivery.fulfillmentType === 'pickup'
      ? courierProfile?.pickupAddress || delivery.address
      : delivery.address;
  const google = !query ? '' : hasDestinationCoordinates
    ? `https://maps.google.com/?q=${encodeURIComponent(query)}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  const waze = !query ? '' : hasDestinationCoordinates
    ? `https://waze.com/ul?ll=${encodeURIComponent(query)}&navigate=yes`
    : `https://waze.com/ul?q=${encodeURIComponent(query)}&navigate=yes`;
  const hasPickupCoordinates = courierProfile?.pickupLat != null && courierProfile?.pickupLng != null;
  const pickupQuery = hasPickupCoordinates
    ? `${courierProfile.pickupLat},${courierProfile.pickupLng}`
    : courierProfile?.pickupAddress || '';
  return {
    google,
    waze,
    pickupGoogle: pickupQuery ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(pickupQuery)}` : '',
    pickupWaze: hasPickupCoordinates
      ? `https://waze.com/ul?ll=${encodeURIComponent(pickupQuery)}&navigate=yes`
      : pickupQuery ? `https://waze.com/ul?q=${encodeURIComponent(pickupQuery)}&navigate=yes` : ''
  };
}
function renderDeliveries() {
  $('#courier-deliveries').innerHTML = deliveries.length ? deliveries.map(delivery => {
    const routes = routeLinks(delivery);
    const fee = delivery.agreedFee ?? delivery.finalFee ?? delivery.estimatedFee;
    const collect = delivery.paymentMethod === 'contra_entrega' ? delivery.orderTotal + fee : null;
    const nextButton = delivery.status === 'asignado'
      ? `<button class="button button-lime full-button" data-status-delivery="${esc(delivery.id)}" data-next-status="en_camino">Iniciar ruta · En camino</button>`
      : delivery.status === 'en_camino'
        ? `<button class="button button-lime full-button" data-status-delivery="${esc(delivery.id)}" data-next-status="entregado">Confirmar entrega realizada</button>`
        : '';
    const settlementStatus = delivery.settlementStatus || 'unsettled';
    const settlementLabel = settlementStatus === 'settled' ? 'Pagado' : settlementStatus === 'pending_review' ? 'En revisión' : 'En espera de pago';
    const feeState = delivery.agreedFee != null || delivery.finalFee != null ? 'asignada' : 'estimada';
    return `<article class="courier-card" data-courier-delivery="${esc(delivery.id)}"><div class="courier-card-heading"><div><span class="eyebrow">${delivery.fulfillmentType === 'pickup' ? 'RECOGER EN TIENDA' : 'DOMICILIO · ' + esc(delivery.zoneName || '')}</span><h2>${esc(delivery.customerName || 'Cliente')}</h2></div><span class="status-pill">${esc(delivery.status.replaceAll('_', ' '))}</span></div><p class="courier-address">${esc(delivery.address || courierProfile?.pickupAddress || 'Recogida en tienda')}</p><div class="courier-payment"><span>${delivery.paymentMethod === 'contra_entrega' ? 'Contra entrega' : 'Transferencia'}</span><b>${collect == null ? `Pedido ${money(delivery.orderTotal)}` : `Cobrar ${money(collect)}`}</b><small>Tarifa ${feeState}: ${money(fee)} · Liquidación: ${settlementLabel}${delivery.paymentMethod === 'contra_entrega' ? ` · Incluida en el cobro: ${money(collect)}` : ''}</small></div><div class="courier-links">${routes.pickupGoogle ? `<a class="small-action" href="${esc(routes.pickupGoogle)}" target="_blank" rel="noopener">Google Maps recogida ↗</a><a class="small-action" href="${esc(routes.pickupWaze)}" target="_blank" rel="noopener">Waze recogida ↗</a>` : ''}${routes.google ? `<a class="small-action" href="${esc(routes.google)}" target="_blank" rel="noopener">Google Maps destino ↗</a>` : ''}${routes.waze ? `<a class="small-action" href="${esc(routes.waze)}" target="_blank" rel="noopener">Waze destino ↗</a>` : ''}${delivery.customerPhone ? `<a class="small-action" href="https://wa.me/${esc(delivery.customerPhone.replace(/\D/g, ''))}" target="_blank" rel="noopener">WhatsApp cliente ↗</a>` : ''}<a class="small-action" href="${esc(trackingUrl(delivery.trackingCode))}" target="_blank" rel="noopener">Seguimiento ↗</a></div>${nextButton}${delivery.status === 'en_camino' ? `<button class="button button-outline full-button" data-share-location="${esc(delivery.id)}">${watchingDeliveryId === delivery.id ? 'Dejar de compartir ubicación' : 'Compartir mi ubicación'}</button>` : ''}<small class="form-note">Pedido ${esc(delivery.trackingCode)} · ${new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(delivery.deliveredAt || delivery.createdAt))}</small></article>`;
  }).join('') : '<div class="panel-card courier-empty"><h2>No tienes entregas asignadas</h2><p>Las entregas aparecerán aquí cuando la tienda te las asigne.</p></div>';
}
function renderEarnings() {
  $('#courier-today-earnings').textContent = money(earnings.today);
  $('#courier-month-earnings').textContent = money(earnings.month);
  $('#courier-pending-payment').textContent = money(earnings.pending);
  $('#courier-paid-payment').textContent = money(earnings.paid);
}
function renderProfile() {
  if (!courierProfile) return;
  const form = $('#courier-profile-form');
  if (!profileFormDirty) {
    form.elements.contactPhone.value = courierProfile.contactPhone || '';
    form.elements.vehicle.value = courierProfile.vehicle || '';
    form.elements.availabilityStatus.value = courierProfile.availabilityStatus || 'disponible';
  }
  const phone = String(courierProfile.storeWhatsapp || '').replace(/\D/g, '');
  const whatsapp = $('#courier-store-whatsapp');
  whatsapp.classList.toggle('hidden', !phone);
  whatsapp.href = phone ? `https://wa.me/${phone}?text=${encodeURIComponent(`Hola, soy ${courierProfile.name || 'tu domiciliario'}.`)}` : '#';
}
function renderConnectivity() {
  const node = $('#courier-connectivity');
  const offline = !navigator.onLine;
  node.textContent = offline
    ? `Sin conexión${pendingLocation ? ' · 1 ubicación pendiente en memoria' : ''}. Se reintentará al recuperar señal.`
    : pendingLocation ? 'Con conexión · 1 ubicación pendiente de envío.' : 'Con conexión · sin acciones pendientes.';
  node.classList.toggle('offline', offline);
}
async function refreshDeliveries(assignedDeliveries = null) {
  const [nextDeliveries, nextProfile, nextEarnings] = await Promise.all([
    assignedDeliveries ? Promise.resolve(assignedDeliveries) : getCourierData(token, storeSlug),
    getCourierProfile(token, storeSlug),
    getCourierEarnings(token, storeSlug)
  ]);
  deliveries = nextDeliveries;
  courierProfile = nextProfile;
  earnings = nextEarnings;
  if (watchingDeliveryId
    && !deliveries.some(delivery => delivery.id === watchingDeliveryId && delivery.status === 'en_camino')) {
    stopLocationSharing();
  }
  renderProfile();
  renderEarnings();
  renderDeliveries();
  renderConnectivity();
}
function stopLocationSharing(clearRemote = false) {
  const deliveryId = watchingDeliveryId;
  const sessionToken = token;
  const pendingUpdate = locationUpdatePromise;
  locationShareGeneration += 1;
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  watchingDeliveryId = '';
  pendingLocation = null;
  renderConnectivity();
  if (clearRemote && deliveryId && sessionToken && navigator.onLine) {
    pendingUpdate.catch(() => {})
      .then(() => stopCourierDeliveryLocation(sessionToken, storeSlug, deliveryId))
      .catch(error => toast(error.message || 'No se pudo pausar la ubicación en el seguimiento.'));
  }
}
function startLocationSharing(deliveryId) {
  if (!navigator.geolocation) return toast('Este dispositivo no ofrece geolocalización.');
  if (!deliveries.some(delivery => delivery.id === deliveryId && delivery.status === 'en_camino')) {
    return toast('Solo puedes compartir ubicación durante una entrega en ruta.');
  }
  if (watchingDeliveryId === deliveryId) {
    stopLocationSharing(true);
    renderDeliveries();
    toast(navigator.onLine ? 'Ubicación pausada para el cliente.' : 'Pausa local; la última ubicación se ocultará al vencer su vigencia.');
    return;
  }
  stopLocationSharing(true);
  watchingDeliveryId = deliveryId;
  const generation = ++locationShareGeneration;
  lastLocationSentAt = 0;
  watchId = navigator.geolocation.watchPosition(async position => {
    if (generation !== locationShareGeneration) return;
    if (Date.now() - lastLocationSentAt < 20000) return;
    lastLocationSentAt = Date.now();
    const location = {
      lat: position.coords.latitude,
      lng: position.coords.longitude
    };
    if (!navigator.onLine) {
      pendingLocation = { deliveryId, location };
      renderConnectivity();
      return;
    }
    if (locationUpdatePending) return;
    try {
      locationUpdatePending = true;
      locationUpdatePromise = locationUpdatePromise.catch(() => {})
        .then(() => updateCourierDelivery(token, storeSlug, deliveryId, null, location))
        .finally(() => { locationUpdatePending = false; });
      await locationUpdatePromise;
      if (pendingLocation?.deliveryId === deliveryId) pendingLocation = null;
      renderConnectivity();
    } catch (error) {
      if (!navigator.onLine) {
        pendingLocation = { deliveryId, location };
        renderConnectivity();
        return;
      }
      stopLocationSharing(true);
      renderDeliveries();
      toast(error.message || 'No se pudo compartir la ubicación.');
    }
  }, error => {
    stopLocationSharing(true);
    renderDeliveries();
    toast(error.code === 1 ? 'Permite la ubicación para compartirla.' : 'No se pudo obtener tu ubicación.');
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  renderDeliveries();
  toast('Compartiendo ubicación mientras esta pantalla esté abierta.');
}
async function flushPendingLocation() {
  if (!pendingLocation || !navigator.onLine || !watchingDeliveryId) return;
  if (locationUpdatePending) return;
  const pending = pendingLocation;
  if (pending.deliveryId !== watchingDeliveryId
    || !deliveries.some(delivery => delivery.id === pending.deliveryId && delivery.status === 'en_camino')) {
    pendingLocation = null;
    renderConnectivity();
    return;
  }
  try {
    locationUpdatePending = true;
    locationUpdatePromise = locationUpdatePromise.catch(() => {})
      .then(() => updateCourierDelivery(token, storeSlug, pending.deliveryId, null, pending.location))
      .finally(() => { locationUpdatePending = false; });
    await locationUpdatePromise;
    if (pendingLocation === pending) pendingLocation = null;
    renderConnectivity();
  } catch (error) {
    if (navigator.onLine) toast(error.message || 'No se pudo enviar la ubicación pendiente.');
  }
}
async function showApp(assignedDeliveries = null) {
  await refreshDeliveries(assignedDeliveries);
  $('#courier-login-panel').classList.add('hidden');
  $('#courier-app').classList.remove('hidden');
  $('#courier-logout').classList.remove('hidden');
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
  $('#courier-profile-form').addEventListener('input', () => { profileFormDirty = true; });
  $('#courier-profile-form').addEventListener('change', () => { profileFormDirty = true; });
  $('#courier-profile-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const note = $('#courier-profile-note');
    button.disabled = true;
    note.textContent = 'Guardando perfil…';
    try {
      const profile = {
        contactPhone: form.elements.contactPhone.value.trim(),
        vehicle: form.elements.vehicle.value.trim(),
        availabilityStatus: form.elements.availabilityStatus.value
      };
      await updateCourierProfile(token, storeSlug, profile);
      courierProfile = { ...courierProfile, ...profile };
      profileFormDirty = false;
      renderProfile();
      note.textContent = 'Perfil actualizado.';
    } catch (error) {
      note.textContent = error.message || 'No se pudo guardar el perfil.';
    } finally {
      button.disabled = false;
    }
  });
  window.addEventListener('online', () => {
    renderConnectivity();
    if (token) refreshDeliveries().then(flushPendingLocation).catch(error => toast(error.message));
  });
  window.addEventListener('offline', renderConnectivity);
  $('#courier-logout').addEventListener('click', () => {
    stopLocationSharing(true);
    token = '';
    profileFormDirty = false;
    courierProfile = null;
    deliveries = [];
    earnings = { today: 0, month: 0, pending: 0, paid: 0 };
    sessionStorage.removeItem(tokenKey);
    $('#courier-app').classList.add('hidden');
    $('#courier-login-panel').classList.remove('hidden');
    $('#courier-logout').classList.add('hidden');
    $('#courier-login-form').reset();
    $('#courier-profile-form').reset();
    $('#courier-profile-note').textContent = '';
  });
  $('#courier-deliveries').addEventListener('click', async event => {
    const statusButton = event.target.closest('[data-status-delivery]');
    const locationButton = event.target.closest('[data-share-location]');
    if (locationButton) return startLocationSharing(locationButton.dataset.shareLocation);
    if (!statusButton) return;
    if (statusButton.dataset.nextStatus === 'entregado'
      && !confirm('¿Confirmas que completaste esta entrega?')) return;
    statusButton.disabled = true;
    try {
      stopLocationSharing(true);
      await updateCourierDelivery(token, storeSlug, statusButton.dataset.statusDelivery, statusButton.dataset.nextStatus);
      await refreshDeliveries();
      toast(statusButton.dataset.nextStatus === 'entregado' ? 'Entrega marcada como realizada.' : 'Pedido marcado en camino.');
    } catch (error) {
      toast(error.message || 'No se pudo actualizar el estado.');
    } finally {
      statusButton.disabled = false;
    }
  });
  window.addEventListener('beforeunload', () => stopLocationSharing());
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
