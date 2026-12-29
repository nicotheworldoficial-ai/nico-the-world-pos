import { applyBrandContrast, getPublicData } from './api.js?v=20261228r1';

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
  return config;
}
