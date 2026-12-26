import { CONFIG } from './config.js';

const STORAGE_KEY = 'vapornorte-demo-db-v1';
const seed = {
  config: { storeName: 'Nico the World', initials: 'NTW', adminEmail: '', whatsapp: '', currency: 'COP', footer: 'Precios sujetos a disponibilidad. Venta exclusiva para mayores de edad.', logo: '', theme: 'oscuro', catalogLayout: 'tarjetas-ntw', primaryColor: '#111310', accentColor: '#c8f169', googleClientId: '', onboardingComplete: false },
  products: [
    { sku: 'NTW-001', name: 'Nova Pulse 15K', brand: 'Nova', category: 'Desechables', variants: 'Mango Ice, Blueberry Mint, Sandía', stock: 24, minStock: 5, image: '', cost: 26000, wholesale: 38000, retail: 52000, resale: 55000, status: 'Activo' },
    { sku: 'NTW-002', name: 'Cloudbar Pro', brand: 'Cloudbar', category: 'Desechables', variants: 'Grape Ice, Strawberry Kiwi, Peach', stock: 4, minStock: 5, image: '', cost: 30000, wholesale: 43000, retail: 59000, resale: 62000, status: 'Activo' },
    { sku: 'NTW-003', name: 'Pod Refill 2 ml', brand: 'Vaporesso', category: 'Pods', variants: 'Black, Silver', stock: 18, minStock: 4, image: '', cost: 15000, wholesale: 23000, retail: 32000, resale: 35000, status: 'Activo' },
    { sku: 'NTW-004', name: 'Líquido 30 ml', brand: 'Nasty', category: 'Líquidos', variants: 'Lemon Tart, Cush Man, Slow Blow', stock: 13, minStock: 4, image: '', cost: 22000, wholesale: 32000, retail: 45000, resale: 48000, status: 'Activo' },
    { sku: 'NTW-005', name: 'Resistencia GTX', brand: 'Vaporesso', category: 'Accesorios', variants: '0.6 Ω, 0.8 Ω', stock: 0, minStock: 3, image: '', cost: 9000, wholesale: 14000, retail: 20000, resale: 22000, status: 'Agotado' },
    { sku: 'NTW-006', name: 'Air Max 20K', brand: 'Air', category: 'Desechables', variants: 'Mint, Lychee Ice, Cola', stock: 30, minStock: 6, image: '', cost: 34000, wholesale: 48000, retail: 66000, resale: 70000, status: 'Activo' }
  ],
  sales: [
    { id: 'V-DEMO-01', date: new Date().toISOString(), customer: 'Venta mostrador', phone: '', type: 'Detal', method: 'Efectivo', products: [], total: 104000, cost: 52000, profit: 52000, paymentStatus: 'Pagado' },
    { id: 'V-DEMO-02', date: new Date(Date.now() - 86400000).toISOString(), customer: 'Tienda El Centro', phone: '', type: 'Mayorista', method: 'Nequi', products: [], total: 152000, cost: 104000, profit: 48000, paymentStatus: 'Pagado' }
  ],
  clients: [
    { id: 'C-001', name: 'Tienda El Centro', phone: '573001112233', limit: 500000, balance: 152000, dueDate: '', notes: 'Cliente mayorista' },
    { id: 'C-002', name: 'Vape Shop Norte', phone: '573004445566', limit: 300000, balance: 78000, dueDate: '', notes: '' }
  ],
  payments: [],
  movements: [
    { date: new Date().toISOString(), type: 'Entrada proveedor', sku: 'NTW-001', product: 'Nova Pulse 15K', quantity: 24, detail: 'Inventario inicial de prueba' },
    { date: new Date().toISOString(), type: 'Venta POS', sku: 'NTW-001', product: 'Nova Pulse 15K', quantity: -2, detail: 'V-DEMO-01 · Detal' }
  ]
};

function freshDemo() {
  return JSON.parse(JSON.stringify(seed));
}

async function demoPasswordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 100000, hash: 'SHA-256' }, key, 256);
  return Array.from(new Uint8Array(derived), byte => byte.toString(16).padStart(2, '0')).join('');
}

function demoDB() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const db = JSON.parse(saved);
      if (db.config?.storeName === 'Vapor Norte') db.config.storeName = 'Nico the World';
      db.config = { ...seed.config, ...db.config, initials: db.config?.initials || 'NTW' };
      delete db.config.pin;
      delete db.config.password;
      delete db.config.newPassword;
      delete db.config.setupKey;
      db.config.onboardingComplete = Boolean(db.config.adminEmail && db.config.adminPasswordSalt && db.config.adminPasswordHash);
      return db;
    }
  } catch (error) {
    console.warn('Se reinició el almacenamiento de demostración.', error);
  }
  const initial = freshDemo();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
  return initial;
}

function saveDemo(db) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}

function publicConfig(config) {
  const { pin, adminEmail, password, newPassword, setupKey, adminPasswordSalt, adminPasswordHash, ...safe } = config;
  return safe;
}

