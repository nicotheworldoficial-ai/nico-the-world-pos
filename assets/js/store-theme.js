import { applyBrandContrast, getPublicData } from './api.js?v=20270103r54';

export async function loadStoreTheme(storeSlug = 'nico-the-world') {
  const slug = String(storeSlug || 'nico-the-world').trim().toLowerCase();
  const data = await getPublicData(slug);
  const config = data?.config || {};
  const theme = config.theme === 'claro' || config.theme === 'minimal' ? config.theme : 'oscuro';
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.storeSlug = slug;
  document.documentElement.style.setProperty('--brand-primary', config.primaryColor || '#334155');
  document.documentElement.style.setProperty('--brand-accent', config.accentColor || '#C8F169');
  applyBrandContrast(config.primaryColor || '#334155', config.accentColor || '#C8F169', theme);
  document.querySelectorAll('[data-store-name]').forEach(node => {
    node.textContent = config.storeName || 'Nico the World';
  });
  const mark = document.querySelector('[data-entry-store-mark]');
  const logo = document.querySelector('[data-entry-store-logo]');
  if (mark) mark.textContent = config.initials || 'NTW';
  if (logo) {
    if (config.logo) {
      logo.src = config.logo;
      logo.classList.remove('hidden');
      mark?.classList.add('hidden');
    } else {
      logo.removeAttribute('src');
      logo.classList.add('hidden');
      mark?.classList.remove('hidden');
    }
  }
  document.querySelectorAll('[data-store-link]').forEach(node => {
    const link = new URL('../', location.href);
    link.searchParams.set('tienda', slug);
    node.href = link.href;
  });
  const category = document.querySelector('[data-store-category]');
  if (category) category.textContent = slug === 'nico-the-world'
    ? 'TIENDA · POS · MAYORISTAS'
    : 'TIENDA · POS · NEGOCIO';
  const description = document.querySelector('[data-entry-about-description]');
  if (description) {
    description.textContent = config.businessDescription
      || 'Distribuidores de vapers y tecnología al por mayor y al detal. Operamos con catálogo actualizado, ventas, inventario, domicilios y seguimiento en un solo ecosistema.';
  }
  const locationText = document.querySelector('[data-entry-about-location]');
  if (locationText) {
    locationText.textContent = config.businessAddress
      || 'Cali, Valle del Cauca · Colombia';
  }
  const socialEntries = {
    instagram: config.instagramUrl,
    facebook: config.facebookUrl,
    tiktok: config.tiktokUrl,
    youtube: config.youtubeUrl
  };
  Object.entries(socialEntries).forEach(([key, url]) => {
    document.querySelectorAll(`[data-entry-social="${key}"]`).forEach(node => {
      node.classList.toggle('hidden', !url);
      if (url) node.href = url;
    });
  });
  return config;
}
