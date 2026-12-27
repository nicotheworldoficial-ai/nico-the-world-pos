import { getDeliveryTracking } from './api.js';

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
  $('#tracking-details').innerHTML = `<p><span>Modalidad</span><b>${esc(fulfillment)}</b></p><p><span>Domiciliario</span><b>${esc(delivery.courierName || 'Aún sin asignar')}</b></p>`;
  const locationLink = $('#courier-location-link');
  const hasLocation = delivery.courierLat != null && delivery.courierLng != null;
  locationLink.href = hasLocation ? `https://maps.google.com/?q=${delivery.courierLat},${delivery.courierLng}` : '#';
  locationLink.classList.toggle('hidden', !hasLocation);
  $('#tracking-updated').textContent = delivery.courierUpdatedAt
    ? `Última ubicación compartida: ${new Intl.DateTimeFormat('es-CO', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(delivery.courierUpdatedAt))}.`
    : 'La ubicación solo se muestra mientras el domiciliario la comparte.';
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
  load();
  window.setInterval(() => {
    if (!document.hidden) load();
  }, 30000);
}
document.addEventListener('DOMContentLoaded', init);