function publicProduct(product) {
  const { cost, ...safe } = product;
  return safe;
}

function demoPublic() {
  const db = demoDB();
  return { products: db.products.filter(item => item.status === 'Activo').map(publicProduct), config: publicConfig(db.config), demo: true };
}

function jsonp(params) {
  return new Promise((resolve, reject) => {
    const callback = `__vaporJsonp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const url = new URL(CONFIG.apiUrl);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    url.searchParams.set('callback', callback);
    const script = document.createElement('script');
    const timeout = setTimeout(() => finish(new Error('Tiempo agotado al consultar Apps Script.')), 15000);
    function finish(error, result) {
      clearTimeout(timeout);
      delete window[callback];
      script.remove();
      error ? reject(error) : resolve(result);
    }
    window[callback] = result => finish(null, result);
    script.onerror = () => finish(new Error('No se pudo leer Google Sheets. Revisa la URL y el despliegue de Apps Script.'));
    script.src = url.toString();
    document.head.appendChild(script);
  });
}

export async function getPublicData() {
  if (!CONFIG.apiUrl.trim()) return demoPublic();
  const result = await jsonp({ action: 'publicData' });
  if (!result.ok) throw new Error(result.error || 'Error al leer el catálogo.');
  return { ...result, demo: false };
}

export async function getAdminData(token) {
  if (!CONFIG.apiUrl.trim()) {
    if (!token) throw new Error('Sesión de demostración no válida.');
    const db = demoDB();
    const config = { ...db.config };
    delete config.pin;
    delete config.password;
    delete config.newPassword;
    delete config.setupKey;
    delete config.adminPasswordSalt;
    delete config.adminPasswordHash;
    return { ...db, config, demo: true };
  }
  const result = await jsonp({ action: 'adminData', token });
  if (!result.ok) throw new Error(result.error || 'No se pudo cargar el panel.');
  return { ...result.data, demo: false };
}

export async function postAction(payload) {
  if (!CONFIG.apiUrl.trim()) return demoAction(payload);
  const requestId = crypto.randomUUID();
  const request = { ...payload, requestId };
  try {
    await fetch(CONFIG.apiUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(request)
    });
  } catch (error) {
    throw new Error(`No se pudo enviar la operación a Apps Script: ${error.message}`);
  }
  const statusAction = ['onboard', 'login', 'googleLogin', 'logout'].includes(payload.action) ? 'loginStatus' : 'operationStatus';
  const statusParams = { action: statusAction, requestId };
  if (!['onboard', 'login', 'googleLogin', 'logout'].includes(payload.action)) statusParams.token = payload.token;
  const status = await jsonp(statusParams);
  if (!status.ok) throw new Error(status.error || 'No se pudo consultar el resultado.');
  const operation = status.operation;
  if (!operation || !operation.ok) throw new Error(operation?.error || 'La operación fue rechazada.');
  return operation.result;
}

async function demoAction(payload) {
  const db = demoDB();
  if (payload.action === 'onboard') {
    const config = payload.config || {};
    if (!String(config.adminEmail || '').includes('@') || String(config.password || '').length < 12) {
      throw new Error('En la demostración, ingresa un correo válido y una contraseña de al menos 12 caracteres.');
    }
    const salt = crypto.randomUUID();
    const hash = await demoPasswordHash(config.password, salt);
    if (config.logoImage) {
      config.logo = `data:${config.logoImage.type};base64,${config.logoImage.data}`;
      delete config.logoImage;
    }
    delete config.password;
    db.config = { ...db.config, ...config, adminPasswordSalt: salt, adminPasswordHash: hash, onboardingComplete: true };
    saveDemo(db);
    return { configured: true };
  }
  if (payload.action === 'login') {
    if (!String(payload.email || '').includes('@') || String(payload.password || '').length < 12) {
      throw new Error('Ingresa un correo válido y una contraseña de al menos 12 caracteres.');
    }
    const expected = db.config.adminPasswordHash;
    const salt = db.config.adminPasswordSalt;
    if (!expected || String(payload.email).trim().toLowerCase() !== String(db.config.adminEmail).trim().toLowerCase() ||
        await demoPasswordHash(payload.password, salt) !== expected) {
      throw new Error('Correo o contraseña incorrectos.');
    }
    return { token: 'demo-session' };
  }
  if (payload.action === 'googleLogin') throw new Error('Google Sign-In solo está disponible al conectar Apps Script.');
  if (!payload.token) throw new Error('Inicia sesión para continuar.');

  switch (payload.action) {
    case 'saveProduct': {
      const product = { ...payload.product };
      const index = db.products.findIndex(item => item.sku === product.sku);
      if (index >= 0) {
        const oldStock = Number(db.products[index].stock) || 0;
        db.products[index] = product;
        const delta = Number(product.stock) - oldStock;
        if (delta) db.movements.unshift({ date: new Date().toISOString(), type: 'Ajuste stock', sku: product.sku, product: product.name, quantity: delta, detail: 'Ajuste desde inventario' });
      } else {
        db.products.push(product);
        if (Number(product.stock) > 0) db.movements.unshift({ date: new Date().toISOString(), type: 'Entrada proveedor', sku: product.sku, product: product.name, quantity: Number(product.stock), detail: 'Producto creado' });
      }
      saveDemo(db);
      return { product };
    }
    case 'uploadImage':
      return { imageUrl: `data:${payload.image.type};base64,${payload.image.data}` };
    case 'setStatus': {
      const product = db.products.find(item => item.sku === payload.sku);
      if (!product) throw new Error('Producto no encontrado.');
      product.status = payload.status;
      saveDemo(db);
      return { sku: product.sku, status: product.status };
    }
    case 'deleteProduct':
      db.products = db.products.filter(item => item.sku !== payload.sku);
      saveDemo(db);
      return { sku: payload.sku };
    case 'importProducts': {
      let imported = 0;
      payload.products.forEach(product => {
        const index = db.products.findIndex(item => item.sku === product.sku);
        if (index >= 0) db.products[index] = product;
        else db.products.push(product);
        db.movements.unshift({ date: new Date().toISOString(), type: 'Entrada proveedor', sku: product.sku, product: product.name, quantity: Number(product.stock) || 0, detail: 'Importación por lote' });
        imported++;
      });
      saveDemo(db);
      return { imported };
    }
    case 'saveClient': {
      const client = { ...payload.client, id: payload.client.id || `C-${Date.now()}`, balance: 0 };
      db.clients.push(client);
      saveDemo(db);
      return { client };
    }
    case 'payment': {
      const client = db.clients.find(item => item.id === payload.clientId);
      if (!client) throw new Error('Cliente no encontrado.');
      const amount = Number(payload.amount);
      if (amount <= 0 || amount > client.balance) throw new Error('Monto de abono no válido.');
      client.balance -= amount;
      const payment = { id: `A-${Date.now()}`, clientId: client.id, client: client.name, date: new Date().toISOString(), amount, method: payload.method, remaining: client.balance };
      db.payments.unshift(payment);
      db.movements.unshift({ date: payment.date, type: 'Abono', sku: '', product: client.name, quantity: amount, detail: `${payment.id} · ${payment.method}` });
      if (client.balance === 0) db.sales.filter(sale => sale.customer === client.name && sale.paymentStatus === 'Pendiente').forEach(sale => { sale.paymentStatus = 'Pagado'; });
      saveDemo(db);
      return { ...payment, phone: client.phone };
    }
    case 'saveConfig':
      {
      const config = { ...payload.config };
      const newPassword = String(config.newPassword || '');
      delete config.newPassword;
      if (newPassword) {
        if (newPassword.length < 12 || newPassword.length > 256) throw new Error('La contraseña debe tener entre 12 y 256 caracteres.');
        const salt = crypto.randomUUID();
        db.config.adminPasswordSalt = salt;
        db.config.adminPasswordHash = await demoPasswordHash(newPassword, salt);
      }
      db.config = { ...db.config, ...config };
      saveDemo(db);
      return { config: publicConfig(db.config) };
      }
    case 'logout':
      return { loggedOut: true };
    case 'sale': {
      let total = 0;
      let cost = 0;
      let creditClient = null;
      const sold = payload.items.map(item => {
        const product = db.products.find(row => row.sku === item.sku);
        if (!product || product.status !== 'Activo') throw new Error('Producto no disponible.');
        if (Number(item.quantity) > product.stock) throw new Error(`Stock insuficiente: ${product.name}.`);
        product.stock -= Number(item.quantity);
        const unitPrice = payload.saleType === 'Mayorista' ? product.wholesale : product.retail;
        const line = { sku: product.sku, name: product.name, variant: item.variant, quantity: Number(item.quantity), unitPrice, subtotal: unitPrice * Number(item.quantity) };
        total += line.subtotal;
        cost += product.cost * line.quantity;
        db.movements.unshift({ date: new Date().toISOString(), type: 'Venta POS', sku: product.sku, product: product.name, quantity: -line.quantity, detail: `${line.variant} · ${payload.saleType}` });
        return line;
      });
      if (payload.paymentMethod === 'Crédito') {
        const client = db.clients.find(row => row.id === payload.clientId);
        if (!client || client.balance + total > client.limit) throw new Error('Cliente no válido o cupo de crédito insuficiente.');
        client.balance += total;
        creditClient = client;
      }
      const sale = { id: `V-${Date.now()}`, date: new Date().toISOString(), customer: creditClient?.name || payload.customer || 'Venta mostrador', phone: creditClient?.phone || payload.phone || '', type: payload.saleType, method: payload.paymentMethod, products: sold, total, cost, profit: total - cost, paymentStatus: payload.paymentMethod === 'Crédito' ? 'Pendiente' : 'Pagado' };
      db.sales.unshift(sale);
      saveDemo(db);
      return sale;
    }
    default: throw new Error('Acción de demostración no implementada.');
  }
}
