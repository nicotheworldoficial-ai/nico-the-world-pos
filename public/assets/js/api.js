import { SUPABASE_CONFIG } from './supabase-config.js';
import { parseStoreTheme, serializeStoreTheme } from './seasonal.js';

const ADMIN_TOKEN_KEY = 'ntw-admin-session-v3';
const ADMIN_REFRESH_TOKEN_KEY = 'ntw-admin-refresh-v1';
const refreshedAdminTokens = new Map();
let adminRefreshPromise = null;
let adminRefreshSourceToken = '';

function clearExpiredAdminSession(token, message) {
  if (typeof sessionStorage === 'undefined' || sessionStorage.getItem(ADMIN_TOKEN_KEY) !== token) return;
  sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  sessionStorage.removeItem(ADMIN_REFRESH_TOKEN_KEY);
  window.dispatchEvent(new CustomEvent('ntw-admin-session-expired', { detail: { message } }));
}

function ensureSupabase() {
  if (!SUPABASE_CONFIG.enabled || !SUPABASE_CONFIG.url || !SUPABASE_CONFIG.anonKey) {
    throw new Error('Supabase no está configurado.');
  }
}

function supabaseHeaders(token) {
  return {
    apikey: SUPABASE_CONFIG.anonKey,
    Authorization: `Bearer ${token || SUPABASE_CONFIG.anonKey}`,
    'Content-Type': 'application/json'
  };
}

async function refreshAdminSession(token) {
  if (refreshedAdminTokens.has(token)) return refreshedAdminTokens.get(token);
  if (adminRefreshPromise && adminRefreshSourceToken === token) return adminRefreshPromise;
  if (typeof sessionStorage === 'undefined'
    || sessionStorage.getItem(ADMIN_TOKEN_KEY) !== token) return '';
  const refreshToken = sessionStorage.getItem(ADMIN_REFRESH_TOKEN_KEY) || '';
  if (!refreshToken) return '';
  adminRefreshSourceToken = token;
  adminRefreshPromise = (async () => {
    try {
      const session = await supabaseAuth('token?grant_type=refresh_token', { refresh_token: refreshToken });
      if (!session.access_token || !session.refresh_token) return '';
      sessionStorage.setItem(ADMIN_TOKEN_KEY, session.access_token);
      sessionStorage.setItem(ADMIN_REFRESH_TOKEN_KEY, session.refresh_token);
      refreshedAdminTokens.set(token, session.access_token);
      window.dispatchEvent(new CustomEvent('ntw-admin-session-refreshed', { detail: { token: session.access_token } }));
      return session.access_token;
    } catch (error) {
      if (error?.status === 400 || error?.status === 401) {
        const message = 'Tu sesión venció o el refresh token ya no es válido. Vuelve a ingresar.';
        clearExpiredAdminSession(token, message);
        const expired = new Error(message);
        expired.category = 'authentication';
        expired.status = 401;
        throw expired;
      }
      if (error?.status === 403) {
        const denied = new Error('Supabase Auth rechazó la renovación de esta cuenta (HTTP 403). Vuelve a ingresar o revisa el estado de la cuenta.');
        denied.category = 'auth_access_denied';
        denied.status = 403;
        throw denied;
      }
      const unavailable = new Error('No se pudo renovar la sesión por un problema de conexión. Intenta de nuevo.');
      unavailable.category = 'session_refresh';
      throw unavailable;
    }
  })();
  try {
    return await adminRefreshPromise;
  } finally {
    adminRefreshPromise = null;
    adminRefreshSourceToken = '';
  }
}

