import { initAudienceUI } from './audience.js?v=20261228r1';
import { loadStoreTheme } from './store-theme.js?v=20261228r1';

const params = new URLSearchParams(location.search);
const storeSlug = params.get('tienda') || params.get('store') || 'nico-the-world';
loadStoreTheme(storeSlug).catch(() => {});
initAudienceUI({
  storeSlug,
  adminHref: new URL('../admin/', location.href).href,
  homeHref: new URL('../', location.href).href,
  defaultAudience: 'personas'
});
