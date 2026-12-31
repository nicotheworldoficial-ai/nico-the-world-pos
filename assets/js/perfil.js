import { getCustomerDeliveryOrders, postAction } from './api.js?v=20261231r51';
import { loadStoreTheme } from './store-theme.js?v=20261231r51';

const params = new URLSearchParams(location.search);
const storeSlug = params.get('tienda') || 'nico-the-world';
const tokenKey = `ntw-person-session-v1:${storeSlug}`;
const token = sessionStorage.getItem(tokenKey) || '';
const status = document.querySelector('#profile-status');

loadStoreTheme(storeSlug).catch(() => {});

function esc(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

async function loadProfile() {
  if (!token) {
    status.textContent = 'Inicia sesión para ver tus pedidos y datos.';
    document.querySelector('.profile-orders').classList.add('hidden');
    return;
  }
  try {
    const session = await postAction({ action: 'customerSession', token, storeSlug });
    const profile = session.profile || {};
    document.querySelector('#profile-name').textContent = profile.name || 'Cliente';
    document.querySelector('#profile-email').textContent = profile.email || '—';
    document.querySelector('#profile-phone').textContent = profile.phone || '—';
    status.textContent = 'Sesión verificada.';
    const orders = await getCustomerDeliveryOrders(token, storeSlug);
    document.querySelector('#profile-orders').innerHTML = orders.length
      ? orders.map(order => `<article class="customer-order-card"><h3>${esc(order.trackingCode)}</h3><p>${esc(order.status)} · ${esc(order.paymentStatus || '')}</p></article>`).join('')
      : '<p class="form-note">Aún no tienes pedidos asociados a esta cuenta.</p>';
  } catch (error) {
    status.textContent = error.message;
  }
}

document.querySelector('#profile-refresh').addEventListener('click', loadProfile);
document.querySelector('#profile-password-reset').addEventListener('click', async () => {
  const email = document.querySelector('#profile-email').textContent;
  if (!email || email === '—') return;
  try {
    await postAction({
      action: 'requestPasswordReset',
      email,
      redirectTo: new URL('../ingreso/', location.href).href
    });
    status.textContent = 'Revisa tu correo para cambiar la contraseña.';
  } catch (error) {
    status.textContent = error.message;
  }
});
document.querySelector('#profile-logout').addEventListener('click', async () => {
  try { await postAction({ action: 'logout', token }); } catch {}
  sessionStorage.removeItem(tokenKey);
  location.assign(new URL('../', location.href).href);
});

loadProfile();