async function supabaseRequest(path, options = {}) {
  ensureSupabase();
  const request = token => fetch(`${SUPABASE_CONFIG.url}/rest/v1/${path}`, {
    method: options.method || 'GET',
    headers: { ...supabaseHeaders(token), ...(options.headersExtra || {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  let token = refreshedAdminTokens.get(options.token || '') || options.token || '';
  let response = await request(token);
  if (response.status === 401 && token && typeof sessionStorage !== 'undefined'
    && sessionStorage.getItem(ADMIN_TOKEN_KEY) === token) {
    const expiredToken = token;
    token = await refreshAdminSession(token);
    if (token) response = await request(token);
    else {
      const message = 'Tu sesión venció. Vuelve a ingresar para guardar la configuración.';
      clearExpiredAdminSession(expiredToken, message);
      const error = new Error(message);
      error.category = 'authentication';
      error.status = 401;
      throw error;
    }
  }
  if (!response.ok) {
    const detail = await response.text();
    if (response.status === 401) {
      const message = 'Tu sesión venció. Vuelve a ingresar para continuar.';
      clearExpiredAdminSession(token, message);
      const error = new Error(message);
      error.status = 401;
      error.category = 'authentication';
      throw error;
    }
    const error = new Error(response.status === 403
      ? 'No tienes permisos para modificar esta tienda o este ajuste (RLS).'
      : detail || `Error Supabase (${response.status}).`);
    error.status = response.status;
    error.category = response.status === 403 ? 'authorization' : 'request';
    throw error;
  }
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function isMissingColumnError(error, column) {
  const message = String(error?.message || error).toLowerCase();
  return message.includes(column.toLowerCase())
    && (/pgrst204|42703|does not exist|schema cache|could not find/.test(message));
}

function isMissingFunctionError(error, functionName) {
  const message = String(error?.message || error).toLowerCase();
  return message.includes(functionName.toLowerCase())
    && (/pgrst202|could not find the function|schema cache/.test(message));
}

function isPublicHomeContentConstraintError(error) {
  const message = String(error?.message || error).toLowerCase();
  return message.includes('stores_public_home_content_check')
    && (/23514|check constraint|violates/.test(message));
}

const registrationShowcaseSlots = {
  standard: ['dashboard', 'pos', 'inventory', 'suppliers', 'crm', 'promotions', 'storefront', 'catalog'],
  pro: ['cash', 'finances', 'team', 'deliveries', 'profile', 'settings', 'tracking']
};

async function supabaseAuth(path, body) {
  ensureSupabase();
  const response = await fetch(`${SUPABASE_CONFIG.url}/auth/v1/${path}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${SUPABASE_CONFIG.anonKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const error = new Error(detail.error_description || detail.msg || detail.error || `Error de autenticación (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function supabaseUser(token) {
  ensureSupabase();
  const request = accessToken => fetch(`${SUPABASE_CONFIG.url}/auth/v1/user`, {
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${accessToken}`
    }
  });
  let response = await request(token);
  if (response.status === 401) {
    const refreshedToken = await refreshAdminSession(token);
    if (refreshedToken) {
      refreshedAdminTokens.set(token, refreshedToken);
      response = await request(refreshedToken);
    }
  }
  if (!response.ok) {
    const message = response.status === 401
      ? 'Tu sesión venció. Vuelve a ingresar para continuar.'
      : response.status === 403
        ? 'Supabase Auth rechazó el token de esta cuenta (HTTP 403). La validación falló antes de consultar RLS o la membresía de la tienda.'
        : `No se pudo validar la sesión (HTTP ${response.status}).`;
    if (response.status === 401) clearExpiredAdminSession(refreshedAdminTokens.get(token) || token, message);
    const error = new Error(message);
    error.status = response.status;
    error.category = response.status === 401 ? 'authentication' : response.status === 403 ? 'auth_access_denied' : 'request';
    throw error;
  }
  return response.json();
}

async function supabaseUpdatePassword(token, password) {
  const response = await fetch(`${SUPABASE_CONFIG.url}/auth/v1/user`, {
    method: 'PUT',
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ password })
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.msg || detail.message || detail.error_description || `No se pudo actualizar la contraseña (${response.status}).`);
  }
  return response.json();
}

async function supabaseStoreContext(token) {
  const user = await supabaseUser(token);
  const contexts = await supabaseRequest('rpc/resolve_user_context', {
    method: 'POST',
    token,
    body: {}
  });
  const activeContext = Array.isArray(contexts) ? contexts[0] : contexts;
  if (!activeContext?.active_store_id) {
    const error = new Error('La sesión es válida, pero esta cuenta no tiene una tienda/membresía activa disponible.');
    error.category = 'membership';
    error.status = 403;
    throw error;
  }
  const isRoot = activeContext.is_root === true;
  const membership = {
    store_id: activeContext.active_store_id,
    role: isRoot ? activeContext.membership_role || 'owner' : activeContext.membership_role
  };
  const storeFields = 'id,slug,name,brand_initials,whatsapp,currency,logo_url,theme,primary_color,accent_color,footer,catalog_layout,store_layout,banner_title,banner_subtitle,require_customer_details,brand_heading_font,brand_texture_url,instagram_url,tiktok_url,facebook_url,youtube_url,onboarding_complete,plan,plan_expires_at,active_until,payment_provider,payment_config,public_payment_link';
  const optionalStoreFields = ['public_home_content', 'hero_image_url', 'pickup_address', 'pickup_lat', 'pickup_lng', 'business_description', 'business_address', 'catalog_public_published', 'receipt_settings', 'allow_retail_sales', 'allow_wholesale_boxes', 'show_wholesale_in_storefront', 'plan_status', 'requested_plan', 'billing_cycle', 'trial_ends_at', 'current_period_end', 'grace_until', 'subscription_payment_provider', 'ecosystem_status', 'active', 'payment_provider_ref', 'subscription_updated_at', 'was_pro', 'tax_id_type', 'tax_id', 'main_address'];
  const missingStoreFields = new Set();
  let stores;
  while (true) {
    const selectedOptionalFields = optionalStoreFields.filter(field => !missingStoreFields.has(field));
    const selectedFields = [storeFields, ...selectedOptionalFields].join(',');
    try {
      stores = await supabaseRequest(`stores?select=${selectedFields}&id=eq.${membership.store_id}`, { token });
      break;
    } catch (error) {
      const missingField = selectedOptionalFields.find(field => isMissingColumnError(error, field));
      if (!missingField) throw error;
      missingStoreFields.add(missingField);
    }
  }
  if (!stores?.length) {
    const error = new Error('La cuenta está autenticada, pero RLS no permitió leer su tienda activa. Verifica la membresía de la tienda y la policy stores_select_member.');
    error.category = 'membership';
    error.status = 403;
    throw error;
  }
  return {
    user,
    membership,
    store: stores[0],
    isRoot,
    publicHomeContentAvailable: !missingStoreFields.has('public_home_content'),
    heroImageAvailable: !missingStoreFields.has('hero_image_url'),
    pickupLocationAvailable: ['pickup_address', 'pickup_lat', 'pickup_lng'].every(field => !missingStoreFields.has(field)),
    businessProfileAvailable: !missingStoreFields.has('business_description') && !missingStoreFields.has('business_address')
  };
}

async function supabaseResolvedAccount(token) {
  const user = await supabaseUser(token);
  const rows = await supabaseRequest('rpc/resolve_user_context', {
    method: 'POST',
    token,
    body: {}
  });
  const context = Array.isArray(rows) ? rows[0] : rows;
  if (!context?.account_type) throw new Error('No se pudo resolver el tipo de cuenta.');
  return { user, context };
}

async function supabaseAccountSubscriptionState(token, context) {
  if (context.account_type !== 'business' || !context.active_store_id) return {};
  const rows = await supabaseRequest(
    `stores?id=eq.${encodeURIComponent(context.active_store_id)}&select=plan_status,requested_plan,billing_cycle,ecosystem_status,active`,
    { token }
  );
  const store = rows?.[0];
  if (!store) throw new Error('No se pudo validar el estado de registro del negocio.');
  return {
    planStatus: store.plan_status || '',
    requestedPlan: store.requested_plan || '',
    billingCycle: store.billing_cycle || '',
    ecosystemStatus: store.ecosystem_status || '',
    storeActive: store.active === true
  };
}

function publicTenantSlug() {
  const params = new URLSearchParams(location.search);
  const requested = params.get('tienda') || params.get('store');
  return String(requested || SUPABASE_CONFIG.tenantSlug || 'nico-the-world').trim().toLowerCase();
}

async function signupConsent(accountType) {
  const termsPath = location.pathname.includes('/admin/') ? '../terminos.html' : 'terminos.html';
  const privacyPath = location.pathname.includes('/admin/') ? '../privacidad.html' : 'privacidad.html';
  let terms = '';
  let privacy = '';
  try {
    const [termsResponse, privacyResponse] = await Promise.all([
      fetch(new URL(termsPath, location.href), { cache: 'no-cache' }),
      fetch(new URL(privacyPath, location.href), { cache: 'no-cache' })
    ]);
    if (termsResponse.ok) terms = await termsResponse.text();
    if (privacyResponse.ok) privacy = await privacyResponse.text();
  } catch (error) {
    console.warn('Consentimiento: se usará la versión local de respaldo.', error);
  }
  if (!terms.trim()) terms = 'Términos NTW POS: uso responsable, pagos sujetos a verificación y venta exclusiva para mayores de edad.';
  if (!privacy.trim()) privacy = 'Aviso de privacidad NTW POS: datos mínimos para pedidos, cuentas y cumplimiento operativo en Colombia.';
  if (!crypto.subtle) throw new Error('Este navegador no permite registrar el consentimiento de forma segura.');
  const source = `${accountType}|draft-colombia-v1|draft-colombia-v1|${terms}|${privacy}`;
  const consentTextHash = await sha256Hex(source);
  return {
    consent_accepted: 'true',
    terms_version: 'draft-colombia-v1',
    privacy_version: 'draft-colombia-v1',
    consent_scope: `${accountType}:alta; suspension reversible; eliminación sujeta a política de retención`,
    consent_text_hash: consentTextHash
  };
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function parsePaymentConfig(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return {}; }
}

function hasDynamicHomeContent(value) {
  try {
    const content = typeof value === 'string' ? JSON.parse(value) : value;
    return Boolean(content && typeof content === 'object' && !Array.isArray(content) && Object.hasOwn(content, 'sections'));
  } catch {
    return false;
  }
}

export const DEFAULT_PUBLIC_HOME_CONTENT = Object.freeze({
  features: Object.freeze([
    Object.freeze({ title: 'Catálogo actualizado', description: 'Productos, variantes y disponibilidad en una vitrina con tu marca.' }),
    Object.freeze({ title: 'Domicilios', description: 'Organiza zonas, tarifas de referencia y coordinación de entregas.' }),
    Object.freeze({ title: 'Seguimiento', description: 'Comparte códigos para que tus clientes consulten el estado de su entrega.' }),
    Object.freeze({ title: 'Escalas y promociones', description: 'Publica precios por cantidad y promociones independientes del inventario.' })
  ]),
  ctaLabel: 'Explorar productos',
  ctaAction: 'products',
  sections: Object.freeze({
    showUpcoming: false,
    upcomingSkus: Object.freeze([]),
    showFeatured: false,
    featuredSkus: Object.freeze([]),
    showPromotions: true
  }),
  canvaCatalogUrl: '',
  canvaCatalogMode: 'link'
});

function normalizeMerchandisingSkus(value, label) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 8) {
    throw new Error(`${label} admite hasta ocho productos.`);
  }
  const skus = value.map(item => String(item || '').trim());
  if (skus.some(sku => !sku || sku.length > 80) || new Set(skus).size !== skus.length) {
    throw new Error(`Revisa los SKU seleccionados en ${label.toLowerCase()}.`);
  }
  return skus;
}

export function normalizeCanvaCatalogUrl(value, mode = 'link') {
  const source = String(value || '').trim();
  if (!source) return '';
  let url;
  try {
    url = new URL(source);
  } catch {
    throw new Error('Pega un enlace HTTPS de vista o publicación de Canva.');
  }
  if (
    url.protocol !== 'https:'
    || !['canva.com', 'www.canva.com'].includes(url.hostname.toLowerCase())
    || url.port
    || url.username
    || url.password
  ) {
    throw new Error('El catálogo solo admite enlaces HTTPS de canva.com.');
  }
  const path = url.pathname.match(/^\/design\/[A-Za-z0-9_-]+\/(view|share(?:\/preview)?)\/?$/);
  if (!path || (mode === 'embed' && path[1] !== 'view')) {
    throw new Error('Usa un enlace público de vista de Canva; para insertar, selecciona el enlace «view».');
  }
  url.search = '';
  url.hash = '';
  return url.href;
}

export function normalizePublicHomeContent(value) {
  if (value == null || value === '') {
    return {
      features: DEFAULT_PUBLIC_HOME_CONTENT.features.map(feature => ({ ...feature })),
      ctaLabel: DEFAULT_PUBLIC_HOME_CONTENT.ctaLabel,
      ctaAction: DEFAULT_PUBLIC_HOME_CONTENT.ctaAction,
      sections: {
        showUpcoming: DEFAULT_PUBLIC_HOME_CONTENT.sections.showUpcoming,
        upcomingSkus: [],
        showFeatured: DEFAULT_PUBLIC_HOME_CONTENT.sections.showFeatured,
        featuredSkus: [],
        showPromotions: DEFAULT_PUBLIC_HOME_CONTENT.sections.showPromotions
      },
      canvaCatalogUrl: '',
      canvaCatalogMode: 'link',
      registrationShowcase: {},
      proPaymentQr: '',
      proPaymentInstructions: ''
    };
  }
  let content = value;
  if (typeof content === 'string') content = JSON.parse(content);
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw new Error('La presentación pública guardada no tiene un formato válido.');
  }
  const features = content.features;
  if (!Array.isArray(features) || features.length !== 4) {
    throw new Error('La presentación pública debe tener exactamente cuatro tarjetas.');
  }
  const normalizedFeatures = features.map((feature, index) => {
    if (!feature || typeof feature !== 'object' || Array.isArray(feature)) {
      throw new Error(`La tarjeta ${index + 1} de la portada no es válida.`);
    }
    const title = String(feature.title || '').trim();
    const description = String(feature.description || '').trim();
    if (!title || title.length > 60 || !description || description.length > 180) {
      throw new Error(`Revisa el título y la descripción de la tarjeta ${index + 1}.`);
    }
    return { title, description };
  });
  const ctaLabel = String(content.cta_label ?? content.ctaLabel ?? '').trim();
  const ctaAction = String(content.cta_action ?? content.ctaAction ?? '');
  if (!ctaLabel || ctaLabel.length > 60 || !['products', 'login', 'register-business'].includes(ctaAction)) {
    throw new Error('El texto o destino del botón principal de la portada no es válido.');
  }
  const sectionSource = content.sections ?? {};
  if (!sectionSource || typeof sectionSource !== 'object' || Array.isArray(sectionSource)) {
    throw new Error('La configuración de bloques dinámicos no es válida.');
  }
  const readSectionFlag = (snakeName, camelName, defaultValue) => {
    const flag = sectionSource[snakeName] ?? sectionSource[camelName];
    if (flag === undefined) return defaultValue;
    if (typeof flag !== 'boolean') throw new Error('Las opciones de visibilidad deben ser booleanas.');
    return flag;
  };
  const sections = {
    showUpcoming: readSectionFlag('show_upcoming', 'showUpcoming', false),
    upcomingSkus: normalizeMerchandisingSkus(sectionSource.upcoming_skus ?? sectionSource.upcomingSkus, 'Próximos ingresos'),
    showFeatured: readSectionFlag('show_featured', 'showFeatured', false),
    featuredSkus: normalizeMerchandisingSkus(sectionSource.featured_skus ?? sectionSource.featuredSkus, 'Destacados'),
    showPromotions: readSectionFlag('show_promotions', 'showPromotions', true)
  };
  const canvaCatalogMode = String(content.canva_catalog_mode ?? content.canvaCatalogMode ?? 'link');
  if (!['link', 'embed'].includes(canvaCatalogMode)) {
    throw new Error('Selecciona un modo válido para el catálogo de Canva.');
  }
  const canvaCatalogUrl = normalizeCanvaCatalogUrl(
    content.canva_catalog_url ?? content.canvaCatalogUrl,
    canvaCatalogMode
  );
  const registrationSource = content.registration_showcase ?? content.registrationShowcase;
  const registrationShowcase = {};
  if (registrationSource && typeof registrationSource === 'object' && !Array.isArray(registrationSource)) {
    for (const [plan, allowedSlots] of Object.entries(registrationShowcaseSlots)) {
      const slots = registrationSource[plan];
      if (!slots || typeof slots !== 'object' || Array.isArray(slots)) continue;
      registrationShowcase[plan] = {};
      for (const slot of allowedSlots) {
        const url = slots[slot];
        if (typeof url === 'string' && url.trim().length <= 2048 && /^https?:\/\//i.test(url.trim())) {
          registrationShowcase[plan][slot] = normalizePublicImageUrl(url.trim()) || url.trim();
        }
      }
    }
  }
  const rawProPaymentQr = String(content.pro_payment_qr ?? content.proPaymentQr ?? '').trim();
  const proPaymentQr = rawProPaymentQr.length <= 2048
    ? normalizePublicImageUrl(rawProPaymentQr) || ''
    : '';
  const proPaymentInstructions = String(
    content.pro_payment_instructions ?? content.proPaymentInstructions ?? ''
  ).trim().slice(0, 500);
  return { features: normalizedFeatures, ctaLabel, ctaAction, sections, canvaCatalogUrl, canvaCatalogMode, registrationShowcase, proPaymentQr, proPaymentInstructions };
}

export function serializePublicHomeContent(value, { includeDynamic = true } = {}) {
  const content = normalizePublicHomeContent(value);
  const serialized = {
    features: content.features.map(feature => ({ ...feature })),
    cta_label: content.ctaLabel,
    cta_action: content.ctaAction,
    registration_showcase: content.registrationShowcase || {},
    pro_payment_qr: content.proPaymentQr || '',
    pro_payment_instructions: content.proPaymentInstructions || ''
  };
  if (!includeDynamic) return serialized;
  return {
    ...serialized,
    sections: {
      show_upcoming: content.sections.showUpcoming,
      upcoming_skus: [...content.sections.upcomingSkus],
      show_featured: content.sections.showFeatured,
      featured_skus: [...content.sections.featuredSkus],
      show_promotions: content.sections.showPromotions
    },
    canva_catalog_url: content.canvaCatalogUrl,
    canva_catalog_mode: content.canvaCatalogMode
  };
}

export function normalizePublicImageUrl(value) {
  const source = String(value || '').trim();
  if (!source) return '';
  try {
    const url = new URL(source);
    if (/(^|\.)drive\.google\.com$/i.test(url.hostname)) {
      const fileId = url.searchParams.get('id') || url.pathname.match(/\/file\/d\/([^/]+)/)?.[1];
      if (fileId) return `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w1200`;
    }
  } catch {
    return source;
  }
  return source;
}

function normalizePublicHttpsImageUrl(value) {
  const normalized = normalizePublicImageUrl(value);
  if (!normalized) return '';
  try {
    const url = new URL(normalized);
    if (url.protocol !== 'https:') throw new Error();
    return url.href;
  } catch {
    throw new Error('La imagen principal debe usar un enlace HTTPS público.');
  }
}

export function normalizePublicLink(value) {
  const source = String(value || '').trim();
  if (!source) return '';
  try {
    const url = new URL(source);
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

export function normalizePromotionMediaUrl(value, mediaType = 'image') {
  const source = String(value || '').trim();
  if (!source) return '';
  let url;
  try {
    url = new URL(source);
  } catch {
    throw new Error('La promoción requiere una URL HTTPS pública.');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('La promoción requiere una URL HTTPS pública.');
  }
  if (mediaType !== 'video') return url.href;

  const hostname = url.hostname.toLowerCase().replace(/^www\./, '');
  if (/\.(mp4|webm)$/i.test(url.pathname) && !url.search && !url.hash) return url.href;
  let videoId = '';
  if (hostname === 'youtu.be') {
    videoId = url.pathname.split('/').filter(Boolean)[0] || '';
  } else if (['youtube.com', 'm.youtube.com', 'youtube-nocookie.com'].includes(hostname)) {
    videoId = url.searchParams.get('v') || url.pathname.match(/^\/(?:embed|shorts)\/([^/]+)/)?.[1] || '';
  } else if (hostname === 'vimeo.com' || hostname === 'player.vimeo.com') {
    videoId = url.pathname.match(/(?:^|\/)(?:video\/)?(\d+)\/?$/)?.[1] || '';
    if (videoId) return `https://vimeo.com/${videoId}`;
  }
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    throw new Error('Para video usa un enlace de YouTube/Vimeo o una URL HTTPS directa a MP4/WebM sin parámetros.');
  }
  return `https://www.youtube.com/watch?v=${videoId}`;
}

const PRODUCT_MEDIA_MARKER = 'NTW_PRODUCT_MEDIA_V1:';

export function parseProductMedia(value) {
  const raw = String(value || '');
  if (!raw.startsWith(PRODUCT_MEDIA_MARKER)) return { description: raw, videoUrl: '' };
  try {
    const payload = JSON.parse(raw.slice(PRODUCT_MEDIA_MARKER.length));
    let videoUrl = '';
    try {
      videoUrl = normalizePromotionMediaUrl(payload.videoUrl || '', 'video');
    } catch {
      videoUrl = '';
    }
    return { description: String(payload.description || ''), videoUrl };
  } catch {
    return { description: raw, videoUrl: '' };
  }
}

function serializeProductMedia(description, videoUrl) {
  const cleanDescription = String(description || '').trim();
  const cleanVideo = String(videoUrl || '').trim();
  if (!cleanVideo) return cleanDescription;
  return `${PRODUCT_MEDIA_MARKER}${JSON.stringify({ description: cleanDescription, videoUrl: cleanVideo })}`;
}

export function getPromotionVideoEmbedUrl(value) {
  let normalized;
  try {
    normalized = normalizePromotionMediaUrl(value, 'video');
  } catch {
    return '';
  }
  if (!normalized) return '';
  const url = new URL(normalized);
  if (url.hostname === 'vimeo.com') {
    const videoId = url.pathname.match(/^\/(\d+)$/)?.[1];
    return videoId ? `https://player.vimeo.com/video/${videoId}` : '';
  }
  const videoId = url.searchParams.get('v');
  return videoId ? `https://www.youtube-nocookie.com/embed/${videoId}` : '';
}

export function getPromotionVideoFileUrl(value) {
  try {
    const url = new URL(normalizePromotionMediaUrl(value, 'video'));
    return /\.(mp4|webm)$/i.test(url.pathname) ? url.href : '';
  } catch {
    return '';
  }
}

export function getHeroMediaType(value) {
  return getPromotionVideoEmbedUrl(value) || getPromotionVideoFileUrl(value) ? 'video' : 'image';
}

export function normalizeHeroMediaUrl(value, mediaType = 'image') {
  if (mediaType === 'video') return normalizePromotionMediaUrl(value, 'video');
  return normalizePublicHttpsImageUrl(value);
}

export function getContrastText(color) {
  const match = String(color || '').match(/^#?([0-9a-f]{6})$/i);
  if (!match) return '#FFFFFF';
  const luminance = match[1].match(/.{2}/g).map(value => parseInt(value, 16) / 255).map(value =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  ).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const whiteContrast = 1.05 / (luminance + 0.05);
  const darkContrast = (luminance + 0.05) / 0.05;
  return darkContrast >= whiteContrast ? '#111310' : '#FFFFFF';
}

function contrastRatio(first, second) {
  const luminance = color => {
    const match = String(color || '').match(/^#?([0-9a-f]{6})$/i);
    if (!match) return 0;
    return match[1].match(/.{2}/g).map(value => parseInt(value, 16) / 255).map(value =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    ).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  };
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

export function getContrastSafeColor(color, surfaces, minimum = 4.5) {
  const normalized = String(color || '').match(/^#?([0-9a-f]{6})$/i)?.[1];
  const surfaceList = (Array.isArray(surfaces) ? surfaces : [surfaces]).filter(Boolean);
  if (!normalized || !surfaceList.length) return `#${normalized || '111310'}`;
  const source = `#${normalized}`;
  if (surfaceList.every(surface => contrastRatio(source, surface) >= minimum)) return source;

  const targets = ['#FFFFFF', '#111310'].map(target => ({
    color: target,
    minimumContrast: Math.min(...surfaceList.map(surface => contrastRatio(target, surface)))
  })).sort((first, second) => second.minimumContrast - first.minimumContrast);
  const targetChannels = targets[0].color.slice(1).match(/.{2}/g).map(value => parseInt(value, 16));
  const sourceChannels = normalized.match(/.{2}/g).map(value => parseInt(value, 16));
  for (let step = 1; step <= 100; step += 1) {
    const amount = step / 100;
    const candidate = `#${sourceChannels.map((channel, index) =>
      Math.round(channel + (targetChannels[index] - channel) * amount).toString(16).padStart(2, '0')
    ).join('')}`;
    if (surfaceList.every(surface => contrastRatio(candidate, surface) >= minimum)) return candidate;
  }
  return targets[0].color;
}

export function applyBrandContrast(primary, accent, theme = document.documentElement.dataset.theme) {
  const isLight = theme === 'claro';
  const surfaces = isLight
    ? ['#F5F7FA', '#FFFFFF', '#EEF2F7']
    : ['#0F172A', '#1E293B', '#29364B'];
  document.documentElement.style.setProperty('--brand-primary-ink', getContrastText(primary));
  document.documentElement.style.setProperty('--brand-accent-ink', getContrastText(accent));
  document.documentElement.style.setProperty('--brand-primary-text', getContrastSafeColor(primary, surfaces));
  document.documentElement.style.setProperty('--brand-accent-text', getContrastSafeColor(accent, surfaces));
}

function publicConfig(store) {
  const payment = parsePaymentConfig(store.payment_config);
  const themeSetting = parseStoreTheme(store.theme);
  return {
    storeId: store.store_id || '',
    slug: store.store_slug || store.slug || SUPABASE_CONFIG.tenantSlug,
    storeName: store.store_name || store.name || 'Nico the World',
    initials: store.brand_initials || 'NTW',
    whatsapp: store.whatsapp || '',
    currency: store.currency || 'COP',
    footer: store.footer || '',
    logo: normalizePublicImageUrl(store.logo_url),
    heroImageUrl: normalizePublicImageUrl(store.hero_image_url),
    heroMediaType: getHeroMediaType(store.hero_image_url),
    theme: themeSetting.theme,
    seasonalMode: themeSetting.seasonalMode,
    seasonalPresentation: themeSetting.seasonalPresentation,
    catalogLayout: store.catalog_layout || 'tarjetas-ntw',
    storeLayout: store.store_layout || 'cards',
    bannerTitle: store.banner_title || 'Tu tienda, a tu estilo.',
    bannerSubtitle: store.banner_subtitle || 'Productos seleccionados, precios claros y disponibilidad actualizada.',
    publicHomeContent: normalizePublicHomeContent(store.public_home_content),
    headingFont: store.brand_heading_font === 'rounded' ? 'rounded' : 'sans',
    textureUrl: normalizePublicImageUrl(store.brand_texture_url),
    instagramUrl: normalizePublicLink(store.instagram_url),
    tiktokUrl: normalizePublicLink(store.tiktok_url),
    facebookUrl: normalizePublicLink(store.facebook_url),
    youtubeUrl: normalizePublicLink(store.youtube_url),
    requireCustomerDetails: store.require_customer_details === true,
    primaryColor: store.primary_color || '#111310',
    accentColor: store.accent_color || '#c8f169',
    onboardingComplete: store.onboarding_complete !== false,
    paymentProvider: store.payment_provider || 'manual',
    paymentAccount: payment.account || '',
    paymentInstructions: payment.instructions || '',
    paymentReceiptWhatsapp: payment.receipt_whatsapp !== false,
    paymentLink: normalizePublicLink(store.public_payment_link),
    paymentQrUrl: normalizePublicImageUrl(payment.qr_image_url),
    paymentManualEnabled: payment.manual_enabled !== false,
    paymentOnlineEnabled: payment.online_enabled === true,
    paymentFeePercent: Number(payment.online_fee_percent) || 0,
    paymentFeeFixedCop: Number(payment.online_fee_fixed_cop) || 0
  };
}

async function supabasePublicData(tenantSlug) {
  const slug = String(tenantSlug || publicTenantSlug()).trim().toLowerCase();
  const rows = await supabaseRequest('rpc/get_public_catalog', {
    method: 'POST',
    body: { p_store_slug: slug }
  });
  const first = rows?.[0];
  if (!first) throw new Error('La tienda solicitada no existe o está inactiva.');
  const commercialRows = await supabaseRequest('rpc/get_public_commercial_settings', {
    method: 'POST',
    body: { p_store_slug: slug }
  });
  const paymentRows = await supabaseRequest('rpc/get_public_store_payment_settings', {
    method: 'POST',
    body: { p_store_slug: slug }
  });
  let upcomingRows = [];
  try {
    upcomingRows = await supabaseRequest('rpc/get_public_upcoming_items', {
      method: 'POST',
      body: { p_store_slug: slug }
    });
  } catch (error) {
    console.warn('Los próximos ingresos públicos no están disponibles; se continuará con el catálogo.', error);
  }
  const commercial = Array.isArray(commercialRows) ? commercialRows[0] : commercialRows;
  if (!commercial) throw new Error('No se pudo cargar la configuración comercial pública.');
  const paymentSettings = Array.isArray(paymentRows) ? paymentRows[0] : paymentRows;
  if (!paymentSettings) throw new Error('No se pudo cargar la configuración de cobro de la tienda.');
  const publicStore = {
    ...first,
    payment_provider: paymentSettings.payment_provider || 'manual',
    public_payment_link: paymentSettings.payment_link || null,
    payment_config: {
      account: paymentSettings.payment_account || '',
      instructions: paymentSettings.payment_instructions || '',
      receipt_whatsapp: paymentSettings.payment_receipt_whatsapp !== false,
      qr_image_url: paymentSettings.payment_qr_url || '',
      manual_enabled: paymentSettings.payment_manual_enabled !== false,
      online_enabled: paymentSettings.payment_online_enabled === true,
      online_fee_percent: paymentSettings.payment_fee_percent || 0,
      online_fee_fixed_cop: paymentSettings.payment_fee_fixed_cop || 0
    }
  };
  const casePrices = commercial.case_prices && typeof commercial.case_prices === 'object'
    ? commercial.case_prices
    : {};
  const products = (rows || []).filter(row => row.sku).map(row => {
    const media = parseProductMedia(row.description);
    const cases = casePrices[row.sku] || {};
    return {
      sku: row.sku,
      name: row.name,
      brand: row.brand || '',
      category: row.category || '',
      variants: row.variants || '',
      description: media.description,
      video: media.videoUrl,
      stock: Number(row.stock) || 0,
      minStock: Number(row.stock_minimo ?? row.min_stock) || 0,
      availabilityMode: row.availability_mode || (row.status === 'Descontinuado' ? 'descontinuado' : 'en_sede'),
      image: row.image_url || '',
      puffs: Number(row.puffs) || null,
      abvOrVolume: row.abv_or_volume || '',
      warrantyMonths: Number(row.warranty_months) || 0,
      warrantyNotes: row.warranty_notes || '',
      wholesale: Number(row.wholesale_price) || 0,
      retail: Number(row.retail_price) || 0,
      resale: Number(row.suggested_resale_price) || 0,
      casePrice10: Number(cases.case_10) || 0,
      casePrice15: Number(cases.case_15) || 0,
      casePrice100: Number(cases.case_100) || 0,
      status: row.status || 'Activo'
    };
  });
  let profile = null;
  try {
    const profileRows = await supabaseRequest('rpc/get_public_store_profile', {
      method: 'POST',
      body: { p_store_slug: slug }
    });
    profile = Array.isArray(profileRows) ? profileRows[0] : profileRows;
  } catch (error) {
    if (!isMissingFunctionError(error, 'get_public_store_profile')) throw error;
  }
  return {
    ok: true,
    products,
    upcomingItems: (upcomingRows || []).map(row => ({
      name: row.name, brand: row.brand || '', category: row.category || '',
      mediaType: row.media_type, mediaUrl: row.media_url || '',
      posterUrl: row.poster_url || '',
      expectedDate: row.expected_date || '', locationLabel: row.location_label || ''
    })),
    config: {
      ...publicConfig(publicStore),
      allowRetailSales: commercial.allow_retail_sales === true,
      allowWholesaleBoxes: commercial.allow_wholesale_boxes === true,
      showWholesaleInStorefront: commercial.show_wholesale_in_storefront === true,
      businessDescription: profile?.business_description || '',
      businessAddress: profile?.business_address || '',
      pickupAddress: profile?.pickup_address || '',
      pickupLat: profile?.pickup_lat == null ? null : Number(profile.pickup_lat),
      pickupLng: profile?.pickup_lng == null ? null : Number(profile.pickup_lng)
    },
    demo: false
  };
}

async function supabasePublicPromotions(tenantSlug) {
  const slug = String(tenantSlug || publicTenantSlug()).trim().toLowerCase();
  const rows = await supabaseRequest('rpc/get_public_promotions', {
    method: 'POST',
    body: { p_store_slug: slug }
  });
  return (rows || []).map(row => ({
    id: row.id,
    productSku: row.product_sku || '',
    productName: row.product_name || '',
    title: row.title,
    mediaType: row.media_type,
    mediaUrl: row.media_url,
    priceTiers: normalizePromotionTiers(row.price_tiers),
    promoTag: row.promo_tag || '',
    promoVariant: row.promo_variant || '',
    whatsappCopy: row.whatsapp_copy || '',
    sortOrder: Number(row.sort_order) || 0,
    startsAt: row.starts_at || '',
    endsAt: row.ends_at || ''
  }));
}

function normalizePromotionTiers(value) {
  if (!Array.isArray(value)) return [];
  return value.map(tier => {
    const label = String(tier?.label || '');
    const explicit = Number(tier?.quantity);
    const inferred = label.match(/^\s*(\d{1,3})\s*(?:x|×|unidades?)/i)
      || label.match(/(?:caja|pack)\s*(?:x|×)\s*(\d{1,3})/i);
    const quantity = Number.isInteger(explicit) && explicit > 0
      ? explicit
      : Number(inferred?.[1]) || 1;
    return { ...tier, quantity };
  });
}

async function supabasePublicDeliveryZones(tenantSlug) {
  const slug = String(tenantSlug || publicTenantSlug()).trim().toLowerCase();
  let rows;
  try {
    rows = await supabaseRequest('rpc/get_public_delivery_options', {
      method: 'POST',
      body: { p_store_slug: slug }
    });
  } catch (error) {
    if (!isMissingFunctionError(error, 'get_public_delivery_options')) throw error;
    rows = await supabaseRequest('rpc/get_public_delivery_zones', {
      method: 'POST',
      body: { p_store_slug: slug }
    });
  }
  return (rows || []).map(row => ({
    id: row.id,
    name: row.name,
    referencePrice: Number(row.reference_price) || 0,
    description: row.description || '',
    includedDistanceKm: Number(row.included_distance_km) || 0,
    distanceRatePerKm: Number(row.distance_rate_per_km) || 0,
    coverageType: row.coverage_type || 'distance',
    priority: Number(row.priority) || 100,
    radiusKm: Number(row.radius_km) || 0,
    centerLat: row.center_lat == null ? null : Number(row.center_lat),
    centerLng: row.center_lng == null ? null : Number(row.center_lng),
    polygonGeoJson: row.polygon_geojson || null,
    color: row.color || '#22c55e',
    excluded: row.excluded === true,
    courierAdjustment: Number(row.courier_adjustment) || 0,
    pickupAddress: row.pickup_address || '',
    pickupLat: row.pickup_lat == null ? null : Number(row.pickup_lat),
    pickupLng: row.pickup_lng == null ? null : Number(row.pickup_lng)
  }));
}

async function supabaseAdminData(token) {
  const context = await supabaseStoreContext(token);
  const storeId = context.store.id;
  let staffProfile = null;
  try {
    const profiles = await supabaseRequest(
      `store_staff_profiles?select=role_key,permissions,active&store_id=eq.${storeId}&user_id=eq.${context.user.id}`,
      { token }
    );
    staffProfile = Array.isArray(profiles) ? profiles[0] || null : profiles;
  } catch (error) {
    if (!isMissingColumnError(error, 'store_staff_profiles') && !/42P01|PGRST205|does not exist|schema cache/i.test(String(error?.message || error))) {
      throw error;
    }
  }
  const canManageSuppliers = ['owner', 'admin'].includes(context.membership.role);
  const canManageStoreProfile = ['owner', 'admin'].includes(context.membership.role);
  const canManageFinance = ['owner', 'admin'].includes(context.membership.role);
  const isMasterAccount = context.isRoot === true
    && String(context.user.email || '').trim().toLowerCase() === 'nicotheworldoficial@gmail.com';
  let membershipError = '';
  let membershipReportsError = '';
  let membershipEventsError = '';
  let reportStatusesError = '';
  let ecosystemError = '';
  let registeredCompanyError = '';
  let supplierQuoteSnapshotsReady = true;
  const [products, sales, saleItems, customers, payments, movements, cashSessions, cashMovements, leads, quotes, promotions, zones, couriers, deliveries, pickupPoints, suppliers, ecosystems, registeredCompanies, membershipRows, membershipReports, membershipEvents, reportStatuses, purchaseRelationships, ecosystemNotifications, expenses, purchases, team, locations, transfers, transferItems, upcomingItems, locationMovements, supplierMappings, supplierQuoteSnapshots] = await Promise.all([
    supabaseRequest(`products?select=*&store_id=eq.${storeId}&order=name.asc`, { token }),
    supabaseRequest(`sales?select=*&store_id=eq.${storeId}&order=created_at.desc`, { token }),
    supabaseRequest(`sale_items?select=*&store_id=eq.${storeId}&order=id.asc`, { token }),
    supabaseRequest(`customers?select=*&store_id=eq.${storeId}&order=name.asc`, { token }),
    supabaseRequest(`payments?select=*,customer:customer_id(name,phone)&store_id=eq.${storeId}&order=created_at.desc`, { token }),
    supabaseRequest(`inventory_movements?select=*&store_id=eq.${storeId}&order=created_at.desc`, { token }),
    supabaseRequest(`cash_sessions?select=*&store_id=eq.${storeId}&order=opened_at.desc`, { token }),
    supabaseRequest(`cash_register_movements?select=id,location_id,cash_session_id,movement_type,amount,reason,created_at&store_id=eq.${storeId}&order=created_at.desc&limit=100`, { token }),
    supabaseRequest(`store_leads?select=id,customer_name,customer_phone,notes,source,created_at&store_id=eq.${storeId}&order=created_at.desc`, { token }),
    supabaseRequest(`store_quotes?select=id,lead_id,customer_name,customer_phone,quote_number,sale_type,quote_items,total,notes,status,created_at&store_id=eq.${storeId}&order=created_at.desc`, { token }),
    supabaseRequest(`store_promotions?select=*&store_id=eq.${storeId}&order=sort_order.asc,created_at.desc`, { token }),
    supabaseRequest(`delivery_zones?select=*&store_id=eq.${storeId}&order=name.asc`, { token }),
    (async () => {
      try {
        return await supabaseRequest(`couriers?select=id,user_id,name,phone,vehicle,availability_status,active,created_at&store_id=eq.${storeId}&order=name.asc`, { token });
      } catch (error) {
        if (!isMissingColumnError(error, 'availability_status')) throw error;
        return supabaseRequest(`couriers?select=id,user_id,name,phone,vehicle,active,created_at&store_id=eq.${storeId}&order=name.asc`, { token });
      }
    })(),
    supabaseRequest(`deliveries?select=*&store_id=eq.${storeId}&order=created_at.desc`, { token }),
    canManageStoreProfile
      ? supabaseRequest('rpc/get_store_pickup_points', {
        method: 'POST', token, body: { p_store_slug: context.store.slug }
      }).catch(error => {
        if (isMissingFunctionError(error, 'get_store_pickup_points')) return [];
        throw error;
      })
      : Promise.resolve([]),
    canManageSuppliers
      ? supabaseRequest(`store_suppliers?select=id,name,contact_name,phone,email,notes,active,created_at&store_id=eq.${storeId}&order=name.asc`, { token })
      : Promise.resolve([]),
    canManageSuppliers
      ? supabaseRequest('rpc/get_ecosystem_registration_queue', { method: 'POST', token, body: {} }).catch(error => {
          if (!isMissingFunctionError(error, 'get_ecosystem_registration_queue')) {
            ecosystemError = error.message || String(error);
            console.error('No se pudo consultar el registro de empresas:', error);
            return [];
          }
          return supabaseRequest('rpc/get_ecosystem_stores', { method: 'POST', token, body: {} }).catch(fallbackError => {
            ecosystemError = fallbackError.message || String(fallbackError);
            console.error('No se pudo consultar el registro alternativo de empresas:', fallbackError);
            return [];
          });
        })
      : Promise.resolve([]),
    canManageSuppliers
        ? supabaseRequest('rpc/get_store_registered_companies', { method: 'POST', token, body: {} }).catch(error => {
            registeredCompanyError = error.message || String(error);
            console.error('No se pudieron cargar las empresas registradas en esta tienda:', error);
            return [];
          })
        : Promise.resolve([]),
    isMasterAccount
      ? supabaseRequest('rpc/get_master_memberships', { method: 'POST', token, body: {} }).catch(error => {
          membershipError = error.message || String(error);
          console.error('No se pudieron cargar las membresías maestras:', error);
          if (isMissingFunctionError(error, 'get_master_memberships')) {
            membershipError = 'La RPC get_master_memberships aún no está disponible. Aplica la migración maestra de CRM.';
          }
          return [];
        })
      : Promise.resolve([]),
    isMasterAccount
      ? supabaseRequest('rpc/get_master_pro_reports', { method: 'POST', token, body: {} }).catch(error => {
          membershipReportsError = error.message || String(error);
          console.error('No se pudieron cargar los reportes Pro:', error);
          return [];
        })
      : Promise.resolve([]),
    isMasterAccount
      ? supabaseRequest('rpc/get_master_subscription_events', { method: 'POST', token, body: {} }).catch(error => {
          membershipEventsError = error.message || String(error);
          console.error('No se pudo cargar el historial de membresías Pro:', error);
          return [];
        })
      : Promise.resolve([]),
    !isMasterAccount && canManageSuppliers
      ? supabaseRequest('rpc/get_store_pro_report_statuses', { method: 'POST', token, body: {} }).catch(error => {
          reportStatusesError = error.message || String(error);
          console.error('No se pudo consultar el estado de reportes Pro enviados:', error);
          return [];
        })
      : Promise.resolve([]),
    canManageSuppliers
      ? supabaseRequest('rpc/get_store_purchase_relationships', { method: 'POST', token, body: {} })
      : Promise.resolve([]),
    canManageSuppliers
      ? supabaseRequest(`ecosystem_notifications?select=id,subject_store_id,notification_type,payload,read_at,created_at&recipient_store_id=eq.${storeId}&order=created_at.desc&limit=50`, { token })
      : Promise.resolve([]),
    canManageFinance
      ? supabaseRequest(`store_expenses?select=id,store_id,category,amount,expense_date,payment_method,vendor,note,created_by,created_at,updated_at&store_id=eq.${storeId}&order=expense_date.desc,created_at.desc`, { token }).catch(error => {
        const message = String(error?.message || error).toLowerCase();
        if (isMissingColumnError(error, 'store_expenses') || message.includes('store_expenses') && /42p01|pgrst205|does not exist|schema cache/.test(message)) return [];
        throw error;
      })
      : Promise.resolve([]),
    canManageFinance
      ? supabaseRequest(`store_purchases?select=*&store_id=eq.${storeId}&order=created_at.desc&limit=200`, { token })
      : Promise.resolve([]),
    supabaseRequest('rpc/get_store_team_members', {
      method: 'POST',
      token,
      body: { p_store_slug: context.store.slug }
    }).catch(error => {
      if (isMissingFunctionError(error, 'get_store_team_members')) return [];
      throw error;
    }),
    supabaseRequest('rpc/get_store_locations', {
      method: 'POST', token, body: { p_store_slug: context.store.slug }
    }),
    supabaseRequest(`store_location_transfers?select=*&store_id=eq.${storeId}&order=requested_at.desc&limit=100`, { token }),
    supabaseRequest(`store_location_transfer_items?select=*&store_id=eq.${storeId}`, { token }),
    supabaseRequest('rpc/get_store_upcoming_items', {
      method: 'POST', token, body: { p_store_slug: context.store.slug }
    }),
    supabaseRequest(`store_location_inventory_movements?select=id,location_id,sku,movement_type,quantity_change,balance_after,detail,created_at&store_id=eq.${storeId}&order=created_at.desc&limit=1000`, { token }),
    canManageSuppliers
      ? supabaseRequest(`store_supplier_product_mappings?select=id,buyer_product_id,supplier_store_id,external_supplier_id,supplier_product_sku,fulfillment_source,surcharge,active,updated_at&store_id=eq.${storeId}&order=updated_at.desc`, { token })
      : Promise.resolve([]),
    canManageSuppliers
      ? supabaseRequest(`store_supplier_quote_snapshots?select=quote_id,mapping_id,buyer_product_id,supplier_store_id,supplier_sku,supplier_store_name_snapshot,supplier_product_name_snapshot,supplier_stock_snapshot,supplier_unit_cost_snapshot,surcharge_per_unit,surcharge_total,gross_profit_snapshot,expires_at,created_at&store_id=eq.${storeId}&order=created_at.desc&limit=100`, { token }).catch(error => {
        const message = String(error?.message || error).toLowerCase();
        if (/42p01|pgrst205|store_supplier_quote_snapshots.*(does not exist|schema cache)|could not find the table/.test(message)) {
          supplierQuoteSnapshotsReady = false;
          console.warn('Aplica 20261228200000_supplier_mapped_quotes.sql para habilitar cotizaciones de proveedor.');
          return [];
        }
        throw error;
      })
      : Promise.resolve([])
  ]);

  const mappedSupplierQuoteSnapshots = (supplierQuoteSnapshots || []).map(row => ({
    quoteId: row.quote_id,
    mappingId: row.mapping_id,
    buyerProductId: row.buyer_product_id,
    supplierStoreId: row.supplier_store_id,
    supplierSku: row.supplier_sku,
    supplierStoreName: row.supplier_store_name_snapshot || '',
    supplierProductName: row.supplier_product_name_snapshot || '',
    supplierStock: Number(row.supplier_stock_snapshot) || 0,
    supplierUnitCost: Number(row.supplier_unit_cost_snapshot) || 0,
    surchargePerUnit: Number(row.surcharge_per_unit) || 0,
    surchargeTotal: Number(row.surcharge_total) || 0,
    grossProfit: Number(row.gross_profit_snapshot) || 0,
    expiresAt: row.expires_at || '',
    createdAt: row.created_at
  }));
  const supplierQuoteSnapshotsById = new Map(mappedSupplierQuoteSnapshots.map(row => [row.quoteId, row]));

  const cashReconciliations = await Promise.all((cashSessions || [])
    .filter(row => row.status === 'open')
    .map(async row => {
      const result = await supabaseRequest('rpc/get_store_cash_session_reconciliation', {
        method: 'POST',
        token,
        body: { p_store_id: storeId, p_cash_session_id: row.id }
      });
      const summary = Array.isArray(result) ? result[0] : result;
      if (!summary) throw new Error('Supabase no devolvió el arqueo de la caja abierta.');
      const reconciliation = {
        cashSales: Number(summary.cash_sales),
        manualCashIn: Number(summary.manual_cash_in),
        manualCashOut: Number(summary.manual_cash_out),
        expectedCash: Number(summary.expected_cash)
      };
      if (Object.values(reconciliation).some(value => !Number.isFinite(value))) {
        throw new Error('Supabase devolvió valores no válidos para el arqueo de caja.');
      }
      return [row.id, reconciliation];
    }));
  const cashReconciliationBySession = Object.fromEntries(cashReconciliations);

  const mappedProducts = (products || []).map(row => {
    const media = parseProductMedia(row.description);
    return {
      id: row.id,
      sku: row.sku,
      name: row.name,
      brand: row.brand || '',
      category: row.category || '',
      variants: row.variants || '',
      description: media.description,
      video: media.videoUrl,
      stock: Number(row.stock) || 0,
      minStock: Number(row.stock_minimo ?? row.min_stock) || 0,
      availabilityMode: row.availability_mode || (row.status === 'Descontinuado' ? 'descontinuado' : 'en_sede'),
      image: row.image_url || '',
      barcode: row.barcode || '',
      puffs: Number(row.puffs) || null,
      abvOrVolume: row.abv_or_volume || '',
      warrantyMonths: Number(row.warranty_months) || 0,
      warrantyNotes: row.warranty_notes || '',
      serialOrImei: row.serial_or_imei || '',
      lotCode: row.lot_code || '',
      cost: Number(row.supplier_cost) || 0,
      wholesale: Number(row.wholesale_price) || 0,
      retail: Number(row.retail_price) || 0,
      resale: Number(row.suggested_resale_price) || 0,
      casePrice10: Number(row.case_price_10) || 0,
      casePrice15: Number(row.case_price_15) || 0,
      casePrice100: Number(row.case_price_100) || 0,
      status: row.status || 'Activo'
    };
  });
  const mappedLocationInventory = Object.fromEntries(await Promise.all((locations || [])
    .filter(location => location.active)
    .map(async location => {
      const rows = await supabaseRequest('rpc/get_store_location_inventory', {
        method: 'POST', token,
        body: { p_store_slug: context.store.slug, p_location_id: location.id }
      });
      return [location.id, Object.fromEntries((rows || []).map(row => [row.sku, Number(row.quantity) || 0]))];
    })));

  const mappedSales = (sales || []).map(row => ({
    id: row.sale_number,
    saleId: row.sale_number,
    cashSessionId: row.cash_session_id,
    locationId: row.location_id || '',
    fulfillmentLocationId: row.fulfillment_location_id || row.location_id || '',
    fulfillmentStatus: row.fulfillment_status || 'completado',
    observation: row.observation || '',
    date: row.created_at,
    customer: row.customer_name || 'Venta mostrador',
    phone: row.customer_phone || '',
    type: row.sale_type,
    method: row.payment_method,
    products: (saleItems || []).filter(item => item.sale_id === row.id).map(item => ({
      sku: item.sku,
      name: item.name,
      variant: item.variant || 'Estándar',
      quantity: Number(item.quantity) || 0,
      unitPrice: Number(item.unit_price) || 0,
      subtotal: Number(item.subtotal) || 0,
      packLabel: item.pack_label || 'Unidad',
      unitsPerPack: Number(item.units_per_pack) || 1,
      promoTag: item.promo_tag || '',
      discountAmount: Number(item.discount_amount) || 0,
      unitCostSnapshot: Number(item.unit_cost_snapshot) || 0,
      grossProfitSnapshot: Number(item.gross_profit_snapshot) || 0,
      fulfillmentSource: item.fulfillment_source || 'own_stock',
      surchargeApplied: Number(item.surcharge_applied) || 0,
      storeSalesModeSnapshot: item.store_sales_mode_snapshot || {},
      warrantyMonthsSnapshot: Number(item.warranty_months_snapshot) || 0,
      warrantyNotesSnapshot: item.warranty_notes_snapshot || ''
    })),
    total: Number(row.total) || 0,
    cost: Number(row.supplier_cost_total) || 0,
    profit: Number(row.gross_profit) || 0,
    paymentStatus: row.payment_status,
    invoiceNumber: row.invoice_number || row.sale_number || '',
    taxIdTypeSnapshot: row.store_tax_id_type_snapshot || '',
    taxIdSnapshot: row.store_tax_id_snapshot || '',
    addressSnapshot: row.store_address_snapshot || '',
    voucherStatusSnapshot: row.voucher_status_snapshot || 'sin_soporte',
    paymentReferenceSnapshot: row.payment_reference_snapshot || '',
    voucherUrlSnapshot: row.voucher_url_snapshot || ''
  }));

  const mappedCustomers = (customers || []).map(row => ({
    id: row.id,
    name: row.name,
    kind: row.customer_kind === 'empresa' ? 'empresa' : 'final',
    phone: row.phone || '',
    limit: Number(row.credit_limit) || 0,
    balance: Number(row.balance) || 0,
    dueDate: row.due_date || '',
    notes: row.notes || '',
    tags: row.tags || []
  }));

  const mappedPayments = (payments || []).map(row => ({
    id: row.id,
    clientId: row.customer_id,
    client: row.customer?.name || '',
    date: row.created_at,
    amount: Number(row.amount) || 0,
    method: row.method,
    remaining: Number(row.remaining_balance) || 0,
    status: row.status || 'conciliado',
    reference: row.payment_reference || '',
    providerProfile: row.provider_profile || '',
    voucherUrl: row.voucher_url || ''
  }));

  const mappedMovements = (movements || []).map(row => ({
    date: row.created_at,
    type: row.movement_type,
    sku: row.sku || '',
    product: row.product_name || '',
    quantity: Number(row.quantity_change) || 0,
    detail: row.detail || ''
  })).concat((locationMovements || []).map(row => ({
    date: row.created_at,
    type: row.movement_type,
    sku: row.sku || '',
    product: '',
    quantity: Number(row.quantity_change) || 0,
    detail: `${(locations || []).find(location => location.id === row.location_id)?.label || 'Sede'} · saldo ${Number(row.balance_after) || 0}${row.detail ? ` · ${row.detail}` : ''}`
  })));

  const store = context.store;
  const themeSetting = parseStoreTheme(store.theme);
  const config = {
    storeId: store.id,
    slug: store.slug,
    storeName: store.name,
    initials: store.brand_initials || 'NTW',
    adminEmail: context.user.email || '',
    whatsapp: store.whatsapp || '',
    pickupAddress: store.pickup_address || '',
    pickupLatitude: store.pickup_lat == null ? '' : String(store.pickup_lat),
    pickupLongitude: store.pickup_lng == null ? '' : String(store.pickup_lng),
    pickupLocationAvailable: context.pickupLocationAvailable,
    businessDescription: store.business_description || '',
    businessAddress: store.business_address || '',
    taxIdType: store.tax_id_type || '',
    taxId: store.tax_id || '',
    mainAddress: store.main_address || '',
    businessProfileAvailable: context.businessProfileAvailable,
    currency: store.currency || 'COP',
    footer: store.footer || '',
    logo: normalizePublicImageUrl(store.logo_url),
    heroImageUrl: normalizePublicImageUrl(store.hero_image_url),
    heroMediaType: getHeroMediaType(store.hero_image_url),
    heroImageAvailable: context.heroImageAvailable,
    theme: themeSetting.theme,
    seasonalMode: themeSetting.seasonalMode,
    seasonalPresentation: themeSetting.seasonalPresentation,
    catalogLayout: store.catalog_layout || 'tarjetas-ntw',
    storeLayout: store.store_layout || 'cards',
    bannerTitle: store.banner_title || 'Tu tienda, a tu estilo.',
    bannerSubtitle: store.banner_subtitle || 'Productos seleccionados, precios claros y disponibilidad actualizada.',
    publicHomeContent: normalizePublicHomeContent(store.public_home_content),
    publicHomeContentAvailable: context.publicHomeContentAvailable,
    dynamicHomeContentAvailable: hasDynamicHomeContent(store.public_home_content),
    headingFont: store.brand_heading_font === 'rounded' ? 'rounded' : 'sans',
    textureUrl: normalizePublicImageUrl(store.brand_texture_url),
    instagramUrl: normalizePublicLink(store.instagram_url),
    tiktokUrl: normalizePublicLink(store.tiktok_url),
    facebookUrl: normalizePublicLink(store.facebook_url),
    youtubeUrl: normalizePublicLink(store.youtube_url),
    requireCustomerDetails: store.require_customer_details === true,
    primaryColor: store.primary_color || '#111310',
    accentColor: store.accent_color || '#c8f169',
    onboardingComplete: store.onboarding_complete !== false,
    paymentProvider: store.payment_provider || 'manual',
    paymentAccount: parsePaymentConfig(store.payment_config).account || '',
    paymentInstructions: parsePaymentConfig(store.payment_config).instructions || '',
    paymentReceiptWhatsapp: parsePaymentConfig(store.payment_config).receipt_whatsapp !== false,
    paymentQrUrl: normalizePublicImageUrl(parsePaymentConfig(store.payment_config).qr_image_url),
    paymentManualEnabled: parsePaymentConfig(store.payment_config).manual_enabled !== false,
    paymentFeePercent: Number(parsePaymentConfig(store.payment_config).online_fee_percent) || 0,
    paymentFeeFixedCop: Number(parsePaymentConfig(store.payment_config).online_fee_fixed_cop) || 0,
    paymentLink: normalizePublicLink(store.public_payment_link),
    catalogPublicPublished: store.catalog_public_published !== false,
    allowRetailSales: store.allow_retail_sales !== false,
    allowWholesaleBoxes: store.allow_wholesale_boxes !== false,
    showWholesaleInStorefront: store.show_wholesale_in_storefront !== false,
    receiptSettings: store.receipt_settings && typeof store.receipt_settings === 'object'
      ? store.receipt_settings
      : {},
    plan: isMasterAccount ? 'pro' : store.plan === 'pro' && new Date(store.plan_expires_at) > new Date() ? 'pro' : 'standard',
    planExpiresAt: store.plan_expires_at || '',
    planStatus: isMasterAccount ? 'active' : (store.plan_status || 'standard'),
    billingCycle: store.billing_cycle || '',
    trialEndsAt: store.trial_ends_at || '',
    currentPeriodEnd: store.current_period_end || '',
    graceUntil: store.grace_until || '',
    paymentProviderRef: store.payment_provider_ref || '',
    subscriptionPaymentProvider: store.subscription_payment_provider || '',
    subscriptionUpdatedAt: store.subscription_updated_at || '',
    wasPro: store.was_pro === true,
    masterAccount: isMasterAccount
  };

  return {
    products: mappedProducts,
    sales: mappedSales,
    clients: mappedCustomers,
    leads: (leads || []).map(row => ({
      id: row.id,
      name: row.customer_name,
      phone: row.customer_phone || '',
      notes: row.notes || '',
      source: row.source || 'vitrina',
      createdAt: row.created_at
    })),
    quotes: (quotes || []).map(row => ({
      id: row.id,
      leadId: row.lead_id || '',
      customerName: row.customer_name || '',
      customerPhone: row.customer_phone || '',
      number: row.quote_number,
      saleType: row.sale_type,
      items: Array.isArray(row.quote_items) ? row.quote_items : [],
      total: Number(row.total) || 0,
      reference: row.notes || '',
      status: row.status || 'pendiente',
      supplierSnapshot: supplierQuoteSnapshotsById.get(row.id) || null,
      createdAt: row.created_at
    })),
    supplierQuoteSnapshotsReady,
    supplierMappings: (supplierMappings || []).map(row => ({
      id: row.id,
      buyerProductId: row.buyer_product_id,
      supplierStoreId: row.supplier_store_id || '',
      externalSupplierId: row.external_supplier_id || '',
      supplierSku: row.supplier_product_sku || '',
      source: row.fulfillment_source,
      surcharge: Number(row.surcharge) || 0,
      active: row.active === true,
      updatedAt: row.updated_at || ''
    })),
    promotions: (promotions || []).map(row => ({
      id: row.id,
      productId: row.product_id || '',
      title: row.title,
      mediaType: row.media_type,
      mediaUrl: row.media_url,
      priceTiers: normalizePromotionTiers(row.price_tiers),
      promoTag: row.promo_tag || '',
      promoVariant: row.promo_variant || '',
      whatsappCopy: row.whatsapp_copy || '',
      active: row.active === true,
      startsAt: row.starts_at || '',
      endsAt: row.ends_at || '',
      sortOrder: Number(row.sort_order) || 0
    })),
    deliveryZones: (zones || []).map(row => ({
      id: row.id,
      name: row.name,
      referencePrice: Number(row.reference_price) || 0,
      includedDistanceKm: Number(row.included_distance_km) || 0,
      distanceRatePerKm: Number(row.distance_rate_per_km) || 0,
      description: row.description || '',
      coverageType: row.coverage_type || 'distance',
      priority: Number(row.priority) || 100,
      radiusKm: Number(row.radius_km) || 0,
      centerLat: row.center_lat == null ? null : Number(row.center_lat),
      centerLng: row.center_lng == null ? null : Number(row.center_lng),
      polygonGeoJson: row.polygon_geojson || null,
      color: row.color || '#22c55e',
      excluded: row.excluded === true,
      courierAdjustment: Number(row.courier_adjustment) || 0,
      active: row.active === true
    })),
    pickupPoints: (pickupPoints || []).map(row => ({
      id: row.id,
      label: row.label,
      neighborhood: row.neighborhood || '',
      address: row.address || '',
      latitude: (row.latitude ?? row.lat) == null ? null : Number(row.latitude ?? row.lat),
      longitude: (row.longitude ?? row.lng) == null ? null : Number(row.longitude ?? row.lng),
      contactPhone: row.contact_phone || '',
      isDefault: row.is_default === true,
      active: row.active === true,
      createdAt: row.created_at || ''
    })),
    locationInventory: mappedLocationInventory,
    transfers: (transfers || []).map(row => ({
      id: row.id, sourceLocationId: row.source_location_id, destinationLocationId: row.destination_location_id,
      status: row.status, totalValue: Number(row.total_value) || 0, note: row.note || '',
      requestedAt: row.requested_at,
      items: (transferItems || []).filter(item => item.transfer_id === row.id).map(item => ({
        sku: item.sku, name: item.product_name, quantity: Number(item.quantity) || 0
      }))
    })),
    upcomingItems: (upcomingItems || []).map(row => ({
      id: row.id, name: row.name, brand: row.brand || '', category: row.category || '',
      mediaType: row.media_type, mediaUrl: row.media_url || '', expectedDate: row.expected_date || '',
      posterUrl: row.poster_url || '',
      destinationLocationId: row.destination_location_id || '', active: row.active === true,
      showInStorefront: row.show_in_storefront === true
    })),
    couriers: (couriers || []).map(row => ({
      id: row.id,
      userId: row.user_id || '',
      name: row.name,
      phone: row.phone || '',
      vehicle: row.vehicle || '',
      availabilityStatus: row.availability_status || 'disponible',
      active: row.active === true
    })),
    suppliers: (suppliers || []).map(row => ({
      id: row.id,
      name: row.name || '',
      contactName: row.contact_name || '',
      phone: row.phone || '',
      email: row.email || '',
      notes: row.notes || '',
      active: row.active === true,
      createdAt: row.created_at
    })),
    ecosystems: (ecosystems || []).map(row => ({
      storeId: row.store_id,
      slug: row.store_slug,
      name: row.store_name,
      sourceStoreId: row.registration_source_store_id || '',
      sourceStoreSlug: row.registration_source_store_slug || '',
      status: row.ecosystem_status,
      plan: row.plan,
      planExpiresAt: row.plan_expires_at || '',
      planStatus: row.plan_status || '',
      requestedPlan: row.requested_plan || '',
      billingCycle: row.billing_cycle || '',
      paymentProvider: row.payment_provider || '',
      paymentReference: row.payment_provider_ref || '',
      wasPro: row.was_pro === true,
      ownerEmail: row.owner_email || '',
      approvedAt: row.approved_at || '',
      memberCount: Number(row.member_count ?? row.active_member_count) || 0,
      createdAt: row.created_at || '',
      parentStoreId: row.parent_store_id || '',
      parentStoreSlug: row.parent_store_slug || '',
      predatesHierarchy: typeof row.predates_hierarchy === 'boolean' ? row.predates_hierarchy : null,
      storeActive: typeof row.is_store_active === 'boolean'
        ? row.is_store_active
        : typeof row.active === 'boolean' ? row.active : null,
      ecosystemStatus: row.ecosystem_status || '',
      activeUntil: row.active_until || ''
    })),
    registeredCompanies: (registeredCompanies || []).map(row => ({
      storeId: row.store_id,
      slug: row.store_slug,
      name: row.store_name || '',
      sourceStoreId: row.registration_source_store_id || '',
      sourceStoreSlug: row.registration_source_store_slug || '',
      ownerEmail: row.owner_email || '',
      status: row.ecosystem_status || '',
      plan: row.plan || 'standard',
      planStatus: row.plan_status || '',
      requestedPlan: row.requested_plan || '',
      billingCycle: row.billing_cycle || '',
      planExpiresAt: row.plan_expires_at || '',
      wasPro: row.was_pro === true,
      reportStatus: reportStatusesError
        ? 'no disponible'
        : (reportStatuses || []).find(report => report.store_id === row.store_id)?.status || '',
      createdAt: row.created_at || ''
    })),
    memberships: (membershipRows || []).map(row => ({
      storeId: row.store_id,
      companyName: row.company_name || '',
      ownerEmail: row.owner_email || '',
      plan: row.plan || 'standard',
      planStatus: row.plan_status || 'standard',
      requestedPlan: row.requested_plan || '',
      billingCycle: row.billing_cycle || '',
      planExpiresAt: row.plan_expires_at || '',
      currentPeriodEnd: row.current_period_end || '',
      subscriptionUpdatedAt: row.subscription_updated_at || '',
      wasPro: row.was_pro === true,
      paymentProvider: row.payment_provider || '',
      paymentReference: row.payment_reference || '',
      paymentStatus: row.payment_status || '',
      voucherStatus: row.voucher_status || '',
      ecosystemStatus: row.ecosystem_status || ''
    })),
    membershipReports: (membershipReports || []).map(row => ({
      id: row.report_id,
      storeId: row.store_id,
      storeSlug: row.store_slug || '',
      companyName: row.company_name || '',
      ownerEmail: row.owner_email || '',
      originStoreSlug: row.origin_store_slug || '',
      requestedAction: row.requested_action || '',
      reason: row.reason || '',
      planStatus: row.plan_status || '',
      billingCycle: row.billing_cycle || '',
      status: row.status || '',
      createdAt: row.created_at || ''
    })),
    membershipEvents: (membershipEvents || []).map(row => ({
      storeId: row.store_id,
      companyName: row.company_name || '',
      ownerEmail: row.owner_email || '',
      eventType: row.event_type || '',
      status: row.status || '',
      billingCycle: row.billing_cycle || '',
      paymentProvider: row.payment_provider || '',
      paymentReference: row.payment_reference || '',
      amountCop: Number(row.amount_cop) || 0,
      occurredAt: row.occurred_at || '',
      actorEmail: row.actor_email || ''
    })),
    proReportStatuses: (reportStatuses || []).map(row => ({
      storeId: row.store_id,
      status: row.status || ''
    })),
    purchaseRelationships: (purchaseRelationships || []).map(row => ({
      id: row.relationship_id,
      buyerStoreId: row.buyer_store_id,
      buyerSlug: row.buyer_slug,
      buyerName: row.buyer_name,
      supplierStoreId: row.supplier_store_id,
      supplierSlug: row.supplier_slug,
      supplierName: row.supplier_name,
      status: row.status,
      createdAt: row.created_at
    })),
    ecosystemNotifications: (ecosystemNotifications || []).map(row => ({
      id: row.id,
      subjectStoreId: row.subject_store_id || '',
      type: row.notification_type,
      payload: row.payload || {},
      readAt: row.read_at || '',
      createdAt: row.created_at
    })),
    expenses: (expenses || []).map(row => ({
      id: row.id,
      category: row.category,
      amount: Number(row.amount) || 0,
      date: row.expense_date,
      method: row.payment_method,
      vendor: row.vendor || '',
      note: row.note || '',
      createdAt: row.created_at
    })),
    purchases: (purchases || []).map(row => ({
      id: row.id,
      sku: row.sku,
      productName: row.product_name,
      supplier: row.supplier || '',
      packLabel: row.pack_label,
      packCount: Number(row.pack_count) || 0,
      unitsPerPack: Number(row.units_per_pack) || 1,
      receivedUnits: Number(row.received_units) || 0,
      totalCost: Number(row.purchase_total) || 0,
      unitCost: Number(row.unit_cost_calculated) || 0,
      locationId: row.location_id || '',
      inventoryImpact: row.inventory_impact === true,
      expenseId: row.expense_id || '',
      createdAt: row.created_at
    })),
    team: (team || []).map(row => ({
      userId: row.user_id,
      email: row.email || '',
      role: row.role,
      createdAt: row.created_at
    })),
    deliveries: (deliveries || []).map(row => ({
      id: row.id,
      trackingCode: row.tracking_code,
      courierId: row.courier_id || '',
      customerName: row.customer_name,
      customerPhone: row.customer_phone || '',
      fulfillmentType: row.fulfillment_type,
      paymentMethod: row.payment_method,
      zoneId: row.zone_id || '',
      estimatedFee: Number(row.estimated_fee) || 0,
      finalFee: row.final_fee == null ? null : Number(row.final_fee),
      settlementStatus: row.settlement_status || 'unsettled',
      settledAt: row.settled_at || '',
      orderTotal: Number(row.order_total) || 0,
      address: row.address || '',
      pickupPointId: row.pickup_point_id || '',
      customerReference: row.customer_reference || '',
      paymentStatus: row.payment_status || (row.payment_method === 'contra_entrega' ? 'cash_on_delivery' : 'pending'),
      customerLat: row.customer_lat == null ? null : Number(row.customer_lat),
      customerLng: row.customer_lng == null ? null : Number(row.customer_lng),
      courierLat: row.courier_lat == null ? null : Number(row.courier_lat),
      courierLng: row.courier_lng == null ? null : Number(row.courier_lng),
      courierUpdatedAt: row.courier_updated_at || '',
      status: row.status,
      notes: row.notes || '',
      createdAt: row.created_at
    })),
    payments: mappedPayments,
    movements: mappedMovements,
    cashSessions: (cashSessions || []).map(row => ({
      id: row.id,
      status: row.status,
      locationId: row.location_id || '',
      openingCash: Number(row.opening_cash) || 0,
      closingCash: row.closing_cash == null ? null : Number(row.closing_cash),
      expectedCash: row.expected_cash == null ? null : Number(row.expected_cash),
      difference: row.difference == null ? null : Number(row.difference),
      reconciliation: cashReconciliationBySession[row.id] || null,
      openedAt: row.opened_at,
      closedAt: row.closed_at
    })),
    cashMovements: (cashMovements || []).map(row => ({
      id: row.id,
      locationId: row.location_id,
      cashSessionId: row.cash_session_id,
      type: row.movement_type,
      amount: Number(row.amount) || 0,
      reason: row.reason || '',
      createdAt: row.created_at
    })),
    locations: (locations || []).map(row => ({
      id: row.id, label: row.label || '', address: row.address || '',
      isDefault: row.is_default === true, active: row.active === true
    })),
    config,
    role: context.membership.role,
    operationalRole: staffProfile?.active === false
      ? ''
      : (staffProfile?.role_key || (['owner', 'admin'].includes(context.membership.role) ? 'admin' : 'cajero')),
    permissions: Array.isArray(staffProfile?.permissions) ? staffProfile.permissions : [],
    crmErrors: {
      memberships: membershipError,
      membershipReports: membershipReportsError,
      membershipEvents: membershipEventsError,
      reportStatuses: reportStatusesError,
      ecosystems: ecosystemError,
      registeredCompanies: registeredCompanyError
    },
    demo: false
  };
}

async function storageUploadError(response, bucket, storeId) {
  const detail = await response.text();
  const policyDenied = response.status === 403 || /row-level security|accessdenied|permission denied/i.test(detail);
  const membershipHint = policyDenied
    ? ' Verifica que la sesión sea válida, que el usuario tenga rol owner/admin/staff en esta tienda y que la ruta comience con el UUID de la tienda.'
    : '';
  throw new Error(`Storage rechazó la carga en ${bucket} (${response.status}) para ${storeId}.${membershipHint}${detail ? ` ${detail}` : ''}`);
}

async function supabaseUploadImage(token, storeId, image) {
  const file = image.file;
  if (!(file instanceof Blob) || !file.type || !file.name) throw new Error('Archivo de medio no válido.');
  const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  const productImageTypes = ['image/jpeg', 'image/png', 'image/webp'];
  const heroTypes = [...imageTypes, 'video/mp4', 'video/webm'];
  const seasonalBannerTypes = [...imageTypes, 'video/mp4', 'video/webm'];
  const allowedTypes = image.kind === 'hero'
    ? heroTypes
    : image.kind === 'season-banner'
    ? seasonalBannerTypes
    : image.kind === 'product'
      ? productImageTypes
      : imageTypes;
  if (!allowedTypes.includes(file.type)) {
    throw new Error(image.kind === 'hero'
      ? 'La portada admite imágenes JPG, PNG, WebP o GIF y videos MP4/WebM.'
      : image.kind === 'season-banner'
        ? 'El banner admite imágenes JPG, PNG, WebP o GIF y videos MP4/WebM.'
      : 'Formato de imagen no permitido.');
  }
  if (['logo', 'texture'].includes(image.kind) && file.type !== 'image/png') {
    throw new Error('El logo y la textura deben ser archivos PNG.');
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(storeId)) {
    throw new Error('No se pudo validar la tienda para subir el medio. Inicia sesión nuevamente.');
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9_.-]/g, '-');
  const registrationAsset = image.kind === 'pro-payment-qr' || image.kind.startsWith('registration-');
  const folder = image.kind === 'logo'
    ? 'logos'
    : image.kind === 'texture'
      ? 'textures'
      : image.kind === 'hero'
        ? 'hero'
        : image.kind === 'season-banner'
          ? 'season-banner'
          : image.kind === 'season-side'
            ? 'season-side'
            : registrationAsset
              ? 'registration'
            : 'products';
  const path = `${storeId}/${folder}/${Date.now()}-${safeName}`;
  const bucket = registrationAsset || ['hero', 'season-banner', 'season-side'].includes(image.kind)
    ? 'store-media'
    : 'product-images';
  const response = await fetch(`${SUPABASE_CONFIG.url}/storage/v1/object/${bucket}/${path}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': file.type,
      'x-upsert': 'false'
    },
    body: file
  });
  if (!response.ok) await storageUploadError(response, bucket, storeId);
  return { imageUrl: `${SUPABASE_CONFIG.url}/storage/v1/object/public/${bucket}/${path}` };
}

async function supabaseUploadPromotionMedia(token, storeId, media) {
  const file = media.file;
  const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  const videoTypes = ['video/mp4', 'video/webm'];
  const allowed = media.mediaType === 'video' ? videoTypes : imageTypes;
  if (!(file instanceof Blob) || !file.type || !file.name || !allowed.includes(file.type)) {
    throw new Error(media.mediaType === 'video'
      ? 'Para promocionar videos sube MP4/WebM o pega un enlace HTTPS de video válido.'
      : 'Solo se pueden subir imágenes JPG, PNG, WebP o GIF.');
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(storeId)) {
    throw new Error('No se pudo validar la tienda para subir la promoción. Inicia sesión nuevamente.');
  }
  const safeName = file.name.replace(/[^a-zA-Z0-9_.-]/g, '-');
  const path = `${storeId}/promotions/${Date.now()}-${safeName}`;
  const response = await fetch(`${SUPABASE_CONFIG.url}/storage/v1/object/store-media/${path}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': file.type,
      'x-upsert': 'false'
    },
    body: file
  });
  if (!response.ok) await storageUploadError(response, 'store-media', storeId);
  return { mediaUrl: `${SUPABASE_CONFIG.url}/storage/v1/object/public/store-media/${path}` };
}

async function supabasePostAction(payload) {
  if (payload.action === 'configureStorePayment' || payload.action === 'storePaymentConfigurationStatus') {
    if (!payload.token) throw new Error('Inicia sesión como administrador de la tienda para configurar pagos.');
    const response = await fetch(`${SUPABASE_CONFIG.url}/functions/v1/configure-store-payment`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_CONFIG.anonKey,
        Authorization: `Bearer ${payload.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload.action === 'configureStorePayment'
        ? {
            action: 'save',
            storeId: payload.storeId,
            publicKey: payload.publicKey,
            integritySecret: payload.integritySecret,
            webhookSecret: payload.webhookSecret
          }
        : { action: 'status', storeId: payload.storeId })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'No se pudo configurar la pasarela de esta tienda.');
    return data;
  }
  if (payload.action === 'createStoreWompiCheckout') {
    if (!payload.token) throw new Error('Inicia sesión para pagar este pedido.');
    const response = await fetch(`${SUPABASE_CONFIG.url}/functions/v1/create-store-wompi-checkout`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_CONFIG.anonKey,
        Authorization: `Bearer ${payload.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        trackingCode: payload.trackingCode,
        redirectUrl: payload.redirectUrl
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'No se pudo abrir el checkout Wompi de esta tienda.');
    return data;
  }
  if (payload.action === 'createWompiCheckout') {
    const headers = {
      apikey: SUPABASE_CONFIG.anonKey,
      'Content-Type': 'application/json'
    };
    if (payload.token) headers.Authorization = `Bearer ${payload.token}`;
    const response = await fetch(`${SUPABASE_CONFIG.url}/functions/v1/create-wompi-checkout`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        storeSlug: payload.storeSlug,
        billingCycle: payload.billingCycle,
        redirectUrl: payload.redirectUrl
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'No se pudo iniciar el pago con Wompi.');
    return data;
  }
  if (payload.action === 'wompiConfigurationStatus') {
    if (!payload.token) throw new Error('Inicia sesión con la cuenta maestra para consultar Wompi.');
    const response = await fetch(`${SUPABASE_CONFIG.url}/functions/v1/wompi-configuration-status`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_CONFIG.anonKey,
        Authorization: `Bearer ${payload.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'No se pudo validar la configuración de Wompi.');
    return data;
  }
  if (payload.action === 'resolveAccountContext') {
    if (!payload.token) throw new Error('Inicia sesión para continuar.');
    const { context, user } = await supabaseResolvedAccount(payload.token);
    const subscription = await supabaseAccountSubscriptionState(payload.token, context);
    return {
      accountType: context.account_type,
      isRoot: context.isRoot === true,
      storeId: context.active_store_id || '',
      storeSlug: context.active_store_slug || '',
      email: user.email || '',
      ...subscription
    };
  }

  if (payload.action === 'orderAccess') {
    if (!payload.token) return { allowed: false, authenticated: false, isRoot: false, buyerStoreId: '' };
    await supabaseUser(payload.token);
    const contexts = await supabaseRequest('rpc/resolve_user_context', {
      method: 'POST',
      token: payload.token,
      body: {}
    });
    const context = Array.isArray(contexts) ? contexts[0] : contexts;
    if (!context) throw new Error('No se pudo resolver el contexto de la cuenta.');
    if (context.isRoot === true) return { allowed: false, authenticated: true, isRoot: true, buyerStoreId: '' };
    const saleType = payload.saleType === 'Mayorista' ? 'Mayorista' : 'Detal';
    const result = await supabaseRequest('rpc/can_place_order', {
      method: 'POST',
      token: payload.token,
      body: {
        p_store_slug: String(payload.storeSlug || publicTenantSlug()).trim().toLowerCase(),
        p_sale_type: saleType,
        p_buyer_store_id: saleType === 'Mayorista' ? context.active_store_id : null
      }
    });
    return {
      allowed: result === true || result?.[0] === true || result?.can_place_order === true,
      authenticated: true,
      isRoot: false,
      buyerStoreId: context.account_type === 'business' ? context.active_store_id || '' : ''
    };
  }

  if (payload.action === 'setEcosystemStatus') {
    if (!payload.token) throw new Error('Inicia sesión para continuar.');
    await supabaseRequest('rpc/set_store_ecosystem_status', {
      method: 'POST',
      token: payload.token,
      body: {
        p_store_id: payload.storeId,
        p_status: payload.status,
        p_reason: String(payload.reason || '').slice(0, 1000)
      }
    });
    return { updated: true };
  }
  if (payload.action === 'reportProAccount') {
    if (!payload.token) throw new Error('Inicia sesión para reportar a la cuenta padre.');
    const rows = await supabaseRequest('rpc/submit_store_pro_report', {
      method: 'POST',
      token: payload.token,
      body: {
        p_store_id: payload.storeId,
        p_requested_action: payload.requestedAction,
        p_reason: payload.reason
      }
    });
    const report = Array.isArray(rows) ? rows[0] : rows;
    if (!report?.report_id || !report?.status) throw new Error('Supabase no confirmó el reporte a la cuenta padre.');
    return { submitted: true, status: report.status };
  }

  if (payload.action === 'setPurchaseRelationshipStatus') {
    if (!payload.token) throw new Error('Inicia sesión para continuar.');
    await supabaseRequest('rpc/set_purchase_relationship_status', {
      method: 'POST',
      token: payload.token,
      body: {
        p_relationship_id: payload.relationshipId,
        p_status: payload.status
      }
    });
    return { updated: true };
  }

  if (payload.action === 'markEcosystemNotificationRead') {
    if (!payload.token) throw new Error('Inicia sesión para continuar.');
    const context = await supabaseStoreContext(payload.token);
    const rows = await supabaseRequest(
      `ecosystem_notifications?recipient_store_id=eq.${context.store.id}&id=eq.${encodeURIComponent(payload.id)}&select=id`,
      {
        method: 'PATCH',
        token: payload.token,
        headersExtra: { Prefer: 'return=representation' },
        body: { read_at: new Date().toISOString() }
      }
    );
    if (!rows?.length) throw new Error('No se pudo actualizar el aviso del ecosistema.');
    return { updated: true };
  }

  if (payload.action === 'requestPurchaseRelationship') {
    if (!payload.token) throw new Error('Inicia sesión con tu cuenta de Negocio.');
    const result = await supabaseRequest('rpc/request_purchase_relationship', {
      method: 'POST',
      token: payload.token,
      body: { p_supplier_slug: String(payload.supplierSlug || '').trim().toLowerCase() }
    });
    return { relationshipId: Array.isArray(result) ? result[0] : result };
  }

  if (payload.action === 'submitQuote') {
    const items = Array.isArray(payload.items) ? payload.items.map(item => ({
      sku: String(item.sku || '').trim(),
      variant: String(item.variant || 'Estándar').trim(),
      quantity: Number(item.quantity),
      units_per_pack: Number(item.unitsPerPack) || 1,
      promo_id: item.promoId || null,
      promo_tier_index: item.promoTierIndex == null ? null : Number(item.promoTierIndex)
    })) : [];
    const response = await supabaseRequest('rpc/submit_store_quote', {
      method: 'POST',
      token: payload.token,
      body: {
        p_store_slug: String(payload.storeSlug || publicTenantSlug()).trim().toLowerCase(),
        p_customer_name: String(payload.customerName || '').trim() || null,
        p_customer_phone: String(payload.customerPhone || '').replace(/\D/g, '') || null,
        p_sale_type: payload.saleType,
        p_items: items,
        p_reference: String(payload.reference || '')
      }
    });
    const quote = Array.isArray(response) ? response[0] : response;
    if (!quote?.quote_number) throw new Error('No se recibió la cotización confirmada por la tienda.');
    return quote;
  }

  if (payload.action === 'createDelivery') {
    const items = Array.isArray(payload.items) ? payload.items.map(item => ({
      sku: String(item.sku || '').trim(),
      variant: String(item.variant || 'Estándar').trim(),
      quantity: Number(item.quantity),
      units_per_pack: Number(item.unitsPerPack) || 1,
      promo_id: item.promoId || null,
      promo_tier_index: item.promoTierIndex == null ? null : Number(item.promoTierIndex)
    })) : [];
    const response = await supabaseRequest('rpc/create_public_delivery_v3', {
      method: 'POST',
      token: payload.token,
      body: {
        p_store_slug: String(payload.storeSlug || publicTenantSlug()).trim().toLowerCase(),
        p_customer_name: String(payload.customerName || '').trim() || null,
        p_customer_phone: String(payload.customerPhone || '').replace(/\D/g, '') || null,
        p_sale_type: payload.saleType,
        p_items: items,
        p_fulfillment_type: payload.fulfillmentType,
        p_payment_method: payload.paymentMethod,
        p_zone_id: payload.zoneId || null,
        p_address: String(payload.address || ''),
        p_customer_lat: payload.customerLat == null ? null : Number(payload.customerLat),
        p_customer_lng: payload.customerLng == null ? null : Number(payload.customerLng),
        p_notes: String(payload.notes || ''),
        p_pickup_point_id: payload.pickupPointId || null,
        p_customer_location_mode: String(payload.customerLocationMode || 'manual'),
        p_customer_reference: String(payload.customerReference || '')
      }
    });
    const delivery = Array.isArray(response) ? response[0] : response;
    if (!delivery?.tracking_code) throw new Error('No se recibió la confirmación de la entrega.');
    return delivery;
  }

  if (payload.action === 'requestPasswordReset') {
    const email = String(payload.email || '').trim().toLowerCase();
    if (!email.includes('@')) throw new Error('Ingresa un correo válido.');
    const redirectTo = new URL(payload.redirectTo || location.pathname, location.origin).href;
    await supabaseAuth(`recover?redirect_to=${encodeURIComponent(redirectTo)}`, { email });
    return { requested: true };
  }

  if (payload.action === 'resendConfirmation') {
    const email = String(payload.email || '').trim().toLowerCase();
    if (!email.includes('@')) throw new Error('Ingresa un correo válido.');
    const response = await fetch(`${SUPABASE_CONFIG.url}/auth/v1/resend`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_CONFIG.anonKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ type: 'signup', email })
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error_description || detail.msg || 'No se pudo reenviar la confirmación.');
    }
    return { resent: true };
  }

  if (payload.action === 'updatePassword') {
    if (String(payload.password || '').length < 12) {
      throw new Error('La contraseña debe tener al menos 12 caracteres.');
    }
    if (!payload.token) throw new Error('El enlace de recuperación venció. Solicita uno nuevo.');
    await supabaseUpdatePassword(payload.token, payload.password);
    return { updated: true };
  }

  if (payload.action === 'login') {
    const session = await supabaseAuth('token?grant_type=password', {
      email: payload.email,
      password: payload.password
    });
    if (!session.access_token) throw new Error('Correo o contraseña incorrectos.');
    const { context } = await supabaseResolvedAccount(session.access_token);
    if (context.account_type === 'business') {
      const subscription = await supabaseAccountSubscriptionState(session.access_token, context);
      return {
        token: session.access_token,
        refreshToken: session.refresh_token || '',
        email: session.user?.email || payload.email,
        accountType: 'business',
        isRoot: context.isRoot === true,
        storeSlug: context.active_store_slug || '',
        ...subscription
      };
    }
    const storeSlug = String(payload.storeSlug || '').trim().toLowerCase();
    if (!storeSlug) {
      return { token: session.access_token, accountType: 'person', email: session.user?.email || payload.email };
    }
    const rows = await supabaseRequest('rpc/get_customer_account', {
      method: 'POST',
      token: session.access_token,
      body: { p_store_slug: storeSlug }
    });
    const profile = Array.isArray(rows) ? rows[0] : rows;
    if (!profile?.display_name) throw new Error('Esta cuenta de Cliente no está vinculada a esta tienda.');
    return {
      token: session.access_token,
      accountType: 'person',
      email: session.user?.email || payload.email,
      storeSlug: profile.store_slug || storeSlug,
      profile: { name: profile.display_name, phone: profile.phone || '' }
    };
  }

  if (payload.action === 'registerCustomer') {
    const email = String(payload.email || '').trim().toLowerCase();
    const password = String(payload.password || '');
    const name = String(payload.name || '').trim();
    const phone = String(payload.phone || '').trim();
    const storeSlug = String(payload.storeSlug || publicTenantSlug()).trim().toLowerCase();
    const address = String(payload.address || '').trim();
    if (!email.includes('@') || password.length < 12 || !name) {
      throw new Error('Ingresa nombre, correo válido y contraseña de al menos 12 caracteres.');
    }
    if (email === 'nicotheworldoficial@gmail.com') {
      throw new Error('La cuenta maestra debe registrarse desde el acceso de Negocios.');
    }
    if (payload.consentAccepted !== true) throw new Error('Acepta términos y aviso de privacidad para continuar.');
    const consent = await signupConsent('person');
    let session;
    try {
      session = await supabaseAuth('signup', {
        email,
        password,
        data: {
          account_type: 'person',
          store_slug: storeSlug,
          full_name: name,
          phone,
          address,
          ...consent
        }
      });
    } catch (error) {
      if (/already registered|already exists/i.test(error.message)) {
        throw new Error('Ese correo ya tiene cuenta. Inicia sesión con el acceso de Personas.');
      }
      throw error;
    }
    if (!session.access_token) return { confirmationRequired: true };
    let rows;
    try {
      rows = await supabaseRequest('rpc/register_customer_account', {
        method: 'POST',
        token: session.access_token,
        body: { p_store_slug: storeSlug, p_name: name, p_phone: phone, p_address: address }
      });
    } catch (error) {
      if (!isMissingFunctionError(error, 'register_customer_account')) throw error;
      rows = await supabaseRequest('rpc/register_customer_account', {
        method: 'POST',
        token: session.access_token,
        body: { p_store_slug: storeSlug, p_name: name, p_phone: phone }
      });
    }
    const profile = Array.isArray(rows) ? rows[0] : rows;
    if (!profile?.display_name) throw new Error('La cuenta se creó, pero no se confirmó el perfil de cliente.');
    return { token: session.access_token, refreshToken: session.refresh_token || '', profile: { name: profile.display_name, phone: profile.phone || '' } };
  }

  if (payload.action === 'customerLogin') {
    const session = await supabaseAuth('token?grant_type=password', {
      email: String(payload.email || '').trim().toLowerCase(),
      password: payload.password
    });
    if (!session.access_token) throw new Error('Correo o contraseña incorrectos.');
    const rows = await supabaseRequest('rpc/get_customer_account', {
      method: 'POST',
      token: session.access_token,
      body: { p_store_slug: String(payload.storeSlug || publicTenantSlug()).trim().toLowerCase() }
    });
    const profile = Array.isArray(rows) ? rows[0] : rows;
    if (!profile?.display_name) throw new Error('Esta cuenta no tiene perfil de Persona para esta tienda.');
    return { token: session.access_token, refreshToken: session.refresh_token || '', profile: { name: profile.display_name, phone: profile.phone || '' } };
  }

  if (payload.action === 'customerSession') {
    if (!payload.token) throw new Error('La sesión de cliente venció.');
    const rows = await supabaseRequest('rpc/get_customer_account', {
      method: 'POST',
      token: payload.token,
      body: { p_store_slug: String(payload.storeSlug || publicTenantSlug()).trim().toLowerCase() }
    });
    const profile = Array.isArray(rows) ? rows[0] : rows;
    if (!profile?.display_name) throw new Error('No existe un perfil de cliente para esta tienda.');
    return { profile: { name: profile.display_name, phone: profile.phone || '' } };
  }

  if (payload.action === 'onboard') {
    const config = payload.config || {};
    if (!String(config.adminEmail || '').includes('@') || String(config.password || '').length < 12) {
      throw new Error('Ingresa un correo válido y una contraseña de al menos 12 caracteres.');
    }
    if (config.consentAccepted !== true) throw new Error('Acepta términos y aviso de privacidad para crear el negocio.');
    if (String(config.whatsapp || '').replace(/\D/g, '').length < 7) {
      throw new Error('WhatsApp es obligatorio para registrar un negocio.');
    }
    const consent = await signupConsent('business');
    const parentStoreSlug = String(config.parentStoreSlug || '').trim().toLowerCase();
    if (parentStoreSlug) {
      const parentStore = await supabaseRequest('rpc/resolve_public_store_context', {
        method: 'POST',
        body: { p_store_slug: parentStoreSlug }
      });
      if (!(Array.isArray(parentStore) ? parentStore[0] : parentStore)) {
        throw new Error('El ecosistema indicado no existe o no está activo.');
      }
    }
    let session;
    try {
      session = await supabaseAuth('signup', {
        email: config.adminEmail,
        password: config.password,
        data: {
          account_type: 'business',
          store_name: config.storeName || 'Mi tienda',
          full_name: config.storeName || 'Mi tienda',
          whatsapp: String(config.whatsapp || '').replace(/\D/g, ''),
          tax_id_type: String(config.taxIdType || ''),
          tax_id: String(config.taxId || '').trim(),
          main_address: String(config.mainAddress || '').trim(),
          requested_plan: String(config.requestedPlan || 'standard'),
          billing_cycle: config.billingCycle === 'annual' ? 'annual' : 'monthly',
          payment_method: config.paymentMethod === 'manual_qr' ? 'manual_qr' : 'virtual',
          payment_reference: String(config.paymentReference || '').trim().slice(0, 255),
          parent_store_slug: parentStoreSlug,
          ...consent
        }
      });
    } catch (error) {
      if (/already registered|already exists/i.test(error.message)) {
        throw new Error('Ese correo ya tiene una cuenta. Usa «Ya tengo una cuenta · Iniciar sesión» o restablece la contraseña.');
      }
      throw error;
    }
    if (!session.access_token) {
      const storeSlug = `store-${session.user?.id ? session.user.id.replace(/-/g,'').slice(0,8) : crypto.randomUUID().replace(/-/g,'').slice(0,8)}`;
      return {
        confirmationRequired: true,
        pending: true,
        accountType: 'business',
        storeSlug,
        storeId: ''
      };
    }
    const context = await supabaseStoreContext(session.access_token);
    const isMasterAccount = String(config.adminEmail || '').trim().toLowerCase() === 'nicotheworldoficial@gmail.com';
    const logoUrl = config.logoImage
      ? (await supabaseUploadImage(session.access_token, context.store.id, config.logoImage)).imageUrl
      : (normalizePublicImageUrl(config.logo) || null);
    const businessStoreBody = {
        name: isMasterAccount ? context.store.name : config.storeName || 'Mi tienda',
        brand_initials: config.initials || 'NTW',
        whatsapp: String(config.whatsapp || '').replace(/\D/g, ''),
        tax_id_type: String(config.taxIdType || ''),
        tax_id: String(config.taxId || '').trim(),
        main_address: String(config.mainAddress || '').trim(),
        currency: config.currency || 'COP',
        logo_url: logoUrl,
        theme: serializeStoreTheme(config.theme, config.seasonalMode, config.seasonalPresentation),
        catalog_layout: config.catalogLayout || 'tarjetas-ntw',
        store_layout: config.storeLayout || 'cards',
        banner_title: config.bannerTitle || 'Tu tienda, a tu estilo.',
        banner_subtitle: config.bannerSubtitle || 'Productos seleccionados, precios claros y disponibilidad actualizada.',
        require_customer_details: config.requireCustomerDetails === true,
        brand_heading_font: config.headingFont === 'rounded' ? 'rounded' : 'sans',
        brand_texture_url: config.textureUrl || null,
        instagram_url: config.instagramUrl || null,
        tiktok_url: config.tiktokUrl || null,
        facebook_url: config.facebookUrl || null,
        youtube_url: config.youtubeUrl || null,
        primary_color: config.primaryColor || '#111310',
        accent_color: config.accentColor || '#c8f169',
        footer: config.footer || '',
        payment_provider: config.paymentProvider || 'manual',
        public_payment_link: normalizePublicLink(config.paymentLink) || null,
        payment_config: {
          account: config.paymentAccount || '',
          instructions: config.paymentInstructions || '',
          receipt_whatsapp: config.paymentReceiptWhatsapp !== false,
          qr_image_url: normalizePublicImageUrl(config.paymentQrUrl) || '',
          manual_enabled: config.paymentManualEnabled !== false,
          online_fee_percent: Number(config.paymentFeePercent) || 0,
          online_fee_fixed_cop: Number(config.paymentFeeFixedCop) || 0
        },
        onboarding_complete: true
      };
    let updatedStores;
    try {
      updatedStores = await supabaseRequest(`stores?id=eq.${context.store.id}&select=id`, {
        method: 'PATCH',
        token: session.access_token,
        headersExtra: { Prefer: 'return=representation' },
        body: businessStoreBody
      });
    } catch (error) {
      if (!isMissingColumnError(error, 'tax_id_type')
        && !isMissingColumnError(error, 'tax_id')
        && !isMissingColumnError(error, 'main_address')) throw error;
      delete businessStoreBody.tax_id_type;
      delete businessStoreBody.tax_id;
      delete businessStoreBody.main_address;
      updatedStores = await supabaseRequest(`stores?id=eq.${context.store.id}&select=id`, {
        method: 'PATCH',
        token: session.access_token,
        headersExtra: { Prefer: 'return=representation' },
        body: businessStoreBody
      });
    }
    if (updatedStores?.length !== 1) {
      throw new Error('La cuenta se creó, pero Supabase no confirmó la configuración. Revisa el rol de propietario y las migraciones aplicadas.');
    }
    return {
      configured: true,
      token: session.access_token,
      refreshToken: session.refresh_token || '',
      storeId: context.store.id,
      storeSlug: context.store.slug,
      ecosystemStatus: context.store.ecosystem_status || '',
      requestedPlan: context.store.requested_plan || '',
      planStatus: context.store.plan_status || ''
    };
  }

  if (payload.action === 'logout') {
    await fetch(`${SUPABASE_CONFIG.url}/auth/v1/logout`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_CONFIG.anonKey,
        Authorization: `Bearer ${payload.token}`
      }
    }).catch(() => {});
    return { loggedOut: true };
  }

  const context = await supabaseStoreContext(payload.token);
  const storeId = context.store.id;
  switch (payload.action) {
    case 'setMembershipStatus': {
      if (!context.isRoot || String(context.user.email || '').trim().toLowerCase() !== 'nicotheworldoficial@gmail.com') {
        throw new Error('Solo la cuenta padre puede cambiar membresías.');
      }
      const rows = await supabaseRequest('rpc/set_master_membership_status', {
        method: 'POST',
        token: payload.token,
        body: { p_store_id: payload.storeId, p_active: payload.active === true }
      });
      if (!Array.isArray(rows) || rows.length !== 1) throw new Error('No se pudo actualizar la membresía.');
      return { updated: true, membership: rows[0] };
    }
    case 'startProMembershipRequest': {
      if (context.isRoot || String(context.user.email || '').trim().toLowerCase() === 'nicotheworldoficial@gmail.com') {
        throw new Error('La cuenta padre no solicita una membresía Pro para sí misma.');
      }
      const rows = await supabaseRequest('rpc/start_store_pro_membership_request', {
        method: 'POST',
        token: payload.token,
        body: {
          p_billing_cycle: payload.billingCycle,
          p_payment_provider: payload.paymentProvider,
          p_payment_reference: payload.paymentReference || ''
        }
      });
      const request = Array.isArray(rows) ? rows[0] : rows;
      if (!request?.store_id || !request?.plan_status) throw new Error('Supabase no confirmó la solicitud de membresía Pro.');
      return {
        storeId: request.store_id,
        planStatus: request.plan_status,
        paymentProvider: request.payment_provider,
        billingCycle: request.billing_cycle
      };
    }
    case 'setProReportStatus': {
      if (!context.isRoot || String(context.user.email || '').trim().toLowerCase() !== 'nicotheworldoficial@gmail.com') {
        throw new Error('Solo la cuenta padre puede gestionar reportes Pro.');
      }
      const rows = await supabaseRequest('rpc/set_master_pro_report_status', {
        method: 'POST',
        token: payload.token,
        body: {
          p_report_id: payload.reportId,
          p_status: payload.status,
          p_resolution_note: payload.resolutionNote || ''
        }
      });
      const report = Array.isArray(rows) ? rows[0] : rows;
      if (!report?.report_id || !report?.status) throw new Error('Supabase no confirmó el cambio de estado del reporte.');
      return { updated: true, status: report.status };
    }
    case 'reviewRegistrationVoucher': {
      if (!context.isRoot || String(context.user.email || '').trim().toLowerCase() !== 'nicotheworldoficial@gmail.com') {
        throw new Error('Solo la cuenta padre puede revisar comprobantes de registro.');
      }
      const rows = await supabaseRequest('rpc/review_subscription_registration_voucher', {
        method: 'POST',
        token: payload.token,
        body: { p_voucher_id: payload.voucherId, p_status: payload.status }
      });
      const voucher = Array.isArray(rows) ? rows[0] : rows;
      if (!voucher?.voucher_id) throw new Error('Supabase no confirmó la revisión del comprobante.');
      return { updated: true, voucherId: voucher.voucher_id, status: voucher.status };
    }
    case 'getRegistrationVouchers': {
      if (!context.isRoot || String(context.user.email || '').trim().toLowerCase() !== 'nicotheworldoficial@gmail.com') {
        throw new Error('Solo la cuenta padre puede consultar comprobantes de registro.');
      }
      const rows = await supabaseRequest('subscription_registration_vouchers?select=*&order=created_at.desc', {
        token: payload.token
      });
      const vouchers = await Promise.all((rows || []).map(async row => {
        let url = '';
        try {
          const response = await fetch(
            `${SUPABASE_CONFIG.url}/storage/v1/object/sign/subscription-registration-vouchers/${row.storage_path}`,
            {
              method: 'POST',
              headers: {
                apikey: SUPABASE_CONFIG.anonKey,
                Authorization: `Bearer ${payload.token}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({ expiresIn: 3600 })
            }
          );
          const data = await response.json().catch(() => ({}));
          url = data.signedURL || data.signed_url || '';
        } catch {}
        return {
          id: row.id,
          storeId: row.store_id,
          storagePath: row.storage_path,
          originalName: row.original_name || '',
          mimeType: row.mime_type || '',
          reference: row.reference || '',
          status: row.status || 'pending_approval',
          url,
          createdAt: row.created_at || ''
        };
      }));
      return { vouchers };
    }
    case 'saveSupplier': {
      const supplier = payload.supplier || {};
      const row = {
        store_id: storeId,
        name: String(supplier.name || '').trim(),
        contact_name: String(supplier.contactName || '').trim(),
        phone: String(supplier.phone || '').trim(),
        email: String(supplier.email || '').trim(),
        notes: String(supplier.notes || '').trim(),
        active: supplier.active !== false,
        updated_at: new Date().toISOString()
      };
      const rows = supplier.id
        ? await supabaseRequest(`store_suppliers?store_id=eq.${storeId}&id=eq.${encodeURIComponent(supplier.id)}&select=*`, {
          method: 'PATCH',
          token: payload.token,
          headersExtra: { Prefer: 'return=representation' },
          body: row
        })
        : await supabaseRequest('store_suppliers?select=*', {
          method: 'POST',
          token: payload.token,
          headersExtra: { Prefer: 'return=representation' },
          body: [row]
        });
      if (!rows?.length) throw new Error('Supabase no confirmó el guardado del proveedor.');
      return { supplier: rows[0] };
    }
    case 'deleteSupplier':
      await supabaseRequest(`store_suppliers?store_id=eq.${storeId}&id=eq.${encodeURIComponent(payload.id)}`, {
        method: 'DELETE',
        token: payload.token,
        headersExtra: { Prefer: 'return=minimal' }
      });
      return { deleted: true };
    case 'saveProduct': {
      const product = payload.product || {};
      const row = {
        store_id: storeId,
        sku: product.sku,
        name: product.name,
        brand: product.brand || '',
        category: product.category || '',
        variants: product.variants || '',
        description: serializeProductMedia(product.description, product.video),
        barcode: product.barcode || null,
        puffs: Number(product.puffs) || null,
        abv_or_volume: product.abvOrVolume || '',
        warranty_months: Number(product.warrantyMonths) || 0,
        warranty_notes: product.warrantyNotes || '',
        serial_or_imei: product.serialOrImei || '',
        lot_code: product.lotCode || '',
        supplier_cost: Number(product.cost) || 0,
        wholesale_price: Number(product.wholesale) || 0,
        retail_price: Number(product.retail) || 0,
        suggested_resale_price: Number(product.resale) || 0,
        case_price_10: Number(product.casePrice10) || 0,
        case_price_15: Number(product.casePrice15) || 0,
        case_price_100: Number(product.casePrice100) || 0,
        stock: Number(product.stock) || 0,
        min_stock: Number(product.minStock) || 0,
        image_url: product.image || null,
        status: product.status || 'Activo'
      };
      const rows = await supabaseRequest('products?on_conflict=store_id,sku&select=*', {
        method: 'POST',
        token: payload.token,
        headersExtra: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: [row]
      });
      return { product: rows?.[0] || row };
    }
    case 'setStatus':
      await supabaseRequest(`products?store_id=eq.${storeId}&sku=eq.${encodeURIComponent(payload.sku)}`, {
        method: 'PATCH',
        token: payload.token,
        headersExtra: { Prefer: 'return=minimal' },
        body: { status: payload.status }
      });
      return { sku: payload.sku, status: payload.status };
    case 'deleteProduct':
      await supabaseRequest(`products?store_id=eq.${storeId}&sku=eq.${encodeURIComponent(payload.sku)}`, {
        method: 'DELETE',
        token: payload.token,
        headersExtra: { Prefer: 'return=minimal' }
      });
      return { sku: payload.sku };
    case 'uploadImage': {
      const image = payload.image || {};
      return supabaseUploadImage(payload.token, storeId, image);
    }
    case 'uploadPromotionMedia':
      return supabaseUploadPromotionMedia(payload.token, storeId, payload.media || {});
    case 'savePromotion': {
      const promotion = payload.promotion || {};
      const mediaType = String(promotion.mediaType || '');
      if (!['image', 'video'].includes(mediaType)) throw new Error('Selecciona un tipo de medio válido para la promoción.');
      const mediaUrl = normalizePromotionMediaUrl(promotion.mediaUrl, mediaType);
      if (!mediaUrl) throw new Error('La promoción requiere un medio HTTPS válido.');
      const row = {
        store_id: storeId,
        product_id: promotion.productId || null,
        title: String(promotion.title || '').trim(),
        media_type: mediaType,
        media_url: mediaUrl,
        price_tiers: Array.isArray(promotion.priceTiers) ? promotion.priceTiers : [],
        promo_tag: String(promotion.promoTag || '').trim(),
        promo_variant: String(promotion.promoVariant || '').trim(),
        whatsapp_copy: String(promotion.whatsappCopy || '').trim(),
        active: promotion.active === true,
        starts_at: promotion.startsAt || null,
        ends_at: promotion.endsAt || null,
        sort_order: Number(promotion.sortOrder) || 0,
        updated_at: new Date().toISOString()
      };
      const rows = promotion.id
        ? await supabaseRequest(`store_promotions?store_id=eq.${storeId}&id=eq.${encodeURIComponent(promotion.id)}&select=*`, {
          method: 'PATCH', token: payload.token,
          headersExtra: { Prefer: 'return=representation' }, body: row
        })
        : await supabaseRequest('store_promotions?select=*', {
          method: 'POST', token: payload.token,
          headersExtra: { Prefer: 'return=representation' }, body: [row]
        });
      if (!rows?.length) throw new Error('Supabase no confirmó el guardado de la promoción.');
      return { promotion: rows[0] };
    }
    case 'saveCommercialModes': {
      const settings = payload.settings || {};
      const rows = await supabaseRequest('rpc/save_store_commercial_modes', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_slug: context.store.slug,
          p_allow_retail_sales: settings.allowRetailSales === true,
          p_allow_wholesale_boxes: settings.allowWholesaleBoxes === true,
          p_show_wholesale_in_storefront: settings.showWholesaleInStorefront === true
        }
      });
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (!row) throw new Error('Supabase no confirmó el guardado de las modalidades comerciales.');
      return { settings: row };
    }
    case 'recordStorePurchase': {
      const purchase = payload.purchase || {};
      const rows = await supabaseRequest('rpc/record_store_purchase', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_slug: context.store.slug,
          p_sku: String(purchase.sku || '').trim(),
          p_pack_count: Number(purchase.packCount),
          p_units_per_pack: Number(purchase.unitsPerPack),
          p_total_cost: Number(purchase.totalCost),
          p_affect_stock: purchase.affectStock === true,
          p_record_expense: purchase.recordExpense === true,
          p_cash_outflow: purchase.cashOutflow === true,
          p_cash_session_id: purchase.cashSessionId || null,
          p_supplier: String(purchase.supplier || '').trim(),
          p_payment_method: String(purchase.paymentMethod || 'Transferencia'),
          p_location_id: purchase.locationId || null
        }
      });
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (!row?.id) throw new Error('Supabase no confirmó el registro de la compra.');
      return { purchase: row };
    }
    case 'recordStorePurchaseBatch': {
      const receipt = payload.receipt || {};
      const row = await supabaseRequest('rpc/record_store_purchase_batch', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_slug: context.store.slug,
          p_location_id: receipt.locationId,
          p_items: Array.isArray(receipt.items) ? receipt.items : [],
          p_supplier: String(receipt.supplier || '').trim(),
          p_payment_method: String(receipt.paymentMethod || 'Transferencia'),
          p_affect_stock: receipt.affectStock !== false,
          p_record_expense: receipt.recordExpense === true,
          p_cash_outflow: receipt.cashOutflow === true,
          p_cash_session_id: receipt.cashSessionId || null,
          p_idempotency_key: String(receipt.idempotencyKey || '').trim()
        }
      });
      const result = Array.isArray(row) ? row[0] : row;
      if (!result?.receipt_id) throw new Error('Supabase no confirmó la recepción por lote.');
      return { receipt: result };
    }
    case 'deletePromotion': {
      await supabaseRequest(`store_promotions?store_id=eq.${storeId}&id=eq.${encodeURIComponent(payload.id)}`, {
        method: 'DELETE', token: payload.token,
        headersExtra: { Prefer: 'return=minimal' }
      });
      return { deleted: true };
    }
    case 'updateQuote': {
      const updates = {};
      if (payload.status) updates.status = payload.status;
      if (payload.notes !== undefined) updates.notes = String(payload.notes || '').trim();
      const rows = await supabaseRequest(`store_quotes?store_id=eq.${storeId}&id=eq.${encodeURIComponent(payload.id)}&select=id,status,notes`, {
        method: 'PATCH', token: payload.token,
        headersExtra: { Prefer: 'return=representation' }, body: updates
      });
      if (!rows?.length) throw new Error('No se pudo actualizar la cotización.');
      return { quote: rows[0] };
    }
    case 'updateLeadNotes': {
      const rows = await supabaseRequest(`store_leads?store_id=eq.${storeId}&id=eq.${encodeURIComponent(payload.id)}&select=id,notes`, {
        method: 'PATCH', token: payload.token,
        headersExtra: { Prefer: 'return=representation' },
        body: { notes: String(payload.notes || '').trim() }
      });
      if (!rows?.length) throw new Error('No se pudo actualizar la nota del contacto.');
      return { lead: rows[0] };
    }
    case 'saveDeliveryZone': {
      const zone = payload.zone || {};
      const row = {
        store_id: storeId,
        name: String(zone.name || '').trim(),
        reference_price: Number(zone.referencePrice) || 0,
        included_distance_km: Number(zone.includedDistanceKm) || 0,
        distance_rate_per_km: Number(zone.distanceRatePerKm) || 0,
        coverage_type: ['distance','corridor','excluded'].includes(zone.coverageType) ? zone.coverageType : 'distance',
        priority: Number.isInteger(Number(zone.priority)) ? Number(zone.priority) : 100,
        radius_km: Number(zone.radiusKm) || 0,
        center_lat: zone.centerLat === '' || zone.centerLat == null ? null : Number(zone.centerLat),
        center_lng: zone.centerLng === '' || zone.centerLng == null ? null : Number(zone.centerLng),
        polygon_geojson: zone.polygonGeoJson || null,
        color: String(zone.color || '#22c55e').slice(0,16),
        excluded: zone.excluded === true,
        courier_adjustment: Number(zone.courierAdjustment) || 0,
        description: String(zone.description || '').trim(),
        active: zone.active !== false,
        updated_at: new Date().toISOString()
      };
      const request = () => zone.id
        ? supabaseRequest(`delivery_zones?store_id=eq.${storeId}&id=eq.${encodeURIComponent(zone.id)}&select=*`, {
          method: 'PATCH', token: payload.token,
          headersExtra: { Prefer: 'return=representation' }, body: row
        })
        : supabaseRequest('delivery_zones?select=*', {
          method: 'POST', token: payload.token,
          headersExtra: { Prefer: 'return=representation' }, body: [row]
        });
      let distancePricingSaved = true;
      let rows;
      try {
        rows = await request();
      } catch (error) {
        if (!isMissingColumnError(error, 'included_distance_km')
          && !isMissingColumnError(error, 'distance_rate_per_km')) throw error;
        delete row.included_distance_km;
        delete row.distance_rate_per_km;
        rows = await request();
        distancePricingSaved = false;
      }
      if (!rows?.length) throw new Error('Supabase no confirmó el guardado de la zona.');
      return { zone: rows[0], distancePricingSaved };
    }
    case 'saveCourier': {
      const courier = payload.courier || {};
      const row = {
        store_id: storeId,
        user_id: String(courier.userId || '').trim() || null,
        name: String(courier.name || '').trim(),
        phone: String(courier.phone || '').replace(/\D/g, ''),
        vehicle: String(courier.vehicle || '').trim(),
        active: courier.active !== false
      };
      const rows = courier.id
        ? await supabaseRequest(`couriers?store_id=eq.${storeId}&id=eq.${encodeURIComponent(courier.id)}&select=*`, {
          method: 'PATCH', token: payload.token,
          headersExtra: { Prefer: 'return=representation' }, body: row
        })
        : await supabaseRequest('couriers?select=*', {
          method: 'POST', token: payload.token,
          headersExtra: { Prefer: 'return=representation' }, body: [row]
        });
      if (!rows?.length) throw new Error('Supabase no confirmó el registro del domiciliario.');
      const saved = rows[0];
      if (courier.email && courier.generateInvitation !== false) {
        const invitation = await supabaseRequest('rpc/create_courier_invitation', {
          method: 'POST',
          token: payload.token,
          body: { p_store_id: storeId, p_courier_id: saved.id, p_email: courier.email }
        });
        const invitationRow = Array.isArray(invitation) ? invitation[0] : invitation;
        if (!invitationRow?.invite_token) throw new Error('Supabase no confirmó la invitación por correo.');
        return { courier: saved, invitationToken: invitationRow.invite_token, invitationExpiresAt: invitationRow.expires_at };
      }
      return { courier: saved };
    }
    case 'deleteCourier': {
      const courierId = String(payload.courierId || '').trim();
      if (!courierId) throw new Error('Domiciliario no válido.');
      let deliveryCount = 0;
      let adjustmentCount = 0;
      const deliveries = await supabaseRequest(`deliveries?store_id=eq.${storeId}&courier_id=eq.${encodeURIComponent(courierId)}&select=id&limit=1`, { token: payload.token });
      deliveryCount = Array.isArray(deliveries) ? deliveries.length : 0;
      try {
        const adjustments = await supabaseRequest(`courier_settlement_adjustments?store_id=eq.${storeId}&courier_id=eq.${encodeURIComponent(courierId)}&select=id&limit=1`, { token: payload.token });
        adjustmentCount = Array.isArray(adjustments) ? adjustments.length : 0;
      } catch {
        adjustmentCount = 0;
      }
      if (deliveryCount || adjustmentCount) {
        await supabaseRequest(`couriers?store_id=eq.${storeId}&id=eq.${encodeURIComponent(courierId)}&select=*`, {
          method: 'PATCH',
          token: payload.token,
          headersExtra: { Prefer: 'return=representation' },
          body: { active: false }
        });
        return { archived: true };
      }
      await supabaseRequest(`couriers?store_id=eq.${storeId}&id=eq.${encodeURIComponent(courierId)}&select=*`, {
        method: 'DELETE',
        token: payload.token,
        headersExtra: { Prefer: 'return=minimal' }
      });
      return { deleted: true };
    }
    case 'updateDelivery': {
      const delivery = payload.delivery || {};
      const updates = {};
      if (delivery.courierId !== undefined) updates.courier_id = delivery.courierId || null;
      if (delivery.status) updates.status = delivery.status;
      if (delivery.finalFee !== undefined) updates.final_fee = delivery.finalFee === '' ? null : Number(delivery.finalFee);
      if (delivery.notes !== undefined) updates.notes = String(delivery.notes || '').trim();
      updates.updated_at = new Date().toISOString();
      const rows = await supabaseRequest(`deliveries?store_id=eq.${storeId}&id=eq.${encodeURIComponent(delivery.id)}&select=id,status,courier_id,final_fee`, {
        method: 'PATCH', token: payload.token,
        headersExtra: { Prefer: 'return=representation' }, body: updates
      });
      if (!rows?.length) throw new Error('No se pudo actualizar la entrega. Verifica el rol y la tienda.');
      return { delivery: rows[0] };
    }
    case 'saveStoreProfile': {
      const profile = payload.profile || {};
      const rows = await supabaseRequest('rpc/save_store_profile', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_slug: context.store.slug,
          p_store_name: String(profile.storeName || '').trim(),
          p_initials: String(profile.initials || '').trim(),
          p_business_description: String(profile.businessDescription || '').trim(),
          p_business_address: String(profile.businessAddress || '').trim(),
          p_whatsapp: String(profile.whatsapp || '').replace(/\D/g, ''),
          p_logo_url: String(profile.logo || '').trim(),
          p_instagram_url: String(profile.instagramUrl || '').trim(),
          p_tiktok_url: String(profile.tiktokUrl || '').trim(),
          p_facebook_url: String(profile.facebookUrl || '').trim(),
          p_youtube_url: String(profile.youtubeUrl || '').trim()
        }
      });
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (!row?.store_name) throw new Error('Supabase no confirmó el perfil comercial guardado.');
      return { profile: row };
    }
    case 'savePickupPoint': {
      const point = payload.point || {};
      const request = body => supabaseRequest('rpc/upsert_store_pickup_point', {
        method: 'POST',
        token: payload.token,
        body
      });
      const base = {
          p_store_slug: context.store.slug,
          p_id: point.id || null,
          p_label: String(point.label || '').trim(),
          p_address: String(point.address || '').trim(),
          p_latitude: point.latitude === '' || point.latitude == null ? null : Number(point.latitude),
          p_longitude: point.longitude === '' || point.longitude == null ? null : Number(point.longitude),
          p_contact_phone: String(point.contactPhone || '').replace(/\D/g, ''),
          p_is_default: point.isDefault === true,
          p_active: point.active !== false
      };
      let neighborhoodSaved = true;
      let rows;
      try {
        rows = await request({ ...base, p_neighborhood: String(point.neighborhood || '').trim() });
      } catch (error) {
        if (/42601|target columns than expressions/i.test(String(error?.message || error))) {
          throw new Error('La sede no se pudo guardar por una incompatibilidad del formulario con la base de datos. Actualiza la migración de puntos de recogida.');
        }
        if (!isMissingFunctionError(error, 'upsert_store_pickup_point')) throw error;
        rows = await request(base);
        neighborhoodSaved = false;
      }
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (!row?.id) throw new Error('Supabase no confirmó el punto de recogida.');
      return { point: row, neighborhoodSaved };
    }
    case 'deletePickupPoint': {
      let rows;
      try {
        rows = await supabaseRequest('rpc/delete_store_pickup_point', {
          method: 'POST',
          token: payload.token,
          body: {
            p_store_slug: context.store.slug,
            p_id: String(payload.pointId || '')
          }
        });
      } catch (error) {
        const message = String(error?.message || error);
        if (/23503|violates foreign key constraint|still referenced/i.test(message)) {
          throw new Error('La sede tiene movimientos o ventas históricas. Se conservará como sede cerrada para no borrar la trazabilidad.');
        }
        throw error;
      }
      const deleted = Array.isArray(rows) ? rows[0] : rows;
      if (deleted !== true && deleted?.deleted !== true) throw new Error('Supabase no confirmó la eliminación de la sede.');
      return { deleted: true };
    }
    case 'setDeliveryPaymentStatus': {
      const rows = await supabaseRequest('rpc/set_delivery_payment_status', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_slug: context.store.slug,
          p_delivery_id: String(payload.deliveryId || ''),
          p_payment_status: String(payload.paymentStatus || '')
        }
      });
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (!row?.id) throw new Error('Supabase no confirmó el estado de pago.');
      return { paymentStatus: row.payment_status };
    }
    case 'setCourierDeliverySettlement': {
      const rows = await supabaseRequest('rpc/set_courier_delivery_settlement', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_slug: String(payload.storeSlug || '').trim().toLowerCase(),
          p_delivery_id: String(payload.deliveryId || ''),
          p_status: String(payload.status || '')
        }
      });
      const result = Array.isArray(rows) ? rows[0] : rows;
      if (!result?.delivery_id) throw new Error('Supabase no confirmó el cambio de liquidación.');
      return result;
    }
    case 'saveClient': {
      const client = payload.client || {};
      const row = {
        store_id: storeId,
        name: client.name,
        phone: client.phone || '',
        credit_limit: Number(client.limit) || 0,
        balance: Number(client.balance) || 0,
        due_date: client.dueDate || null,
        notes: client.notes || '',
        customer_kind: client.customerKind === 'empresa' ? 'empresa' : 'final',
        tags: []
      };
      const rows = client.id
        ? await supabaseRequest(`customers?store_id=eq.${storeId}&id=eq.${client.id}&select=*`, {
          method: 'PATCH', token: payload.token, body: row
        })
        : await supabaseRequest('customers?select=*', {
          method: 'POST', token: payload.token,
          headersExtra: { Prefer: 'return=representation' }, body: [row]
        });
      const saved = rows?.[0] || { ...row, id: client.id };
      return {
        client: {
          id: saved.id,
          name: saved.name,
          kind: saved.customer_kind === 'empresa' ? 'empresa' : 'final',
          phone: saved.phone || '',
          limit: Number(saved.credit_limit) || 0,
          balance: Number(saved.balance) || 0,
          dueDate: saved.due_date || '',
          notes: saved.notes || ''
        }
      };
    }
    case 'payment': {
      const customers = await supabaseRequest(
        `customers?select=id,name,phone,balance&store_id=eq.${storeId}&id=eq.${encodeURIComponent(payload.clientId)}`,
        { token: payload.token }
      );
      const client = customers?.[0];
      if (!client) throw new Error('Cliente no encontrado.');
      const amount = Number(payload.amount) || 0;
      if (amount <= 0 || amount > Number(client.balance)) throw new Error('Monto de abono no válido.');
      const payment = await supabaseRequest('rpc/record_store_credit_payment', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_slug: context.store.slug, p_customer_id: client.id, p_amount: amount,
          p_method: payload.method, p_reference: payload.reference || '', p_voucher_url: payload.voucherUrl || ''
        }
      });
      return {
        id: payment?.id, client: client.name, phone: client.phone || '', amount,
        remaining: Number(payment?.remaining_balance) || Number(client.balance), status: payment?.status
      };
    }
    case 'setPaymentStatus':
      await supabaseRequest('rpc/set_store_payment_status', {
        method: 'POST', token: payload.token,
        body: { p_payment_id: payload.paymentId, p_status: payload.status }
      });
      return { updated: true };
    case 'updateSaleFulfillment':
      await supabaseRequest('rpc/update_store_sale_fulfillment', {
        method: 'POST', token: payload.token,
        body: { p_sale_id: payload.saleId, p_status: payload.status }
      });
      return { updated: true };
    case 'requestLocationTransfer': {
      const result = await supabaseRequest('rpc/request_store_location_transfer', {
        method: 'POST', token: payload.token,
        body: {
          p_store_slug: context.store.slug, p_source_location_id: payload.sourceLocationId,
          p_destination_location_id: payload.destinationLocationId, p_items: payload.items,
          p_note: payload.note || ''
        }
      });
      return { id: result };
    }
    case 'approveLocationTransfer':
    case 'receiveLocationTransfer':
      await supabaseRequest(`rpc/${payload.action === 'approveLocationTransfer' ? 'approve' : 'receive'}_store_location_transfer`, {
        method: 'POST', token: payload.token, body: { p_transfer_id: payload.transferId }
      });
      return { updated: true };
    case 'adjustLocationInventory':
      await supabaseRequest('rpc/adjust_store_location_inventory', {
        method: 'POST', token: payload.token,
        body: {
          p_store_slug: context.store.slug, p_location_id: payload.locationId,
          p_sku: payload.sku, p_quantity: Number(payload.quantity),
          p_detail: payload.detail || 'Ajuste desde POS'
        }
      });
      return { adjusted: true };
    case 'saveUpcomingItem': {
      const item = payload.item || {};
      const result = await supabaseRequest('rpc/save_store_upcoming_item', {
        method: 'POST', token: payload.token,
        body: {
          p_store_slug: context.store.slug, p_id: item.id || null, p_name: item.name,
          p_brand: item.brand || '', p_category: item.category || '', p_media_type: item.mediaType || 'image',
          p_media_url: item.mediaUrl || '', p_poster_url: item.posterUrl || '', p_expected_date: item.expectedDate || null,
          p_destination_location_id: item.destinationLocationId || null,
          p_active: item.active === true, p_show_in_storefront: item.showInStorefront === true
        }
      });
      return { id: result };
    }
    case 'deleteUpcomingItem':
      await supabaseRequest('rpc/delete_store_upcoming_item', {
        method: 'POST', token: payload.token,
        body: { p_store_slug: context.store.slug, p_id: payload.id }
      });
      return { deleted: true };
    case 'saveSupplierProductMapping': {
      const mapping = payload.mapping || {};
      const result = await supabaseRequest('rpc/save_store_supplier_product_mapping', {
        method: 'POST', token: payload.token,
        body: {
          p_store_slug: context.store.slug, p_buyer_sku: mapping.buyerSku,
          p_source: mapping.source, p_supplier_store_id: mapping.supplierStoreId || null,
          p_external_supplier_id: mapping.externalSupplierId || null,
          p_supplier_sku: mapping.supplierSku, p_surcharge: Number(mapping.surcharge) || 0,
          p_active: mapping.active !== false
        }
      });
      return { id: result };
    }
    case 'createSupplierSourcingQuote': {
      const quote = payload.quote || {};
      const result = await supabaseRequest('rpc/create_store_supplier_quote', {
        method: 'POST', token: payload.token,
        body: {
          p_store_slug: context.store.slug,
          p_mapping_id: quote.mappingId,
          p_quantity: Number(quote.quantity),
          p_sale_type: quote.saleType,
          p_variant: quote.variant || 'Estándar',
          p_customer_name: quote.customerName || '',
          p_customer_phone: quote.customerPhone || ''
        }
      });
      const row = Array.isArray(result) ? result[0] : result;
      return row ? {
        quoteId: row.quote_id,
        quoteNumber: row.quote_number,
        total: Number(row.total) || 0,
        items: Array.isArray(row.quote_items) ? row.quote_items : [],
        notes: row.notes || ''
      } : null;
    }
    case 'saveRegistrationShowcase': {
      if (context.isRoot !== true
        || String(context.user.email || '').trim().toLowerCase() !== 'nicotheworldoficial@gmail.com'
        || context.store.slug !== 'nico-the-world') {
        throw new Error('Solo la cuenta padre Nico the World puede modificar las imágenes de registro.');
      }
      if (!Object.hasOwn(payload, 'showcase')
        && !Object.hasOwn(payload, 'proPaymentQr')
        && !Object.hasOwn(payload, 'proPaymentInstructions')) {
        throw new Error('No se recibieron ajustes de imágenes o de pago Pro.');
      }
      const content = normalizePublicHomeContent(context.store.public_home_content);
      if (Object.hasOwn(payload, 'showcase')) {
        const source = payload.showcase && typeof payload.showcase === 'object' ? payload.showcase : {};
        const showcase = { standard: {}, pro: {} };
        for (const plan of ['standard', 'pro']) {
          const slots = source[plan] && typeof source[plan] === 'object' ? source[plan] : {};
          for (const slot of registrationShowcaseSlots[plan]) {
            const url = slots[slot] == null ? '' : String(slots[slot]).trim();
            if (url && !/^https?:\/\//i.test(url)) throw new Error(`La URL de ${plan}/${slot} debe comenzar por http:// o https://.`);
            const normalizedUrl = url ? (normalizePublicImageUrl(url) || url) : '';
            if (normalizedUrl.length > 2048) throw new Error(`La URL de ${plan}/${slot} supera el máximo de 2048 caracteres.`);
            showcase[plan][slot] = normalizedUrl;
          }
        }
        content.registrationShowcase = showcase;
      }
      if (Object.hasOwn(payload, 'proPaymentQr')) {
        const qrUrl = String(payload.proPaymentQr || '').trim();
        if (qrUrl && !/^https?:\/\//i.test(qrUrl)) {
          throw new Error('La URL del QR debe comenzar por http:// o https://.');
        }
        content.proPaymentQr = qrUrl ? (normalizePublicImageUrl(qrUrl) || qrUrl) : '';
        if (content.proPaymentQr.length > 2048) {
          throw new Error('La URL del QR supera el máximo de 2048 caracteres.');
        }
      }
      if (Object.hasOwn(payload, 'proPaymentInstructions')) {
        content.proPaymentInstructions = String(payload.proPaymentInstructions || '').trim().slice(0, 500);
      }
      let rows;
      try {
        rows = await supabaseRequest(`stores?id=eq.${storeId}&select=id`, {
          method: 'PATCH',
          token: payload.token,
          headersExtra: { Prefer: 'return=representation' },
          body: { public_home_content: serializePublicHomeContent(content) }
        });
      } catch (error) {
        if (isPublicHomeContentConstraintError(error)) {
          throw new Error('La validación de public_home_content en Supabase está desactualizada. Aplica la migración 20270104000000_allow_registration_showcase_public_home_content.sql y vuelve a guardar.');
        }
        throw error;
      }
      if (rows?.length !== 1) throw new Error('Supabase no confirmó el guardado de las imágenes de registro.');
      return {
        saved: true,
        registrationShowcase: content.registrationShowcase,
        proPaymentQr: content.proPaymentQr,
        proPaymentInstructions: content.proPaymentInstructions
      };
    }
    case 'saveConfig': {
      const config = payload.config || {};
      const paymentProvider = String(config.paymentProvider || 'manual');
      const paymentFeePercent = config.paymentFeePercent == null || config.paymentFeePercent === ''
        ? 0
        : Number(config.paymentFeePercent);
      const paymentFeeFixedCop = config.paymentFeeFixedCop == null || config.paymentFeeFixedCop === ''
        ? 0
        : Number(config.paymentFeeFixedCop);
      const qrImageUrl = String(config.paymentQrUrl || '').trim();
      if (!['manual', 'manual_qr', 'wompi', 'bold'].includes(paymentProvider)) {
        throw new Error('Elige un medio de cobro compatible.');
      }
      if (!Number.isFinite(paymentFeePercent) || paymentFeePercent < 0 || paymentFeePercent > 20
        || !Number.isFinite(paymentFeeFixedCop) || paymentFeeFixedCop < 0 || paymentFeeFixedCop > 100000) {
        throw new Error('La comisión estimada debe estar entre 0 y 20% y el valor fijo entre $0 y $100.000 COP.');
      }
      if (qrImageUrl && !/^https:\/\//i.test(qrImageUrl)) {
        throw new Error('La URL de la imagen QR debe comenzar por https://.');
      }
      const registrationShowcaseRequested = config.publicHomeContent
        && typeof config.publicHomeContent === 'object'
        && Object.hasOwn(config.publicHomeContent, 'registrationShowcase');
      const proQrRequested = config.publicHomeContent
        && typeof config.publicHomeContent === 'object'
        && (Object.hasOwn(config.publicHomeContent, 'proPaymentQr')
          || Object.hasOwn(config.publicHomeContent, 'proPaymentInstructions'));
      if ((registrationShowcaseRequested || proQrRequested)
        && (context.isRoot !== true
          || String(context.user.email || '').trim().toLowerCase() !== 'nicotheworldoficial@gmail.com'
          || context.store.slug !== 'nico-the-world')) {
        throw new Error('Solo la cuenta padre puede modificar las imágenes exclusivas de registro.');
      }
      let storeSelect = `stores?id=eq.${storeId}&select=id,name,brand_initials,logo_url,theme,primary_color,accent_color,footer,catalog_layout,store_layout,banner_title,banner_subtitle,require_customer_details,brand_heading_font,brand_texture_url,instagram_url,tiktok_url,facebook_url,youtube_url,whatsapp,currency,public_payment_link`;
      const body = {
        currency: config.currency || 'COP',
        theme: serializeStoreTheme(config.theme, config.seasonalMode, config.seasonalPresentation),
        catalog_layout: config.catalogLayout || 'tarjetas-ntw',
        store_layout: config.storeLayout || 'cards',
        banner_title: config.bannerTitle || 'Tu tienda, a tu estilo.',
        banner_subtitle: config.bannerSubtitle || 'Productos seleccionados, precios claros y disponibilidad actualizada.',
        require_customer_details: config.requireCustomerDetails === true,
        brand_heading_font: config.headingFont === 'rounded' ? 'rounded' : 'sans',
        brand_texture_url: config.textureUrl || null,
        primary_color: config.primaryColor || '#111310',
        accent_color: config.accentColor || '#c8f169',
        footer: config.footer || '',
        payment_provider: paymentProvider,
        public_payment_link: normalizePublicLink(config.paymentLink) || null,
        payment_config: {
          account: config.paymentAccount || '',
          instructions: config.paymentInstructions || '',
          receipt_whatsapp: config.paymentReceiptWhatsapp !== false,
          qr_image_url: normalizePublicImageUrl(qrImageUrl) || '',
          manual_enabled: config.paymentManualEnabled !== false,
          online_fee_percent: paymentFeePercent,
          online_fee_fixed_cop: paymentFeeFixedCop
        },
        onboarding_complete: true
      };
      if (Object.hasOwn(config, 'storeName')) body.name = String(config.storeName || '').trim();
      if (Object.hasOwn(config, 'initials')) body.brand_initials = String(config.initials || 'NTW').trim();
      if (Object.hasOwn(config, 'whatsapp')) body.whatsapp = String(config.whatsapp || '').replace(/\D/g, '');
      if (Object.hasOwn(config, 'logo')) body.logo_url = normalizePublicImageUrl(config.logo) || null;
      if (Object.hasOwn(config, 'instagramUrl')) body.instagram_url = config.instagramUrl || null;
      if (Object.hasOwn(config, 'tiktokUrl')) body.tiktok_url = config.tiktokUrl || null;
      if (Object.hasOwn(config, 'facebookUrl')) body.facebook_url = config.facebookUrl || null;
      if (Object.hasOwn(config, 'youtubeUrl')) body.youtube_url = config.youtubeUrl || null;
      if (config.pickupLocationAvailable === true) {
        const latitude = String(config.pickupLatitude || '').trim();
        const longitude = String(config.pickupLongitude || '').trim();
        if ((latitude === '') !== (longitude === '')) {
          throw new Error('Ingresa latitud y longitud del punto de recogida, o deja ambos campos vacíos.');
        }
        const numericLatitude = latitude === '' ? null : Number(latitude);
        const numericLongitude = longitude === '' ? null : Number(longitude);
        if (numericLatitude !== null
          && (!Number.isFinite(numericLatitude) || numericLatitude < -90 || numericLatitude > 90
            || !Number.isFinite(numericLongitude) || numericLongitude < -180 || numericLongitude > 180)) {
          throw new Error('Las coordenadas del punto de recogida no son válidas.');
        }
        body.pickup_address = String(config.pickupAddress || '').trim();
        body.pickup_lat = numericLatitude;
        body.pickup_lng = numericLongitude;
        storeSelect += ',pickup_address,pickup_lat,pickup_lng';
      }
      let homeContentSaved = config.publicHomeContentAvailable !== false;
      let dynamicHomeContentSaved = homeContentSaved && config.dynamicHomeContentAvailable !== false;
      let heroImageSaved = config.heroImageAvailable !== false;
      if (homeContentSaved) {
        body.public_home_content = serializePublicHomeContent(config.publicHomeContent, {
          includeDynamic: dynamicHomeContentSaved
        });
      }
      if (heroImageSaved) body.hero_image_url = normalizeHeroMediaUrl(config.heroImageUrl, config.heroMediaType) || null;
      let savedStores;
      while (true) {
        try {
          savedStores = await supabaseRequest(storeSelect, {
            method: 'PATCH',
            token: payload.token,
            headersExtra: { Prefer: 'return=representation' },
            body
          });
          break;
        } catch (error) {
          if (homeContentSaved && isMissingColumnError(error, 'public_home_content')) {
            delete body.public_home_content;
            homeContentSaved = false;
            continue;
          }
          if (heroImageSaved && isMissingColumnError(error, 'hero_image_url')) {
            delete body.hero_image_url;
            heroImageSaved = false;
            continue;
          }
          if (isPublicHomeContentConstraintError(error)) {
            throw new Error('La validación de public_home_content en Supabase rechazó la configuración. Verifica que estén aplicadas las migraciones de contenido público y de carrusel de registro.');
          }
          throw error;
        }
      }
      if (savedStores?.length !== 1) {
        throw new Error('Supabase no confirmó cambios en la tienda. Verifica que tu usuario tenga rol de propietario o administrador y que la migración de personalización esté aplicada.');
      }
      return { saved: true, publicHomeContentSaved: homeContentSaved, dynamicHomeContentSaved, heroImageSaved };
    }
    case 'importProducts': {
      const products = Array.isArray(payload.products) ? payload.products : [];
      if (!products.length) throw new Error('No se recibieron productos.');
      const rows = products.map(product => ({
        store_id: storeId,
        sku: product.sku,
        name: product.name,
        brand: product.brand || '',
        category: product.category || '',
        variants: product.variants || '',
        description: '',
        barcode: product.barcode || null,
        puffs: Number(product.puffs) || null,
        abv_or_volume: product.abvOrVolume || '',
        warranty_months: Number(product.warrantyMonths) || 0,
        warranty_notes: product.warrantyNotes || '',
        serial_or_imei: product.serialOrImei || '',
        lot_code: product.lotCode || '',
        supplier_cost: Number(product.cost) || 0,
        wholesale_price: Number(product.wholesale) || 0,
        retail_price: Number(product.retail) || 0,
        suggested_resale_price: Number(product.resale) || 0,
        case_price_10: Number(product.casePrice10) || 0,
        case_price_15: Number(product.casePrice15) || 0,
        case_price_100: Number(product.casePrice100) || 0,
        stock: Number(product.stock) || 0,
        min_stock: Number(product.minStock) || 0,
        image_url: product.image || null,
        status: product.status || 'Activo'
      }));
      await supabaseRequest('products?on_conflict=store_id,sku&select=*', {
        method: 'POST',
        token: payload.token,
        headersExtra: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: rows
      });
      return { imported: rows.length };
    }
    case 'openCash': {
      const result = await supabaseRequest('rpc/open_store_cash_session', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_id: storeId,
          p_opening_cash: Number(payload.openingCash) || 0,
          p_location_id: payload.locationId
        }
      });
      return { cashSession: Array.isArray(result) ? result[0] : result };
    }
    case 'registerCashMovement': {
      const result = await supabaseRequest('rpc/register_store_cash_movement', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_id: storeId,
          p_cash_session_id: payload.cashSessionId,
          p_location_id: payload.locationId,
          p_movement_type: payload.type,
          p_amount: Number(payload.amount),
          p_reason: String(payload.reason || '').trim(),
          p_idempotency_key: payload.idempotencyKey
        }
      });
      const movement = Array.isArray(result) ? result[0] : result;
      if (!movement?.id) throw new Error('Supabase no confirmó el movimiento de caja.');
      return { movementId: movement.id };
    }
    case 'closeCash': {
      await supabaseRequest('rpc/close_store_cash_session', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_id: storeId,
          p_cash_session_id: payload.cashSessionId,
          p_closing_cash: Number(payload.closingCash) || 0,
          p_expected_cash: Number(payload.expectedCash) || 0
        }
      });
      return { closed: true };
    }
    case 'sale': {
      const request = {
        p_store_id: storeId,
        p_customer_id: payload.clientId || null,
        p_sale_type: payload.saleType,
        p_payment_method: payload.paymentMethod,
        p_items: payload.items,
        p_cash_session_id: payload.cashSessionId || null,
        p_location_id: payload.locationId,
        p_fulfillment_location_id: payload.fulfillmentLocationId,
        p_payment_metadata: {
          reference: String(payload.paymentReference || '').trim(),
          provider_profile: String(payload.providerProfile || '').trim(),
          voucher_url: String(payload.voucherUrl || '').trim()
        },
        p_observation: String(payload.observation || '').trim().slice(0, 500)
      };
      let data;
      let observationPersisted = true;
      try {
        data = await supabaseRequest('rpc/register_sale_atomic', {
          method: 'POST', token: payload.token, body: request
        });
      } catch (error) {
        if (!isMissingFunctionError(error, 'register_sale_atomic')) throw error;
        const legacyRequest = { ...request };
        delete legacyRequest.p_observation;
        data = await supabaseRequest('rpc/register_sale_atomic', {
          method: 'POST', token: payload.token, body: legacyRequest
        });
        observationPersisted = false;
      }
      return {
        saleId: data.sale_number || data.sale_id,
        id: data.sale_number || data.sale_id,
        saleUuid: data.sale_id || '',
        customer: payload.customer || 'Venta mostrador',
        phone: payload.phone || '',
        products: payload.items,
        total: Number(data.total) || 0,
        cost: Number(data.supplier_cost_total) || 0,
        profit: Number(data.gross_profit) || 0,
        paymentStatus: data.payment_status,
        observation: request.p_observation,
        observationPersisted
      };
    }
    case 'saveExpense': {
      const expense = payload.expense || {};
      const result = await supabaseRequest('rpc/save_store_expense', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_slug: context.store.slug,
          p_id: expense.id || null,
          p_category: String(expense.category || 'otros'),
          p_amount: Number(expense.amount) || 0,
          p_expense_date: expense.date || null,
          p_payment_method: String(expense.method || 'Efectivo'),
          p_vendor: String(expense.vendor || ''),
          p_note: String(expense.note || '')
        }
      });
      const row = Array.isArray(result) ? result[0] : result;
      if (!row?.id) throw new Error('Supabase no confirmó el gasto.');
      return { expense: row };
    }
    case 'deleteExpense': {
      const deleted = await supabaseRequest('rpc/delete_store_expense', {
        method: 'POST',
        token: payload.token,
        body: { p_store_slug: context.store.slug, p_id: payload.id }
      });
      if (deleted !== true) throw new Error('No se pudo eliminar el gasto.');
      return { deleted: true };
    }
    case 'setCatalogPublication': {
      await supabaseRequest('rpc/set_catalog_publication', {
        method: 'POST',
        token: payload.token,
        body: { p_store_slug: context.store.slug, p_published: payload.published === true }
      });
      return { published: payload.published === true };
    }
    case 'saveReceiptSettings': {
      const settings = payload.settings || {};
      const result = await supabaseRequest('rpc/save_store_receipt_settings', {
        method: 'POST',
        token: payload.token,
        body: { p_store_slug: context.store.slug, p_settings: settings }
      });
      return { settings: Array.isArray(result) ? result[0] : result };
    }
    case 'updateTeamMember': {
      await supabaseRequest('rpc/update_store_team_member', {
        method: 'POST',
        token: payload.token,
        body: { p_store_slug: context.store.slug, p_user_id: payload.userId, p_role: payload.role }
      });
      return { updated: true };
    }
    case 'removeTeamMember': {
      await supabaseRequest('rpc/remove_store_team_member', {
        method: 'POST',
        token: payload.token,
        body: { p_store_slug: context.store.slug, p_user_id: payload.userId }
      });
      return { removed: true };
    }
    default:
      throw new Error(`Acción Supabase no implementada: ${payload.action}`);
  }
}

