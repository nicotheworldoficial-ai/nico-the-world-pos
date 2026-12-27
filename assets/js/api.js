import { SUPABASE_CONFIG } from './supabase-config.js';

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

async function supabaseRequest(path, options = {}) {
  ensureSupabase();
  const response = await fetch(`${SUPABASE_CONFIG.url}/rest/v1/${path}`, {
    method: options.method || 'GET',
    headers: { ...supabaseHeaders(options.token), ...(options.headersExtra || {}) },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(detail || `Error Supabase (${response.status}).`);
  }
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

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
    throw new Error(detail.error_description || detail.msg || detail.error || `Error de autenticación (${response.status}).`);
  }
  return response.json();
}

async function supabaseUser(token) {
  ensureSupabase();
  const response = await fetch(`${SUPABASE_CONFIG.url}/auth/v1/user`, {
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${token}`
    }
  });
  if (!response.ok) throw new Error('Sesión de Supabase vencida o no autorizada.');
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
  const memberships = await supabaseRequest(
    `store_members?select=store_id,role&user_id=eq.${encodeURIComponent(user.id)}&order=created_at.asc`,
    { token }
  );
  if (!memberships?.length) throw new Error('Este usuario no pertenece a ninguna tienda.');
  const membership = memberships[0];
  const stores = await supabaseRequest(
    `stores?select=id,slug,name,whatsapp,currency,logo_url,theme,primary_color,accent_color,footer,catalog_layout,onboarding_complete,plan,active_until,payment_provider,payment_config&id=eq.${membership.store_id}`,
    { token }
  );
  if (!stores?.length) throw new Error('No se encontró la tienda vinculada.');
  return { user, membership, store: stores[0] };
}

function publicTenantSlug() {
  const params = new URLSearchParams(location.search);
  const requested = params.get('tienda') || params.get('store');
  return String(requested || SUPABASE_CONFIG.tenantSlug || 'nico-the-world').trim().toLowerCase();
}

function parsePaymentConfig(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return {}; }
}

function publicConfig(store) {
  const payment = parsePaymentConfig(store.payment_config);
  return {
    slug: store.store_slug || store.slug || SUPABASE_CONFIG.tenantSlug,
    storeName: store.store_name || store.name || 'Nico the World',
    initials: 'NTW',
    whatsapp: store.whatsapp || '',
    currency: store.currency || 'COP',
    footer: store.footer || '',
    logo: store.logo_url || '',
    theme: store.theme || 'oscuro',
    catalogLayout: store.catalog_layout || 'tarjetas-ntw',
    primaryColor: store.primary_color || '#111310',
    accentColor: store.accent_color || '#c8f169',
    onboardingComplete: store.onboarding_complete !== false,
    paymentProvider: store.payment_provider || 'manual',
    paymentAccount: payment.account || '',
    paymentInstructions: payment.instructions || '',
    paymentReceiptWhatsapp: payment.receipt_whatsapp !== false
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
  const products = (rows || []).filter(row => row.sku).map(row => ({
    sku: row.sku,
    name: row.name,
    brand: row.brand || '',
    category: row.category || '',
    variants: row.variants || '',
    description: row.description || '',
    stock: Number(row.stock) || 0,
    minStock: Number(row.min_stock) || 0,
    image: row.image_url || '',
    wholesale: Number(row.wholesale_price) || 0,
    retail: Number(row.retail_price) || 0,
    resale: Number(row.suggested_resale_price) || 0,
    status: row.status || 'Activo'
  }));
  return { ok: true, products, config: publicConfig(first), demo: false };
}

async function supabaseAdminData(token) {
  const context = await supabaseStoreContext(token);
  const storeId = context.store.id;
  const [products, sales, saleItems, customers, payments, movements, cashSessions] = await Promise.all([
    supabaseRequest(`products?select=*&store_id=eq.${storeId}&order=name.asc`, { token }),
    supabaseRequest(`sales?select=*&store_id=eq.${storeId}&order=created_at.desc`, { token }),
    supabaseRequest(`sale_items?select=*&store_id=eq.${storeId}&order=id.asc`, { token }),
    supabaseRequest(`customers?select=*&store_id=eq.${storeId}&order=name.asc`, { token }),
    supabaseRequest(`payments?select=*,customer:customer_id(name,phone)&store_id=eq.${storeId}&order=created_at.desc`, { token }),
    supabaseRequest(`inventory_movements?select=*&store_id=eq.${storeId}&order=created_at.desc`, { token }),
    supabaseRequest(`cash_sessions?select=*&store_id=eq.${storeId}&order=opened_at.desc`, { token })
  ]);

  const mappedProducts = (products || []).map(row => ({
    sku: row.sku,
    name: row.name,
    brand: row.brand || '',
    category: row.category || '',
    variants: row.variants || '',
    description: row.description || '',
    stock: Number(row.stock) || 0,
    minStock: Number(row.min_stock) || 0,
    image: row.image_url || '',
    cost: Number(row.supplier_cost) || 0,
    wholesale: Number(row.wholesale_price) || 0,
    retail: Number(row.retail_price) || 0,
    resale: Number(row.suggested_resale_price) || 0,
    status: row.status || 'Activo'
  }));

  const mappedSales = (sales || []).map(row => ({
    id: row.sale_number,
    saleId: row.sale_number,
    cashSessionId: row.cash_session_id,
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
      subtotal: Number(item.subtotal) || 0
    })),
    total: Number(row.total) || 0,
    cost: Number(row.supplier_cost_total) || 0,
    profit: Number(row.gross_profit) || 0,
    paymentStatus: row.payment_status
  }));

  const mappedCustomers = (customers || []).map(row => ({
    id: row.id,
    name: row.name,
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
    remaining: Number(row.remaining_balance) || 0
  }));

  const mappedMovements = (movements || []).map(row => ({
    date: row.created_at,
    type: row.movement_type,
    sku: row.sku || '',
    product: row.product_name || '',
    quantity: Number(row.quantity_change) || 0,
    detail: row.detail || ''
  }));

  const store = context.store;
  const config = {
    slug: store.slug,
    storeName: store.name,
    initials: 'NTW',
    adminEmail: context.user.email || '',
    whatsapp: store.whatsapp || '',
    currency: store.currency || 'COP',
    footer: store.footer || '',
    logo: store.logo_url || '',
    theme: store.theme || 'oscuro',
    catalogLayout: store.catalog_layout || 'tarjetas-ntw',
    primaryColor: store.primary_color || '#111310',
    accentColor: store.accent_color || '#c8f169',
    onboardingComplete: store.onboarding_complete !== false,
    paymentProvider: store.payment_provider || 'manual',
    paymentAccount: parsePaymentConfig(store.payment_config).account || '',
    paymentInstructions: parsePaymentConfig(store.payment_config).instructions || '',
    paymentReceiptWhatsapp: parsePaymentConfig(store.payment_config).receipt_whatsapp !== false,
    paymentStripeAccountId: parsePaymentConfig(store.payment_config).stripe_account_id || ''
  };

  return {
    products: mappedProducts,
    sales: mappedSales,
    clients: mappedCustomers,
    payments: mappedPayments,
    movements: mappedMovements,
    cashSessions: (cashSessions || []).map(row => ({
      id: row.id,
      status: row.status,
      openingCash: Number(row.opening_cash) || 0,
      closingCash: row.closing_cash == null ? null : Number(row.closing_cash),
      expectedCash: row.expected_cash == null ? null : Number(row.expected_cash),
      difference: row.difference == null ? null : Number(row.difference),
      openedAt: row.opened_at,
      closedAt: row.closed_at
    })),
    config,
    role: context.membership.role,
    demo: false
  };
}

async function supabaseUploadImage(token, storeId, image) {
  if (!image.data || !image.type || !image.name) throw new Error('Archivo de imagen no válido.');
  if (!/^image\/(jpeg|png|webp|gif)$/.test(image.type)) throw new Error('Formato de imagen no permitido.');
  const binary = atob(image.data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  const safeName = image.name.replace(/[^a-zA-Z0-9_.-]/g, '-');
  const path = `${storeId}/${image.kind === 'logo' ? 'logos' : 'products'}/${Date.now()}-${safeName}`;
  const response = await fetch(`${SUPABASE_CONFIG.url}/storage/v1/object/product-images/${path}`, {
    method: 'PUT',
    headers: {
      apikey: SUPABASE_CONFIG.anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': image.type
    },
    body: bytes
  });
  if (!response.ok) throw new Error(await response.text() || 'No se pudo subir la imagen.');
  return { imageUrl: `${SUPABASE_CONFIG.url}/storage/v1/object/public/product-images/${path}` };
}

async function supabasePostAction(payload) {
  if (payload.action === 'requestPasswordReset') {
    const email = String(payload.email || '').trim().toLowerCase();
    if (!email.includes('@')) throw new Error('Ingresa un correo válido.');
    const redirectTo = new URL(location.pathname, location.origin).href;
    await supabaseAuth(`recover?redirect_to=${encodeURIComponent(redirectTo)}`, { email });
    return { requested: true };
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
    return { token: session.access_token, email: session.user?.email || payload.email };
  }

  if (payload.action === 'onboard') {
    const config = payload.config || {};
    if (!String(config.adminEmail || '').includes('@') || String(config.password || '').length < 12) {
      throw new Error('Ingresa un correo válido y una contraseña de al menos 12 caracteres.');
    }
    let session;
    try {
      session = await supabaseAuth('signup', {
        email: config.adminEmail,
        password: config.password,
        data: { store_name: config.storeName || 'Mi tienda', full_name: config.storeName || 'Mi tienda' }
      });
    } catch (error) {
      if (/already registered|already exists/i.test(error.message)) {
        throw new Error('Ese correo ya tiene una cuenta. Usa «Ya tengo una cuenta · Iniciar sesión» o restablece la contraseña.');
      }
      throw error;
    }
    if (!session.access_token) {
      throw new Error('La cuenta fue creada. Confirma el correo y luego pulsa «Ya tengo una cuenta · Iniciar sesión».');
    }
    const context = await supabaseStoreContext(session.access_token);
    const logoUrl = config.logoImage
      ? (await supabaseUploadImage(session.access_token, context.store.id, config.logoImage)).imageUrl
      : (config.logo || null);
    await supabaseRequest(`stores?id=eq.${context.store.id}`, {
      method: 'PATCH',
      token: session.access_token,
      headersExtra: { Prefer: 'return=minimal' },
      body: {
        name: config.storeName || 'Mi tienda',
        whatsapp: config.whatsapp || '3212325713',
        currency: config.currency || 'COP',
        logo_url: logoUrl,
        theme: config.theme || 'oscuro',
        catalog_layout: config.catalogLayout || 'tarjetas-ntw',
        primary_color: config.primaryColor || '#111310',
        accent_color: config.accentColor || '#c8f169',
        footer: config.footer || '',
        payment_provider: config.paymentProvider || 'manual',
        payment_config: {
          account: config.paymentAccount || '',
          instructions: config.paymentInstructions || '',
          receipt_whatsapp: config.paymentReceiptWhatsapp !== false,
          stripe_account_id: config.paymentStripeAccountId || ''
        },
        onboarding_complete: true
      }
    });
    return { configured: true, token: session.access_token };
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
    case 'saveProduct': {
      const product = payload.product || {};
      const row = {
        store_id: storeId,
        sku: product.sku,
        name: product.name,
        brand: product.brand || '',
        category: product.category || '',
        variants: product.variants || '',
        description: product.description || '',
        supplier_cost: Number(product.cost) || 0,
        wholesale_price: Number(product.wholesale) || 0,
        retail_price: Number(product.retail) || 0,
        suggested_resale_price: Number(product.resale) || 0,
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
      const remaining = Number(client.balance) - amount;
      if (amount <= 0 || remaining < 0) throw new Error('Monto de abono no válido.');
      await supabaseRequest(`customers?store_id=eq.${storeId}&id=eq.${client.id}`, {
        method: 'PATCH',
        token: payload.token,
        headersExtra: { Prefer: 'return=minimal' },
        body: { balance: remaining }
      });
      const payments = await supabaseRequest('payments?select=*', {
        method: 'POST',
        token: payload.token,
        headersExtra: { Prefer: 'return=representation' },
        body: [{
          store_id: storeId,
          customer_id: client.id,
          amount,
          method: payload.method,
          remaining_balance: remaining
        }]
      });
      return { id: payments?.[0]?.id, client: client.name, phone: client.phone || '', amount, remaining };
    }
    case 'saveConfig': {
      const config = payload.config || {};
      await supabaseRequest(`stores?id=eq.${storeId}`, {
        method: 'PATCH',
        token: payload.token,
        headersExtra: { Prefer: 'return=minimal' },
        body: {
          name: config.storeName,
          whatsapp: config.whatsapp || '',
          currency: config.currency || 'COP',
          logo_url: config.logo || null,
          theme: config.theme || 'oscuro',
          catalog_layout: config.catalogLayout || 'tarjetas-ntw',
          primary_color: config.primaryColor || '#111310',
          accent_color: config.accentColor || '#c8f169',
          footer: config.footer || '',
          payment_provider: config.paymentProvider || 'manual',
          payment_config: {
            account: config.paymentAccount || '',
            instructions: config.paymentInstructions || '',
            receipt_whatsapp: config.paymentReceiptWhatsapp !== false,
            stripe_account_id: config.paymentStripeAccountId || ''
          },
          onboarding_complete: true
        }
      });
      return { config: payload.config };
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
        supplier_cost: Number(product.cost) || 0,
        wholesale_price: Number(product.wholesale) || 0,
        retail_price: Number(product.retail) || 0,
        suggested_resale_price: Number(product.resale) || 0,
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
      const userId = await supabaseUser(payload.token).then(user => user.id);
      const rows = await supabaseRequest('cash_sessions?select=*', {
        method: 'POST',
        token: payload.token,
        headersExtra: { Prefer: 'return=representation' },
        body: [{
          store_id: storeId,
          opened_by: userId,
          opening_cash: Number(payload.openingCash) || 0,
          status: 'open'
        }]
      });
      return { cashSession: rows?.[0] };
    }
    case 'closeCash': {
      const userId = await supabaseUser(payload.token).then(user => user.id);
      await supabaseRequest(`cash_sessions?store_id=eq.${storeId}&id=eq.${payload.cashSessionId}`, {
        method: 'PATCH',
        token: payload.token,
        headersExtra: { Prefer: 'return=minimal' },
        body: {
          closed_by: userId,
          closing_cash: Number(payload.closingCash) || 0,
          expected_cash: Number(payload.expectedCash) || 0,
          difference: Number(payload.closingCash) - Number(payload.expectedCash),
          status: 'closed',
          closed_at: new Date().toISOString()
        }
      });
      return { closed: true };
    }
    case 'sale': {
      const data = await supabaseRequest('rpc/register_sale_atomic', {
        method: 'POST',
        token: payload.token,
        body: {
          p_store_id: storeId,
          p_customer_id: payload.clientId || null,
          p_sale_type: payload.saleType,
          p_payment_method: payload.paymentMethod,
          p_items: payload.items,
          p_cash_session_id: payload.cashSessionId || null
        }
      });
      return {
        saleId: data.sale_number || data.sale_id,
        id: data.sale_number || data.sale_id,
        customer: payload.customer || 'Venta mostrador',
        phone: payload.phone || '',
        products: payload.items,
        total: Number(data.total) || 0,
        cost: Number(data.supplier_cost_total) || 0,
        profit: Number(data.gross_profit) || 0,
        paymentStatus: data.payment_status
      };
    }
    default:
      throw new Error(`Acción Supabase no implementada: ${payload.action}`);
  }
}

export async function getPublicData(tenantSlug) {
  return supabasePublicData(tenantSlug);
}

export async function getAdminData(token) {
  if (!token) throw new Error('Inicia sesión para continuar.');
  return supabaseAdminData(token);
}

export async function postAction(payload) {
  return supabasePostAction(payload);
}
