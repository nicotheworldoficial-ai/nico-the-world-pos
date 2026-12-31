const BRIDGE_ORIGIN = 'http://127.0.0.1:8765';
const REQUEST_TIMEOUT_MS = 6500;

function createBridgeError(message, safeFallback) {
  const error = new Error(message);
  error.safeFallback = safeFallback;
  return error;
}

async function bridgeRequest(path, body) {
  const healthController = new AbortController();
  const healthTimeout = window.setTimeout(() => healthController.abort(), REQUEST_TIMEOUT_MS);
  try {
    const health = await fetch(`${BRIDGE_ORIGIN}/health`, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: healthController.signal
    });
    if (!health.ok) throw new Error(`El puente local respondió HTTP ${health.status}`);
  } catch {
    throw createBridgeError('Puente local apagado o no autorizado por el navegador.', true);
  } finally {
    window.clearTimeout(healthTimeout);
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${BRIDGE_ORIGIN}${path}`, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-NTW-Bridge-Request': 'v1'
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!response.ok) {
      const result = await response.json();
      throw createBridgeError(
        result.error || `El puente local respondió HTTP ${response.status}`,
        response.status < 500 || result.safeFallback === true
      );
    }
    return true;
  } catch (error) {
    if (typeof error?.safeFallback === 'boolean') throw error;
    throw createBridgeError(
      error?.name === 'AbortError'
        ? 'El puente tardó en confirmar la orden.'
        : 'No se pudo confirmar el resultado del puente local.',
      false
    );
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function tryPrintViaLocalBridge(sale) {
  const items = (sale.products || []).map(item => ({
    name: String(item.name || item.sku || '').slice(0, 120),
    variant: String(item.variant || '').slice(0, 80),
    quantity: Math.max(1, Number(item.quantity) || 1),
    unitPrice: Math.max(0, Number(item.unitPrice) || 0),
    total: Math.max(0, Number(item.subtotal) || 0)
  }));
  return bridgeRequest('/v1/print', {
    version: 1,
    format: 'receipt',
    paperWidth: ['58', '80'].includes(document.body.dataset.receiptPaperWidth)
      ? Number(document.body.dataset.receiptPaperWidth)
      : 80,
    receiptNumber: String(sale.saleId || sale.id || '').slice(0, 40),
    total: Math.max(0, Number(sale.total) || 0),
    observation: String(sale.observation || '').slice(0, 500),
    items
  });
}

export async function requestLocalCashDrawer() {
  return bridgeRequest('/v1/cash-drawer/open', { version: 1, action: 'open' });
}