export async function getPublicData(tenantSlug) {
  return supabasePublicData(tenantSlug);
}

export async function getPlatformSubscriptionSettings() {
  try {
    const rows = await supabaseRequest('rpc/get_platform_subscription_settings', { method: 'POST', body: {} });
    const row = Array.isArray(rows) ? rows[0] : rows;
    return {
      currency: row?.currency || 'COP',
      monthlyPrice: Number(row?.monthly_price) || 49000,
      annualPrice: Number(row?.annual_price) || 210000,
      trialDays: Number(row?.trial_days) || 14,
      graceDays: Number(row?.grace_days) || 2
    };
  } catch (error) {
    if (isMissingFunctionError(error, 'get_platform_subscription_settings')) {
      return { currency: 'COP', monthlyPrice: 49000, annualPrice: 210000, trialDays: 14, graceDays: 2 };
    }
    throw error;
  }
}

export async function getPublicPromotions(tenantSlug) {
  return supabasePublicPromotions(tenantSlug);
}

export async function getPublicDeliveryZones(tenantSlug) {
  return supabasePublicDeliveryZones(tenantSlug);
}

export async function getPublicPickupPoints(tenantSlug) {
  const rows = await supabaseRequest('rpc/get_public_pickup_points', {
    method: 'POST',
    body: { p_store_slug: String(tenantSlug || publicTenantSlug()).trim().toLowerCase() }
  });
  return (rows || []).map(row => ({
    id: row.id || '',
    label: row.label || 'Punto de recogida',
    neighborhood: row.neighborhood || '',
    address: row.address || '',
    latitude: (row.latitude ?? row.lat) == null ? null : Number(row.latitude ?? row.lat),
    longitude: (row.longitude ?? row.lng) == null ? null : Number(row.longitude ?? row.lng),
    contactPhone: row.contact_phone || ''
  }));
}

