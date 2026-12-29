import { initAudienceUI } from './audience.js';

const params = new URLSearchParams(location.search);
const storeSlug = params.get('tienda') || params.get('store') || 'nico-the-world';
initAudienceUI({
  storeSlug,
  adminHref: new URL('../admin/', location.href).href,
  homeHref: new URL('../', location.href).href,
  defaultAudience: 'personas'
});
