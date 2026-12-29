import { initAudienceUI } from './audience.js';
import { loadStoreTheme } from './store-theme.js';

const params = new URLSearchParams(location.search);
const storeSlug = params.get('tienda') || params.get('store') || 'nico-the-world';
loadStoreTheme(storeSlug).catch(() => {});
initAudienceUI({
  storeSlug,
  adminHref: new URL('../admin/', location.href).href,
  homeHref: new URL('../', location.href).href,
  defaultAudience: 'personas'
});