export async function getStorePickupPoints(token, storeSlug) {
  const rows = await supabaseRequest('rpc/get_store_pickup_points', {
    method: 'POST',
    token,
    body: { p_store_slug: String(storeSlug || '').trim().toLowerCase() }
  });
  return (rows || []).map(row => ({
    id: row.id,
    label: row.label,
    neighborhood: row.neighborhood || '',
    address: row.address || '',
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    contactPhone: row.contact_phone || '',
    isDefault: row.is_default === true,
    active: row.active === true,
    createdAt: row.created_at || ''
  }));
}

export async function getDeliveryTracking(trackingCode) {
  let rows;
  try {
    rows = await supabaseRequest('rpc/get_delivery_tracking_details', {
      method: 'POST',
      body: { p_tracking_code: String(trackingCode || '').trim() }
    });
  } catch (error) {
    if (!isMissingFunctionError(error, 'get_delivery_tracking_details')) throw error;
    rows = await supabaseRequest('rpc/get_delivery_tracking', {
      method: 'POST',
      body: { p_tracking_code: String(trackingCode || '').trim() }
    });
  }
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) return null;
  return {
    status: row.status,
    fulfillmentType: row.fulfillment_type,
    zoneName: row.zone_name || '',
    paymentMethod: row.payment_method || '',
    paymentStatus: row.payment_status || '',
    orderTotal: Number(row.order_total) || 0,
    pickupLabel: row.pickup_label || '',
    pickupAddress: row.pickup_address || '',
    timeline: Array.isArray(row.timeline) ? row.timeline : [],
    courierName: row.courier_name || '',
    courierLat: row.courier_lat == null ? null : Number(row.courier_lat),
    courierLng: row.courier_lng == null ? null : Number(row.courier_lng),
    courierUpdatedAt: row.courier_updated_at || ''
  };
}

