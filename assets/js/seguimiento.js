import { getDeliveryTracking, getPublicData, getPublicPromotions } from './api.js?v=20270105r4';
import { applySeasonalPresentation as applySeasonalPresentationLayer, getSeasonalExperience } from './seasonal.js?v=20270105r4';

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const trackingCode = String(params.get('codigo') || '').trim().toUpperCase();
const storeSlug = String(params.get('tienda') || params.get('store') || 'nico-the-world').trim().toLowerCase();
const progress = ['pendiente', 'asignado', 'en_camino', 'entregado'];
const labels = {
  pendiente: 'Pendiente',
  asignado: 'Asignado',
  en_camino: 'En camino',
  entregado: 'Entregado',
  cancelado: 'Cancelado'
};
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
function applySeasonalPresentation(config = {}, promotions = []) {
  const seasonal = getSeasonalExperience(config.seasonalMode, promotions);
  const root = document.documentElement;
  if (seasonal.id) root.dataset.season = seasonal.id;
  else delete root.dataset.season;
  if (seasonal.motif) document.body.dataset.motif = seasonal.motif;
  else delete document.body.dataset.motif;
  const ribbon = $('#seasonal-ribbon');
  const ribbonText = $('#seasonal-ribbon-text');
  ribbonText.textContent = seasonal.title || ribbonText.dataset.defaultText;
  if (seasonal.id) ribbon.dataset.season = seasonal.id;
  else delete ribbon.dataset.season;
  applySeasonalPresentationLayer(config.seasonalPresentation);
}
function toast(message) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('show'), 2500);
}
function render(delivery) {
  $('#tracking-message').textContent = delivery.status === 'cancelado'
    ? 'Este pedido fue cancelado. Comunícate con la tienda para más información.'
    : `Estado actual: ${labels[delivery.status] || delivery.status}.`;
  document.querySelectorAll('[data-status-step]').forEach(step => {
    const index = progress.indexOf(step.dataset.statusStep);
    const current = progress.indexOf(delivery.status);
    step.classList.toggle('complete', current >= 0 && index < current);
    step.classList.toggle('current', index === current);
    step.classList.toggle('cancelled', delivery.status === 'cancelado');
    step.setAttribute('aria-current', index === current ? 'step' : 'false');
  });
  const fulfillment = delivery.fulfillmentType === 'pickup'
    ? 'Recoger en tienda'
    : `Domicilio${delivery.zoneName ? ` · ${delivery.zoneName}` : ''}`;
  const paymentStatus = ['paid', 'confirmed'].includes(delivery.paymentStatus) ? 'Pagado'
    : delivery.paymentStatus === 'cash_on_delivery' ? 'Contraentrega'
      : delivery.paymentStatus === 'not_required' ? 'Pago al recibir'
        : 'En espera de pago';
  const paymentMethod = delivery.paymentMethod === 'wompi' ? 'Wompi'
    : delivery.paymentMethod === 'transferencia' ? 'Transferencia / QR'
      : delivery.paymentMethod === 'contra_entrega' ? 'Contra entrega'
        : '';
  $('#tracking-payment-status').textContent = `Pago: ${paymentStatus}${paymentMethod ? ` · ${paymentMethod}` : ''}`;
  $('#tracking-details').innerHTML = `<p><span>Modalidad</span><b>${esc(fulfillment)}</b></p><p><span>Recogida</span><b>${esc(delivery.pickupLabel || 'Punto de recogida de la tienda')}</b></p><p><span>Domiciliario asignado</span><b>${esc(delivery.courierName || 'Aún sin asignar')}</b></p>${delivery.orderTotal ? `<p><span>Total de productos</span><b>${new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(delivery.orderTotal)}</b></p>` : ''}`;
  const eventLabels = {
    pendiente: 'Pedido recibido', asignado: 'Domiciliario asignado', aceptado: 'Pedido aceptado',
    recogida: 'Llegó al punto de recogida', producto_recogido: 'Producto recogido',
    en_camino: 'En camino', entregado: 'Entregado', cancelado: 'Cancelado'
  };
  $('#tracking-timeline').innerHTML = (delivery.timeline || []).map(event => {
    const when = event.created_at
      ? new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(event.created_at))
      : '';
    return `<li><b>${esc(eventLabels[event.event] || event.event)}</b><small>${esc(when)}</small></li>`;
  }).join('') || '<li>Sin eventos registrados todavía.</li>';
  const locationLink = $('#courier-location-link');
  const isActive = !['entregado', 'cancelado', 'rechazado'].includes(delivery.status);
  const hasLocation = isActive && delivery.courierLat != null && delivery.courierLng != null;
  locationLink.href = hasLocation ? `https://maps.google.com/?q=${delivery.courierLat},${delivery.courierLng}` : '#';
  locationLink.classList.toggle('hidden', !hasLocation);
  const wazeLink = $('#courier-location-waze-link');
  wazeLink.href = hasLocation
    ? `https://waze.com/ul?ll=${encodeURIComponent(`${delivery.courierLat},${delivery.courierLng}`)}&navigate=yes`
    : '#';
  wazeLink.classList.toggle('hidden', !hasLocation);
  $('#tracking-updated').textContent = delivery.courierUpdatedAt
    ? `Última ubicación compartida: ${new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(delivery.courierUpdatedAt))}.`
    : isActive ? 'La ubicación solo se muestra mientras el domiciliario la comparte durante una entrega activa.' : 'La ubicación deja de mostrarse cuando el pedido termina.';
}
async function load() {
  if (!trackingCode) {
    $('#tracking-message').textContent = 'Falta el código de seguimiento en el enlace.';
    return;
  }
  try {
    const delivery = await getDeliveryTracking(trackingCode);
    if (!delivery) {
      $('#tracking-message').textContent = 'No se encontró un pedido con ese código.';
      return;
    }
    render(delivery);
  } catch (error) {
    console.error('No se pudo consultar el seguimiento.', error);
    $('#tracking-message').textContent = error.message || 'No se pudo consultar el pedido. Intenta de nuevo más tarde.';
  }
}
function init() {
  $('#tracking-code').textContent = trackingCode || '—';
  const storeUrl = new URL('../', location.href);
  storeUrl.searchParams.set('tienda', storeSlug);
  $('#tracking-store-link').href = storeUrl.href;
  $('#tracking-back-link').href = storeUrl.href;
  applySeasonalPresentation();
  Promise.all([getPublicData(storeSlug), getPublicPromotions(storeSlug)])
    .then(([data, promotions]) => {
      applySeasonalPresentation(data.config, promotions);
      const phone = String(data.config.whatsapp || '').replace(/\D/g, '');
      const storeWhatsapp = $('#tracking-store-whatsapp');
      storeWhatsapp.classList.toggle('hidden', !phone);
      storeWhatsapp.href = phone
        ? `https://wa.me/${phone}?text=${encodeURIComponent(`Hola, consulto por el pedido ${trackingCode}.`)}`
        : '#';
    })
    .catch(error => console.warn('No se pudo cargar la temporada pública.', error));
  load();
  window.setInterval(() => {
    if (!document.hidden) load();
  }, 30000);
}
document.addEventListener('DOMContentLoaded', init);
