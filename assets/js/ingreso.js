import { initAudienceUI } from './audience.js?v=20261229r12';
import { loadStoreTheme } from './store-theme.js?v=20261229r12';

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
  document.body.classList.toggle('entry-register-active', requestedAccess === 'registro');
}

document.querySelectorAll('[data-auth-mode]').forEach(button => {
  button.addEventListener('click', () => {
    const mode = button.dataset.authMode === 'register' ? 'registro' : 'login';
    const next = new URL(location.href);
    next.searchParams.set('acceso', mode);
    history.replaceState({}, '', next);
    document.body.classList.toggle('entry-auth-active', true);
    document.body.classList.toggle('entry-register-active', mode === 'registro');
    document.querySelector('.entry-access')?.scrollIntoView({ behavior:'smooth', block:'start' });
  });
});

const cancel = document.querySelector('#account-cancel');
cancel?.addEventListener('click', () => {
  document.body.classList.remove('entry-auth-active');
  document.body.style.overflow = '';
  document.querySelector('.entry-intro')?.classList.remove('hidden');
  document.querySelector('.entry-about')?.classList.remove('hidden');
  document.body.classList.remove('entry-auth-active', 'entry-register-active', 'entry-business-register-active');
  const next = new URL(location.href);
  next.searchParams.delete('acceso');
  history.replaceState({}, '', next);
});

const carousel = document.querySelector('#entry-carousel-track');
const carouselCards = [...document.querySelectorAll('.entry-carousel-card')];
let carouselIndex = 0;
let carouselTimer = 0;
function showCarouselCard(index) {
  if (!carouselCards.length) return;
  carouselIndex = (index + carouselCards.length) % carouselCards.length;
  carouselCards.forEach((card, i) => card.classList.toggle('active', i === carouselIndex));
  carouselCards[carouselIndex]?.scrollIntoView({ behavior:'smooth', block:'nearest', inline:'start' });
}
function restartCarousel() {
  clearInterval(carouselTimer);
  carouselTimer = setInterval(() => showCarouselCard(carouselIndex + 1), 5000);
}
document.querySelector('#entry-carousel-prev')?.addEventListener('click', () => {
  showCarouselCard(carouselIndex - 1);
  restartCarousel();
});
document.querySelector('#entry-carousel-next')?.addEventListener('click', () => {
  showCarouselCard(carouselIndex + 1);
  restartCarousel();
});
carousel?.addEventListener('mouseenter', () => clearInterval(carouselTimer));
carousel?.addEventListener('mouseleave', restartCarousel);
carousel?.addEventListener('focusin', () => clearInterval(carouselTimer));
restartCarousel();
