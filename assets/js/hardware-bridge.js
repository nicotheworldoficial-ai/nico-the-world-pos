const BRIDGE_ORIGINS = Object.freeze([
  'http://127.0.0.1:8765',
  'http://localhost:8765'
]);
const REQUEST_TIMEOUT_MS = 1800;

async function bridgeRequest(path, body) {
  let lastError;
  for (const origin of BRIDGE_ORIGINS) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${origin}${path}`, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`El puente local respondió HTTP ${response.status}`);
      return true;
    } catch (error) {
      lastError = error;
    } finally {
      window.clearTimeout(timeout);
    }
  }
  throw new Error(lastError?.name === 'AbortError'
    ? 'El puente local no respondió a tiempo.'
    : 'Puente local apagado o no autorizado por el navegador.');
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
    items
  });
}

export async function requestLocalCashDrawer() {
  return bridgeRequest('/v1/cash-drawer/open', { version: 1, action: 'open' });
}