export async function getCustomerDeliveryOrders(token, storeSlug) {
  const rows = await supabaseRequest('rpc/get_customer_delivery_orders', {
    method: 'POST',
    token,
    body: { p_store_slug: String(storeSlug || '').trim().toLowerCase() }
  });
  return (rows || []).map(row => ({
    id: row.id,
    trackingCode: row.tracking_code,
    customerName: row.customer_name || '',
    fulfillmentType: row.fulfillment_type,
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    orderTotal: Number(row.order_total) || 0,
    estimatedFee: Number(row.estimated_fee) || 0,
    address: row.address || '',
    customerReference: row.customer_reference || '',
    customerLocationMode: row.customer_location_mode || 'manual',
    status: row.status,
    createdAt: row.created_at,
    courierName: row.courier_name || '',
    courierPhone: row.courier_phone || '',
    courierLat: row.courier_lat == null ? null : Number(row.courier_lat),
    courierLng: row.courier_lng == null ? null : Number(row.courier_lng),
    courierUpdatedAt: row.courier_updated_at || '',
    pickupLabel: row.pickup_label || '',
    timeline: Array.isArray(row.timeline) ? row.timeline : []
  }));
}

export async function updateCustomerDeliveryLocation(token, trackingCode, location = null) {
  const rows = await supabaseRequest('rpc/update_customer_delivery_location', {
    method: 'POST',
    token,
    body: {
      p_tracking_code: String(trackingCode || '').trim(),
      p_latitude: location?.lat ?? null,
      p_longitude: location?.lng ?? null,
      p_active: Boolean(location)
    }
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row || row.active !== Boolean(location)) throw new Error('Supabase no confirmó la actualización de ubicación del pedido.');
  return row;
}

export async function getCourierData(token, storeSlug) {
  if (!token) throw new Error('Inicia sesión para continuar.');
  await supabaseUser(token);
  const body = { p_store_slug: String(storeSlug || '').trim().toLowerCase() };
  let rows;
  let pickupArrivalByDelivery = new Map();
  try {
    rows = await supabaseRequest('rpc/get_courier_delivery_operations', {
      method: 'POST',
      token,
      body
    });
  } catch (error) {
    if (!isMissingFunctionError(error, 'get_courier_delivery_operations')) throw error;
    const [legacyRows, pickupArrivals] = await Promise.all([
      supabaseRequest('rpc/get_courier_dashboard_deliveries', {
        method: 'POST',
        token,
        body
      }),
      supabaseRequest('rpc/get_courier_pickup_arrivals', {
        method: 'POST',
        token,
        body
      }).catch(pickupError => {
        if (isMissingFunctionError(pickupError, 'get_courier_pickup_arrivals')) return [];
        throw pickupError;
      })
    ]);
    rows = legacyRows;
    pickupArrivalByDelivery = new Map((pickupArrivals || [])
      .map(row => [row.delivery_id, row.pickup_arrived_at || '']));
  }
  return (rows || []).map(row => ({
    id: row.id,
    trackingCode: row.tracking_code,
    customerName: row.customer_name,
    customerPhone: row.customer_phone || '',
    fulfillmentType: row.fulfillment_type,
    paymentMethod: row.payment_method,
    estimatedFee: Number(row.estimated_fee) || 0,
    finalFee: row.final_fee == null ? null : Number(row.final_fee),
    agreedFee: row.agreed_fee == null ? null : Number(row.agreed_fee),
    orderTotal: Number(row.order_total) || 0,
    address: row.address || '',
    customerReference: row.customer_reference || '',
    customerLat: row.customer_lat == null ? null : Number(row.customer_lat),
    customerLng: row.customer_lng == null ? null : Number(row.customer_lng),
    zoneName: row.zone_name || '',
    status: row.status,
    createdAt: row.created_at,
    deliveredAt: row.delivered_at || '',
    settlementStatus: row.settlement_status || 'unsettled',
    settledAt: row.settled_at || '',
    pickupArrivedAt: row.pickup_arrived_at || pickupArrivalByDelivery.get(row.id) || '',
    courierAcceptedAt: row.courier_accepted_at || '',
    productPickedUpAt: row.product_picked_up_at || '',
    pickupLabel: row.pickup_label || '',
    pickupAddress: row.pickup_address || '',
    pickupLat: row.pickup_latitude == null ? null : Number(row.pickup_latitude),
    pickupLng: row.pickup_longitude == null ? null : Number(row.pickup_longitude)
  }));
}

export async function getCourierProfile(token, storeSlug) {
  let shiftSessionEnforced = true;
  try {
    await supabaseRequest('rpc/touch_courier_shift', {
      method: 'POST',
      token,
      body: { p_store_slug: String(storeSlug || '').trim().toLowerCase() }
    });
  } catch (error) {
    if (!isMissingFunctionError(error, 'touch_courier_shift')) throw error;
    shiftSessionEnforced = false;
  }
  const rows = await supabaseRequest('rpc/get_courier_profile', {
    method: 'POST',
    token,
    body: { p_store_slug: String(storeSlug || '').trim().toLowerCase() }
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row?.courier_id) throw new Error('No se encontró el perfil activo de este domiciliario.');
  return {
    courierId: row.courier_id,
    name: row.courier_name || '',
    contactPhone: row.contact_phone || '',
    vehicle: row.vehicle || '',
    availabilityStatus: row.availability_status || 'disponible',
    storeName: row.store_name || '',
    storeWhatsapp: row.store_whatsapp || '',
    pickupAddress: row.pickup_address || '',
    pickupLat: row.pickup_lat == null ? null : Number(row.pickup_lat),
    pickupLng: row.pickup_lng == null ? null : Number(row.pickup_lng),
    shiftSessionEnforced
  };
}

export async function updateCourierProfile(token, storeSlug, profile) {
  const rows = await supabaseRequest('rpc/update_courier_profile', {
    method: 'POST',
    token,
    body: {
      p_store_slug: String(storeSlug || '').trim().toLowerCase(),
      p_contact_phone: String(profile.contactPhone || ''),
      p_vehicle: String(profile.vehicle || ''),
      p_availability_status: String(profile.availabilityStatus || '')
    }
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) throw new Error('Supabase no confirmó el cambio del perfil.');
  return row;
}

export async function getCourierEarnings(token, storeSlug) {
  const rows = await supabaseRequest('rpc/get_courier_earnings_summary', {
    method: 'POST',
    token,
    body: { p_store_slug: String(storeSlug || '').trim().toLowerCase() }
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) throw new Error('No se pudo consultar el resumen de liquidaciones.');
  return {
    today: Number(row.today_earnings) || 0,
    month: Number(row.month_earnings) || 0,
    pending: Number(row.pending_payment) || 0,
    paid: Number(row.paid_payment) || 0
  };
}

export async function updateCourierDelivery(token, storeSlug, deliveryId, status = null, location = null) {
  const rows = await supabaseRequest('rpc/courier_update_delivery', {
    method: 'POST',
    token,
    body: {
      p_store_slug: String(storeSlug || '').trim().toLowerCase(),
      p_delivery_id: deliveryId,
      p_status: status,
      p_lat: location?.lat ?? null,
      p_lng: location?.lng ?? null
    }
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row?.id) throw new Error('Supabase no confirmó la actualización del domiciliario.');
  return row;
}

export async function stopCourierDeliveryLocation(token, storeSlug, deliveryId) {
  const rows = await supabaseRequest('rpc/courier_stop_delivery_location', {
    method: 'POST',
    token,
    body: {
      p_store_slug: String(storeSlug || '').trim().toLowerCase(),
      p_delivery_id: deliveryId
    }
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row?.id) throw new Error('Supabase no confirmó la pausa de ubicación.');
  return row;
}

export async function setCourierPresenceLocation(token, storeSlug, location = null) {
  let rows;
  try {
    rows = await supabaseRequest('rpc/set_courier_presence_location', {
      method: 'POST',
      token,
      body: {
        p_store_slug: String(storeSlug || '').trim().toLowerCase(),
        p_lat: location?.lat ?? null,
        p_lng: location?.lng ?? null,
        p_active: Boolean(location)
      }
    });
  } catch (error) {
    if (isMissingFunctionError(error, 'set_courier_presence_location')) {
      throw new Error('El GPS requiere aplicar 20261228101000_courier_live_map_operations.sql en Supabase.');
    }
    throw error;
  }
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row || row.active !== Boolean(location)) {
    throw new Error('Supabase no confirmó el estado de ubicación del turno.');
  }
  return row;
}

export async function acceptCourierInvitation(token, storeSlug, invitationToken) {
  if (!token) throw new Error('Inicia sesión para aceptar la invitación.');
  await supabaseUser(token);
  const rows = await supabaseRequest('rpc/accept_courier_invitation', {
    method: 'POST',
    token,
    body: {
      p_store_slug: String(storeSlug || '').trim().toLowerCase(),
      p_invite_token: String(invitationToken || '').trim()
    }
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row?.courier_id) throw new Error('La invitación no es válida o ya fue utilizada.');
  return row;
}

export async function getAdminData(token) {
  if (!token) throw new Error('Inicia sesión para continuar.');
  return supabaseAdminData(token);
}

async function supabaseAuthRequest(path, body, token = '') {
  const response = await fetch(`${SUPABASE_CONFIG.url}/auth/v1/${path}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${token || SUPABASE_CONFIG.anonKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.msg || data.error_description || data.message || 'No se pudo completar la operación de cuenta.');
  }
  return data;
}

export async function signUpCourier(email, password, redirectTo, storeSlug, invitationToken) {
  const courierStoreSlug = String(storeSlug || '').trim().toLowerCase();
  const inviteToken = String(invitationToken || '').trim();
  if (!courierStoreSlug || !inviteToken) {
    throw new Error('Para crear la cuenta necesitas un enlace de invitación vigente.');
  }
  if (!crypto.subtle) throw new Error('Este navegador no permite validar la invitación de forma segura.');
  const invitationHash = await sha256Hex(inviteToken);
  return supabaseAuthRequest('signup', {
    email: String(email || '').trim(),
    password,
    data: {
      account_type: 'courier',
      courier_store_slug: courierStoreSlug,
      courier_invitation_hash: invitationHash
    },
    options: redirectTo ? { email_redirect_to: redirectTo } : {}
  });
}

export async function signInCourier(email, password) {
  return supabaseAuthRequest('token?grant_type=password', {
    email: String(email || '').trim(),
    password
  });
}

export async function resetCourierPassword(email, redirectTo) {
  return supabaseAuthRequest('recover', {
    email: String(email || '').trim(),
    redirect_to: redirectTo
  });
}

export async function updateCourierPassword(token, password) {
  const response = await fetch(`${SUPABASE_CONFIG.url}/auth/v1/user`, {
    method: 'PUT',
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ password })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.msg || data.error_description || data.message || 'No se pudo actualizar la contraseña.');
  }
  return data;
}

export async function sendCourierInvitationEmail(token, payload) {
  if (!token) {
    const error = new Error('Inicia sesión para enviar la invitación.');
    error.category = 'authentication';
    throw error;
  }
  let response;
  try {
    response = await fetch(`${SUPABASE_CONFIG.url}/functions/v1/send-courier-invitation`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_CONFIG.anonKey,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
  } catch {
    const error = new Error('No se pudo conectar con la Edge Function de invitaciones.');
    error.category = 'edge_connection';
    throw error;
  }
  const parsedData = await response.json().catch(() => ({}));
  const data = parsedData && typeof parsedData === 'object' ? parsedData : {};
  if (!response.ok) {
    const categories = new Set([
      'authentication',
      'authorization',
      'database_validation',
      'edge_connection',
      'email_configuration',
      'email_delivery',
      'internal_configuration',
      'invitation_validation'
    ]);
    const queryNames = new Set([
      'stores',
      'couriers',
      'store_members',
      'courier_invitations',
      'get_courier_email_settings'
    ]);
    const safeIdentifier = value =>
      typeof value === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(value) ? value : undefined;
    const diagnostics = Array.isArray(data.diagnostics)
      ? data.diagnostics.flatMap(item => {
        if (!item || !queryNames.has(item.query)) return [];
        const code = safeIdentifier(item.code);
        const name = safeIdentifier(item.name);
        return [{
          query: item.query,
          ...(code ? { code } : {}),
          ...(name ? { name } : {})
        }];
      })
      : [];
    const error = new Error(typeof data.error === 'string' ? data.error : 'No se pudo enviar el correo de invitación.');
    error.category = categories.has(data.category) ? data.category : 'unknown';
    error.status = response.status;
    error.diagnostics = diagnostics;
    throw error;
  }
  return data;
}

export async function postAction(payload) {
  return supabasePostAction(payload);
}

export async function uploadPrivatePaymentVoucher({ token, storeId, intentId, saleId = null, file, reference = '' }) {
  if (!SUPABASE_CONFIG.url || !SUPABASE_CONFIG.anonKey) throw new Error('Supabase no está configurado.');
  if (!storeId || !(saleId || intentId) || !file) throw new Error('Faltan datos del comprobante.');
  const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
  if (!allowed.has(file.type)) throw new Error('El comprobante debe ser JPG, PNG, WebP o PDF.');
  if (file.size > 10 * 1024 * 1024) throw new Error('El comprobante supera 10 MiB.');
  const extension = file.name.includes('.') ? file.name.split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '') : 'bin';
  const path = `${storeId}/${saleId || intentId}/${crypto.randomUUID()}.${extension || 'bin'}`;
  const uploadResponse = await fetch(`${SUPABASE_CONFIG.url}/storage/v1/object/payment-vouchers/${path}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${token}`,
      'x-upsert': 'false',
      'Content-Type': file.type
    },
    body: file
  });
  if (!uploadResponse.ok) {
    const detail = await uploadResponse.text();
    throw new Error(detail || 'No se pudo guardar el comprobante privado.');
  }
  let uploadedBy = null;
  try {
    const segment = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    uploadedBy = JSON.parse(atob(segment.padEnd(segment.length + (4 - segment.length % 4) % 4, '='))).sub || null;
  } catch {
    uploadedBy = null;
  }
  const vouchers = await supabaseRequest(`payment_vouchers?select=id`, {
    method: 'POST',
    token,
    headersExtra: { Prefer: 'return=representation' },
    body: {
      store_id: storeId,
      sale_id: saleId,
      storage_path: path,
      original_name: file.name.slice(0, 180),
      mime_type: file.type,
      reference: String(reference).slice(0, 160),
      uploaded_by: uploadedBy
    }
  });
  const voucher = Array.isArray(vouchers) ? vouchers[0] : vouchers;
  return { id: voucher?.id || '', path };
}

export async function uploadRegistrationVoucher({ token, storeId, file, reference = '' }) {
  if (!SUPABASE_CONFIG.url || !SUPABASE_CONFIG.anonKey) throw new Error('Supabase no está configurado.');
  if (!storeId || !file) throw new Error('Faltan datos del comprobante.');
  const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
  if (!allowed.has(file.type)) throw new Error('El comprobante debe ser JPG, PNG, WebP o PDF.');
  if (file.size > 10 * 1024 * 1024) throw new Error('El comprobante supera 10 MiB.');
  const extension = file.name.includes('.')
    ? file.name.split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '')
    : 'bin';
  const path = `${storeId}/${crypto.randomUUID()}.${extension || 'bin'}`;
  const uploadResponse = await fetch(
    `${SUPABASE_CONFIG.url}/storage/v1/object/subscription-registration-vouchers/${path}`,
    {
      method: 'POST',
      headers: {
        apikey: SUPABASE_CONFIG.anonKey,
        Authorization: `Bearer ${token}`,
        'x-upsert': 'false',
        'Content-Type': file.type
      },
      body: file
    }
  );
  if (!uploadResponse.ok) {
    const detail = await uploadResponse.text();
    throw new Error(detail || 'No se pudo guardar el comprobante de registro.');
  }
  const user = await supabaseUser(token);
  const rows = await supabaseRequest('subscription_registration_vouchers?select=id', {
    method: 'POST',
    token,
    headersExtra: { Prefer: 'return=representation' },
    body: {
      store_id: storeId,
      storage_path: path,
      original_name: file.name.slice(0, 180),
      mime_type: file.type,
      reference: String(reference).slice(0, 160),
      uploaded_by: user.id
    }
  });
  const voucher = Array.isArray(rows) ? rows[0] : rows;
  return { id: voucher?.id || '', path };
}

export async function bindPrivatePaymentVoucher({ token, voucherId, saleId }) {
  if (!voucherId || !saleId) throw new Error('Faltan datos para vincular el comprobante.');
  return supabaseRequest(`payment_vouchers?id=eq.${encodeURIComponent(voucherId)}&sale_id=is.null`, {
    method: 'PATCH',
    token,
    body: { sale_id: saleId }
  });
}
