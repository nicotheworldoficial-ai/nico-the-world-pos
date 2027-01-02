import { acceptCourierInvitation, applyBrandContrast, getCourierData, getCourierEarnings, getCourierProfile, getPublicData, getPublicPromotions, resetCourierPassword, signInCourier, signUpCourier, updateCourierPassword, updateCourierDelivery, updateCourierProfile, stopCourierDeliveryLocation, setCourierPresenceLocation } from './api.js?v=20270105r2';
import { applySeasonalPresentation, getSeasonalExperience } from './seasonal.js?v=20270105r2';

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
let locationShareGeneration = 0;
let locationUpdatePromise = Promise.resolve();
let locationUpdatePending = false;
let gpsManuallyPaused = true;
let devicePosition = null;
let mapInstance = null;
let mapMarkers = {};
let mapRoute = null;
let leafletPromise = null;
let mapLoadFailed = false;
let mapBoundsKey = '';
let mapHasDevicePosition = false;
let lastLocationSentAt = 0;
let pendingLocation = null;
let hasLoadedAssignedDeliveries = false;
const highlightedDeliveryIds = new Set();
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
  ribbon.classList.remove('is-fixed');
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
  const destinationReady = Boolean(delivery.productPickedUpAt || delivery.status === 'en_camino');
  const query = hasDestinationCoordinates
    ? `${destinationLat},${destinationLng}`
    : delivery.fulfillmentType === 'pickup'
      ? courierProfile?.pickupAddress || delivery.address
      : delivery.address;
  const google = !query || !destinationReady ? '' : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(query)}`;
  const waze = !query || !destinationReady ? '' : hasDestinationCoordinates
    ? `https://waze.com/ul?ll=${encodeURIComponent(query)}&navigate=yes`
    : `https://waze.com/ul?q=${encodeURIComponent(query)}&navigate=yes`;
  const pickupLat = delivery.pickupLat ?? courierProfile?.pickupLat;
  const pickupLng = delivery.pickupLng ?? courierProfile?.pickupLng;
  const hasPickupCoordinates = pickupLat != null && pickupLng != null;
  const pickupQuery = hasPickupCoordinates
    ? `${pickupLat},${pickupLng}`
    : delivery.pickupAddress || courierProfile?.pickupAddress || '';
  return {
    google,
    waze,
    pickupGoogle: pickupQuery ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(pickupQuery)}` : '',
    pickupWaze: hasPickupCoordinates
      ? `https://waze.com/ul?ll=${encodeURIComponent(pickupQuery)}&navigate=yes`
      : pickupQuery ? `https://waze.com/ul?q=${encodeURIComponent(pickupQuery)}&navigate=yes` : ''
  };
}
function activeDelivery() {
  return deliveries.find(delivery => delivery.status === 'en_camino')
    || deliveries.find(delivery => delivery.status === 'asignado')
    || null;
}
function setGpsStatus(state) {
  const node = $('#courier-gps-status');
  const labels = {
    active: 'Activo',
    denied: 'Permiso denegado',
    searching: 'Buscando señal',
    paused: 'Pausado'
  };
  node.className = `courier-gps-status ${state}`;
  node.innerHTML = `<i aria-hidden="true"></i>${labels[state] || labels.paused}`;
  $('#courier-gps-toggle').textContent = state === 'active' || state === 'searching'
    ? 'Pausar GPS'
    : state === 'denied' ? 'Reintentar GPS' : 'Activar GPS';
}
function setMapNote(message) {
  const prefix = mapLoadFailed ? 'El mapa no se pudo cargar. ' : '';
  $('#courier-map-note').textContent = `${prefix}${message} La línea punteada es una referencia directa; Google Maps o Waze calculan la ruta por calles.`;
}
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    stylesheet.crossOrigin = 'anonymous';
    document.head.append(stylesheet);
    const script = document.createElement('script');
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.crossOrigin = 'anonymous';
    script.onload = () => window.L ? resolve(window.L) : reject(new Error('Leaflet no quedó disponible.'));
    script.onerror = () => reject(new Error('No se pudo cargar el mapa. Revisa la conexión.'));
    document.head.append(script);
  }).catch(error => {
    leafletPromise = null;
    throw error;
  });
  return leafletPromise;
}
async function setupOperationalMap() {
  try {
    const L = await loadLeaflet();
    const container = $('#courier-map');
    if (!mapInstance) {
      mapInstance = L.map(container, { zoomControl: true, scrollWheelZoom: false }).setView([0, 0], 2);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }).addTo(mapInstance);
      mapBoundsKey = '';
    }
    window.setTimeout(() => mapInstance?.invalidateSize(), 50);
    mapLoadFailed = false;
    renderOperationalMap();
  } catch (error) {
    mapLoadFailed = true;
    setMapNote(`${error.message} El GPS puede seguir activo y mostrar su estado.`);
  }
}
function updateMapLink(selector, url) {
  const link = $(selector);
  link.classList.toggle('hidden', !url);
  if (url) link.href = url;
  else link.removeAttribute('href');
}
function renderOperationalMap() {
  if (!mapInstance || !window.L) return;
  const L = window.L;
  const delivery = activeDelivery();
  const pickup = delivery?.pickupLat != null && delivery?.pickupLng != null
    ? [delivery.pickupLat, delivery.pickupLng]
    : courierProfile?.pickupLat != null && courierProfile?.pickupLng != null
      ? [courierProfile.pickupLat, courierProfile.pickupLng]
    : null;
  const destination = delivery?.customerLat != null && delivery?.customerLng != null
    ? [delivery.customerLat, delivery.customerLng]
    : null;
  const device = devicePosition ? [devicePosition.lat, devicePosition.lng] : null;
  const setMarker = (key, coordinates, label, type) => {
    if (!coordinates) {
      if (mapMarkers[key]) mapInstance.removeLayer(mapMarkers[key]);
      delete mapMarkers[key];
      return;
    }
    const icon = L.divIcon({
      className: '',
      html: `<div class="courier-map-pin ${type}" title="${esc(label)}"><span></span></div>`,
      iconSize: [30, 36],
      iconAnchor: [15, 34]
    });
    if (!mapMarkers[key]) mapMarkers[key] = L.marker(coordinates, { icon }).addTo(mapInstance);
    else mapMarkers[key].setLatLng(coordinates).setIcon(icon);
    mapMarkers[key].bindPopup(esc(label));
  };
  setMarker('pickup', pickup, delivery?.pickupLabel || 'Punto de recogida', 'pickup');
  setMarker('destination', destination, delivery?.address || 'Destino del cliente', 'destination');
  setMarker('device', device, 'Tu ubicación', 'device');

  if (mapRoute) mapInstance.removeLayer(mapRoute);
  const pickedUp = Boolean(delivery?.productPickedUpAt || delivery?.status === 'en_camino');
  const routePoints = pickedUp
    ? device && destination ? [device, destination] : pickup && destination ? [pickup, destination] : []
    : device && pickup ? [device, pickup] : [];
  mapRoute = routePoints.length > 1
    ? L.polyline(routePoints, { color: '#2563eb', weight: 4, opacity: 0.78, dashArray: '8 7' }).addTo(mapInstance)
    : null;

  const routes = delivery ? routeLinks(delivery) : routeLinks({
    fulfillmentType: 'delivery',
    address: '',
    customerLat: null,
    customerLng: null
  });
  updateMapLink('#courier-map-pickup-google', pickedUp ? '' : routes.pickupGoogle);
  updateMapLink('#courier-map-pickup-waze', pickedUp ? '' : routes.pickupWaze);
  updateMapLink('#courier-map-destination-google', delivery ? routes.google : '');
  updateMapLink('#courier-map-destination-waze', delivery ? routes.waze : '');

  const fitKey = `${delivery?.id || ''}:${pickup?.join(',') || ''}:${destination?.join(',') || ''}`;
  if (fitKey !== mapBoundsKey || device && !mapHasDevicePosition) {
    const points = [pickup, destination, device].filter(Boolean);
    if (points.length) mapInstance.fitBounds(L.latLngBounds(points), { padding: [28, 28], maxZoom: 15 });
    mapBoundsKey = fitKey;
  }
  mapHasDevicePosition = Boolean(device);
}
function renderDeliveries() {
  $('#courier-deliveries').innerHTML = deliveries.length ? deliveries.map(delivery => {
    const routes = routeLinks(delivery);
    const fee = delivery.agreedFee ?? delivery.finalFee ?? delivery.estimatedFee;
    const collect = delivery.paymentMethod === 'contra_entrega' ? delivery.orderTotal + fee : null;
    const routeModeButton = courierProfile?.availabilityStatus === 'en_ruta'
      ? ''
      : `<button class="button button-outline full-button" data-set-route-mode>Activar estado En ruta</button>`;
    const nextButton = delivery.status === 'asignado' && !delivery.courierAcceptedAt
      ? `<button class="button button-lime full-button" data-status-delivery="${esc(delivery.id)}" data-next-status="aceptado">Aceptar pedido</button>`
      : delivery.status === 'asignado' && !delivery.pickupArrivedAt
      ? `${courierProfile?.availabilityStatus === 'en_ruta'
        ? `<button class="button button-lime full-button" data-status-delivery="${esc(delivery.id)}" data-next-status="recogida">Llegué a recogida</button>`
        : routeModeButton}`
      : delivery.status === 'asignado' && !delivery.productPickedUpAt
        ? `${courierProfile?.availabilityStatus === 'en_ruta'
          ? `<button class="button button-lime full-button" data-status-delivery="${esc(delivery.id)}" data-next-status="producto_recogido">Producto recogido</button>`
          : routeModeButton}`
      : delivery.status === 'asignado' && delivery.productPickedUpAt
        ? `${courierProfile?.availabilityStatus === 'en_ruta'
          ? `<button class="button button-lime full-button" data-status-delivery="${esc(delivery.id)}" data-next-status="en_camino">En camino</button>`
          : routeModeButton}`
      : delivery.status === 'en_camino'
        ? `<button class="button button-lime full-button" data-status-delivery="${esc(delivery.id)}" data-next-status="entregado">Confirmar entrega realizada</button>`
        : '';
    const settlementStatus = delivery.settlementStatus || 'unsettled';
    const settlementLabel = settlementStatus === 'settled' ? 'Pagado' : settlementStatus === 'pending_review' ? 'En revisión' : 'En espera de pago';
    const feeState = delivery.agreedFee != null || delivery.finalFee != null ? 'asignada' : 'estimada';
    const statusText = delivery.status === 'en_camino'
      ? 'En camino'
      : delivery.status === 'entregado' ? 'Entregado' : 'Asignado';
    const phone = String(delivery.customerPhone || '').replace(/\D/g, '');
    const pickupMessage = `Hola ${delivery.customerName || 'Cliente'}, tu pedido #${delivery.trackingCode} ya fue recogido en ${delivery.pickupLabel || courierProfile?.storeName || 'la sede'} por ${courierProfile?.name || 'tu domiciliario'}.`;
    const routeMessage = `Hola ${delivery.customerName || 'Cliente'}, tu pedido #${delivery.trackingCode} ya va en camino. Sigue tu entrega aquí: ${trackingUrl(delivery.trackingCode)}`;
    const pickupWhatsApp = delivery.productPickedUpAt && phone
      ? `<a class="small-action" href="https://wa.me/${phone}?text=${encodeURIComponent(pickupMessage)}" target="_blank" rel="noopener">Avisar: producto recogido ↗</a>` : '';
    const routeWhatsApp = delivery.status === 'en_camino' && phone
      ? `<a class="small-action" href="https://wa.me/${phone}?text=${encodeURIComponent(routeMessage)}" target="_blank" rel="noopener">Avisar: pedido en camino ↗</a>` : '';
    return `<article class="courier-card${highlightedDeliveryIds.has(delivery.id) ? ' courier-card-new' : ''}" data-courier-delivery="${esc(delivery.id)}"><div class="courier-card-heading"><div><span class="eyebrow">${delivery.fulfillmentType === 'pickup' ? 'RECOGER EN TIENDA' : 'DOMICILIO · ' + esc(delivery.zoneName || '')}</span><h2>${esc(delivery.customerName || 'Cliente')}</h2></div><span class="status-pill">${statusText}</span></div><p class="courier-address">${esc(delivery.address || courierProfile?.pickupAddress || 'Recogida en tienda')}${delivery.customerReference ? ` · ${esc(delivery.customerReference)}` : ''}</p><p class="form-note">Recogida: <b>${esc(delivery.pickupLabel || 'Punto de recogida')}</b>${delivery.pickupAddress ? ` · ${esc(delivery.pickupAddress)}` : ''}</p><div class="courier-payment"><span>${delivery.paymentMethod === 'contra_entrega' ? 'Contra entrega' : 'Transferencia'}</span><b>${collect == null ? `Pedido ${money(delivery.orderTotal)}` : `Cobrar ${money(collect)}`}</b><small>Tarifa ${feeState}: ${money(fee)} · Liquidación: ${settlementLabel}${delivery.paymentMethod === 'contra_entrega' ? ` · Incluida en el cobro: ${money(collect)}` : ''}</small></div><div class="courier-links">${!delivery.productPickedUpAt && routes.pickupGoogle ? `<a class="small-action" href="${esc(routes.pickupGoogle)}" target="_blank" rel="noopener">Iniciar ruta · Google Maps ↗</a><a class="small-action" href="${esc(routes.pickupWaze)}" target="_blank" rel="noopener">Iniciar ruta · Waze ↗</a>` : ''}${routes.google ? `<a class="small-action" href="${esc(routes.google)}" target="_blank" rel="noopener">Destino · Google Maps ↗</a>` : ''}${routes.waze ? `<a class="small-action" href="${esc(routes.waze)}" target="_blank" rel="noopener">Destino · Waze ↗</a>` : ''}${phone ? `<a class="small-action" href="https://wa.me/${phone}" target="_blank" rel="noopener">WhatsApp cliente ↗</a>` : ''}<a class="small-action" href="${esc(trackingUrl(delivery.trackingCode))}" target="_blank" rel="noopener">Seguimiento ↗</a>${pickupWhatsApp}${routeWhatsApp}</div>${delivery.pickupArrivedAt && delivery.status === 'asignado' ? '<small class="form-note">Llegada a recogida confirmada.</small>' : ''}${nextButton}<small class="form-note">Pedido ${esc(delivery.trackingCode)} · ${new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(delivery.deliveredAt || delivery.createdAt))}</small></article>`;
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
  const availabilityStatus = courierProfile.availabilityStatus || 'disponible';
  const statusLabels = {
    disponible: 'Disponible',
    en_ruta: 'En ruta',
    no_disponible: 'No disponible'
  };
  const statusNode = $('#courier-operational-status');
  statusNode.textContent = statusLabels[availabilityStatus] || statusLabels.disponible;
  statusNode.className = `courier-mode-status${availabilityStatus === 'en_ruta' ? ' route' : availabilityStatus === 'no_disponible' ? ' rest' : ''}`;
  if (!profileFormDirty) {
    form.elements.contactPhone.value = courierProfile.contactPhone || '';
    form.elements.vehicle.value = courierProfile.vehicle || '';
    form.elements.availabilityStatus.value = availabilityStatus;
  }
  if (courierProfile.shiftSessionEnforced === false) {
    $('#courier-profile-note').textContent = 'Para exigir turnos activos, aplica 20261228123000_multisite_pos_courier_shift_hardening.sql en Supabase.';
    $('#courier-profile-note').classList.add('warning');
  } else {
    $('#courier-profile-note').classList.remove('warning');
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
    ? `Sin conexión${pendingLocation ? ' · última ubicación pendiente en memoria' : ''}. Se reintentará al recuperar señal.`
    : pendingLocation ? 'Con conexión · última ubicación pendiente de envío.' : 'Con conexión · sin acciones pendientes.';
  node.classList.toggle('offline', offline);
}
async function refreshDeliveries(assignedDeliveries = null) {
  const [nextDeliveries, nextProfile, nextEarnings] = await Promise.all([
    assignedDeliveries ? Promise.resolve(assignedDeliveries) : getCourierData(token, storeSlug),
    getCourierProfile(token, storeSlug),
    getCourierEarnings(token, storeSlug)
  ]);
  const previousAssignedIds = new Set(deliveries
    .filter(delivery => delivery.status === 'asignado' || delivery.status === 'en_camino')
    .map(delivery => delivery.id));
  deliveries = nextDeliveries;
  courierProfile = nextProfile;
  earnings = nextEarnings;
  const assignedNow = new Set(deliveries
    .filter(delivery => delivery.status === 'asignado' || delivery.status === 'en_camino')
    .map(delivery => delivery.id));
  if (hasLoadedAssignedDeliveries) {
    const newAssignments = [...assignedNow].filter(id => !previousAssignedIds.has(id));
    if (newAssignments.length) {
      newAssignments.forEach(id => highlightedDeliveryIds.add(id));
      toast(newAssignments.length === 1 ? 'Tienes una nueva entrega asignada.' : `Tienes ${newAssignments.length} nuevas entregas asignadas.`);
      window.setTimeout(() => {
        newAssignments.forEach(id => highlightedDeliveryIds.delete(id));
        renderDeliveries();
      }, 10000);
    }
  }
  hasLoadedAssignedDeliveries = true;
  renderProfile();
  renderEarnings();
  renderDeliveries();
  renderOperationalMap();
  renderConnectivity();
  if (courierProfile.availabilityStatus === 'no_disponible' && watchId !== null) {
    gpsManuallyPaused = true;
    await stopOperationalGps(true);
  } else if (!gpsManuallyPaused && watchId === null && courierProfile.availabilityStatus !== 'no_disponible') {
    startOperationalGps();
  }
}
async function clearRemoteLocation(deliveryId, sessionToken = token) {
  if (!sessionToken || !navigator.onLine) return;
  const pendingUpdate = locationUpdatePromise;
  await pendingUpdate.catch(() => {});
  await setCourierPresenceLocation(sessionToken, storeSlug);
  if (deliveryId) {
    const delivery = deliveries.find(item => item.id === deliveryId && item.status === 'en_camino');
    if (delivery) await stopCourierDeliveryLocation(sessionToken, storeSlug, deliveryId);
  }
}
async function stopOperationalGps(clearRemote = false) {
  const deliveryId = activeDelivery()?.id || '';
  const sessionToken = token;
  locationShareGeneration += 1;
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  devicePosition = null;
  pendingLocation = null;
  setGpsStatus('paused');
  setMapNote('GPS pausado. Actívalo cuando estés Disponible o En ruta.');
  renderOperationalMap();
  renderConnectivity();
  if (clearRemote && sessionToken && navigator.onLine) {
    try {
      await clearRemoteLocation(deliveryId, sessionToken);
    } catch (error) {
      toast(error.message || 'No se pudo limpiar la ubicación activa.');
    }
  }
}
async function publishLocation(location, generation) {
  if (generation !== locationShareGeneration || !token || !courierProfile
    || !['disponible', 'en_ruta'].includes(courierProfile.availabilityStatus)) return;
  if (!navigator.onLine) {
    pendingLocation = { location };
    renderConnectivity();
    return;
  }
  if (locationUpdatePending) {
    pendingLocation = { location };
    renderConnectivity();
    return;
  }
  const active = activeDelivery();
  const publicDeliveryId = courierProfile.availabilityStatus === 'en_ruta'
    && active?.status === 'en_camino' ? active.id : '';
  const sessionToken = token;
  try {
    locationUpdatePending = true;
    locationUpdatePromise = locationUpdatePromise.catch(() => {})
      .then(async () => {
        await setCourierPresenceLocation(sessionToken, storeSlug, location);
        if (publicDeliveryId) {
          await updateCourierDelivery(sessionToken, storeSlug, publicDeliveryId, null, location);
        }
      })
      .finally(() => { locationUpdatePending = false; });
    await locationUpdatePromise;
    if (pendingLocation?.location === location) pendingLocation = null;
    renderConnectivity();
  } catch (error) {
    if (!navigator.onLine) {
      pendingLocation = { location };
      renderConnectivity();
      return;
    }
    gpsManuallyPaused = true;
    await stopOperationalGps(true);
    toast(error.message || 'No se pudo actualizar la ubicación. El GPS quedó pausado.');
  }
}
function startOperationalGps() {
  if (gpsManuallyPaused || !courierProfile || courierProfile.availabilityStatus === 'no_disponible') {
    setGpsStatus('paused');
    return;
  }
  if (!navigator.geolocation) {
    gpsManuallyPaused = true;
    setGpsStatus('denied');
    setMapNote('Este dispositivo o navegador no ofrece geolocalización.');
    return;
  }
  if (watchId !== null) return;
  const generation = ++locationShareGeneration;
  lastLocationSentAt = 0;
  setGpsStatus('searching');
  setMapNote('Buscando señal GPS. Mantén esta pantalla abierta durante el turno.');
  watchId = navigator.geolocation.watchPosition(position => {
    if (generation !== locationShareGeneration || gpsManuallyPaused) return;
    const location = {
      lat: position.coords.latitude,
      lng: position.coords.longitude
    };
    devicePosition = location;
    setGpsStatus('active');
    setMapNote('GPS activo. La ubicación se actualiza durante tu turno; el cliente solo la ve si su pedido está En camino.');
    renderOperationalMap();
    if (Date.now() - lastLocationSentAt >= 20000) {
      lastLocationSentAt = Date.now();
      publishLocation(location, generation);
    }
  }, error => {
    if (generation !== locationShareGeneration) return;
    const permissionDenied = error.code === 1;
    gpsManuallyPaused = permissionDenied;
    if (permissionDenied) {
      locationShareGeneration += 1;
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    devicePosition = null;
    setGpsStatus(permissionDenied ? 'denied' : 'searching');
    renderOperationalMap();
    setMapNote(permissionDenied
      ? 'Permiso denegado. Habilita la ubicación para este sitio en los ajustes del navegador y pulsa Reintentar GPS.'
      : 'Buscando señal GPS. Comprueba que la ubicación del dispositivo esté activada.');
    clearRemoteLocation(activeDelivery()?.id || '').catch(clearError => toast(clearError.message));
    if (permissionDenied) toast('Permiso de ubicación denegado.');
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
  renderOperationalMap();
}
async function flushPendingLocation() {
  if (!pendingLocation || !navigator.onLine || gpsManuallyPaused || watchId === null) return;
  if (locationUpdatePending) return;
  const pending = pendingLocation;
  await publishLocation(pending.location, locationShareGeneration);
}
async function showApp(assignedDeliveries = null) {
  await refreshDeliveries(assignedDeliveries);
  $('#courier-login-panel').classList.add('hidden');
  $('#courier-app').classList.remove('hidden');
  $('#courier-logout').classList.remove('hidden');
  await setupOperationalMap();
  if (courierProfile.availabilityStatus === 'no_disponible') {
    await clearRemoteLocation(activeDelivery()?.id || '').catch(error => toast(error.message));
  } else if (navigator.permissions?.query) {
    try {
      const permission = await navigator.permissions.query({ name: 'geolocation' });
      if (permission.state === 'granted') {
        gpsManuallyPaused = false;
        startOperationalGps();
      } else if (permission.state === 'denied') {
        setGpsStatus('denied');
        setMapNote('Permiso denegado. Habilita la ubicación para este sitio en los ajustes del navegador y pulsa Reintentar GPS.');
      } else {
        setMapNote('Pulsa Activar GPS para autorizar el acceso a tu ubicación durante el turno.');
      }
    } catch {
      setMapNote('Pulsa Activar GPS para autorizar el acceso a tu ubicación durante el turno.');
    }
  } else {
    setMapNote('Pulsa Activar GPS para autorizar el acceso a tu ubicación durante el turno.');
  }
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
  $('#courier-profile-form').addEventListener('change', event => {
    profileFormDirty = true;
    if (event.target.name === 'availabilityStatus') event.currentTarget.requestSubmit();
  });
  $('#courier-profile-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const note = $('#courier-profile-note');
    button.disabled = true;
    note.textContent = 'Guardando perfil…';
    const previousAvailabilityStatus = courierProfile.availabilityStatus;
    try {
      const profile = {
        contactPhone: form.elements.contactPhone.value.trim(),
        vehicle: form.elements.vehicle.value.trim(),
        availabilityStatus: form.elements.availabilityStatus.value
      };
      if (profile.availabilityStatus === 'no_disponible') {
        gpsManuallyPaused = true;
        await stopOperationalGps(true);
      }
      await updateCourierProfile(token, storeSlug, profile);
      courierProfile = { ...courierProfile, ...profile };
      profileFormDirty = false;
      renderProfile();
      if (profile.availabilityStatus !== 'no_disponible') {
        gpsManuallyPaused = false;
        startOperationalGps();
      }
      note.textContent = 'Perfil actualizado.';
    } catch (error) {
      courierProfile.availabilityStatus = previousAvailabilityStatus;
      form.elements.availabilityStatus.value = previousAvailabilityStatus;
      renderProfile();
      gpsManuallyPaused = previousAvailabilityStatus === 'no_disponible';
      if (!gpsManuallyPaused) startOperationalGps();
      note.textContent = error.message || 'No se pudo guardar el perfil.';
    } finally {
      button.disabled = false;
    }
  });
  window.addEventListener('online', () => {
    renderConnectivity();
    if (token && courierProfile?.availabilityStatus === 'no_disponible') {
      clearRemoteLocation(activeDelivery()?.id || '').catch(error => toast(error.message));
    } else if (token) {
      refreshDeliveries().then(flushPendingLocation).catch(error => toast(error.message));
    }
  });
  window.addEventListener('offline', renderConnectivity);
  window.addEventListener('resize', () => {
    window.requestAnimationFrame(() => mapInstance?.invalidateSize());
  });
  $('#courier-gps-toggle').addEventListener('click', async () => {
    if (watchId !== null) {
      const form = $('#courier-profile-form');
      form.elements.availabilityStatus.value = 'no_disponible';
      profileFormDirty = true;
      form.requestSubmit();
      toast('Cerrando turno y pausando GPS.');
      return;
    }
    if (!courierProfile || courierProfile.availabilityStatus === 'no_disponible') {
      toast('Cambia tu estado a Disponible o En ruta para activar el GPS.');
      return;
    }
    gpsManuallyPaused = false;
    startOperationalGps();
    toast('Permite la ubicación del dispositivo para iniciar el GPS.');
  });
  $('#courier-logout').addEventListener('click', async event => {
    const logoutButton = event.currentTarget;
    logoutButton.disabled = true;
    gpsManuallyPaused = true;
    if (courierProfile) {
      try {
        await updateCourierProfile(token, storeSlug, {
          contactPhone: courierProfile.contactPhone || '',
          vehicle: courierProfile.vehicle || '',
          availabilityStatus: 'no_disponible'
        });
      } catch (error) {
        toast(`No se pudo cerrar el turno en servidor: ${error.message}`);
      }
    }
    await stopOperationalGps(true);
    token = '';
    profileFormDirty = false;
    courierProfile = null;
    deliveries = [];
    earnings = { today: 0, month: 0, pending: 0, paid: 0 };
    devicePosition = null;
    hasLoadedAssignedDeliveries = false;
    sessionStorage.removeItem(tokenKey);
    $('#courier-app').classList.add('hidden');
    $('#courier-login-panel').classList.remove('hidden');
    $('#courier-logout').classList.add('hidden');
    $('#courier-login-form').reset();
    $('#courier-profile-form').reset();
    $('#courier-profile-note').textContent = '';
    logoutButton.disabled = false;
  });
  $('#courier-deliveries').addEventListener('click', async event => {
    const routeModeButton = event.target.closest('[data-set-route-mode]');
    const statusButton = event.target.closest('[data-status-delivery]');
    if (routeModeButton) {
      const form = $('#courier-profile-form');
      form.elements.availabilityStatus.value = 'en_ruta';
      profileFormDirty = true;
      form.requestSubmit();
      return;
    }
    if (!statusButton) return;
    if (statusButton.dataset.nextStatus === 'entregado'
      && !confirm('¿Confirmas que completaste esta entrega?')) return;
    if (statusButton.dataset.nextStatus === 'producto_recogido'
      && !confirm('¿Confirmas que recibiste el producto en el punto de recogida?')) return;
    statusButton.disabled = true;
    try {
      const nextStatus = statusButton.dataset.nextStatus;
      await updateCourierDelivery(
        token,
        storeSlug,
        statusButton.dataset.statusDelivery,
        nextStatus,
        nextStatus === 'en_camino' ? devicePosition : null
      );
      await refreshDeliveries();
      const messages = {
        aceptado: 'Pedido aceptado. Inicia ruta hacia el punto de recogida.',
        recogida: 'Llegada a recogida confirmada.',
        producto_recogido: 'Producto recogido. Ya puedes iniciar la ruta al cliente y avisarle por WhatsApp.',
        en_camino: 'Pedido marcado En camino; se compartirá tu ubicación en el seguimiento.',
        entregado: 'Entrega marcada como realizada.'
      };
      toast(messages[nextStatus]);
    } catch (error) {
      toast(error.message || 'No se pudo actualizar el estado.');
    } finally {
      statusButton.disabled = false;
    }
  });
  window.addEventListener('beforeunload', () => {
    gpsManuallyPaused = true;
    stopOperationalGps(false);
  });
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
