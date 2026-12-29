import { initAudienceUI } from './audience.js?v=20261228r6';
import { loadStoreTheme } from './store-theme.js?v=20261228r6';

const params = new URLSearchParams(location.search);
const storeSlug = params.get('tienda') || params.get('store') || 'nico-the-world';
loadStoreTheme(storeSlug).catch(() => {});
initAudienceUI({
  storeSlug,
  adminHref: new URL('../admin/', location.href).href,
  homeHref: new URL('../', location.href).href,
  defaultAudience: 'personas'
});

const requestedAccess = params.get('acceso');
if (requestedAccess === 'login' || requestedAccess === 'registro') {
  document.body.classList.add('entry-auth-active');
  document.body.style.overflow = 'hidden';
}

document.querySelectorAll('[data-auth-mode]').forEach(button => {
  button.addEventListener('click', () => {
    const mode = button.dataset.authMode === 'register' ? 'registro' : 'login';
    const next = new URL(location.href);
    next.searchParams.set('acceso', mode);
    history.replaceState({}, '', next);
  });
});
