import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createBridgeServer } from '../server.mjs';

const origin = 'https://nicotheworldoficial-ai.github.io';
const config = {
  port: 8765,
  allowedOrigins: [origin],
  printer: { host: '192.168.1.50', port: 9100, paperWidth: 80, drawerPin: 0 }
};

async function withBridge(transport, action) {
  const server = createBridgeServer({ config, transport });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  try {
    await action(`http://127.0.0.1:${address.port}`);
  } finally {
    server.close();
    await once(server, 'close');
  }
}

function headers(requestOrigin = origin) {
  return {
    Origin: requestOrigin,
    'Content-Type': 'application/json',
    'X-NTW-Bridge-Request': 'v1'
  };
}

test('rejects origins outside the exact allowlist without printing', async () => {
  let sent = false;
  await withBridge(async () => { sent = true; }, async base => {
    const response = await fetch(`${base}/v1/print`, {
      method: 'POST',
      headers: headers('https://untrusted.example'),
      body: JSON.stringify({ version: 1, format: 'receipt', paperWidth: 80, total: 0, items: [{ quantity: 1 }] })
    });
    assert.equal(response.status, 403);
    assert.equal(sent, false);
  });
});

test('sends a validated thermal receipt through the configured adapter', async () => {
  let output;
  await withBridge(async bytes => { output = bytes; }, async base => {
    const response = await fetch(`${base}/v1/print`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        version: 1, format: 'receipt', paperWidth: 58, receiptNumber: 'V-1', total: 12500,
        observation: 'Entrega en portería\nLlamar antes de salir',
        items: [{ name: 'Cafe con leche', variant: '', quantity: 1, unitPrice: 12500, total: 12500 }]
      })
    });
    assert.equal(response.status, 200);
    assert.match(output.toString('ascii'), /Cafe con leche/);
    assert.match(output.toString('ascii'), /OBSERVACION/);
    assert.match(output.toString('ascii'), /Entrega en porteria/);
    assert.match(output.toString('ascii'), /Llamar antes\nde salir/);
    assert.match(output.toString('ascii'), /\.{20,}/);
    assert.match(output.toString('ascii'), /TOTAL/);
  });
});

test('only opens the cash drawer through the explicit open endpoint action', async () => {
  let output;
  await withBridge(async bytes => { output = bytes; }, async base => {
    const rejected = await fetch(`${base}/v1/cash-drawer/open`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ version: 1 })
    });
    assert.equal(rejected.status, 400);
    assert.equal(output, undefined);
    const accepted = await fetch(`${base}/v1/cash-drawer/open`, {
      method: 'POST', headers: headers(), body: JSON.stringify({ version: 1, action: 'open' })
    });
    assert.equal(accepted.status, 200);
    assert.deepEqual([...output], [0x1b, 0x70, 0, 0x19, 0xfa]);
  });
});

test('rejects print requests without the non-simple bridge header', async () => {
  await withBridge(async () => assert.fail('transport must not run'), async base => {
    const response = await fetch(`${base}/v1/print`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, format: 'receipt', paperWidth: 80, total: 1, items: [{ quantity: 1, unitPrice: 1, total: 1 }] })
    });
    assert.equal(response.status, 403);
  });
});

test('rejects invalid receipt dimensions and public printer addresses', async () => {
  let sent = false;
  await withBridge(async () => { sent = true; }, async base => {
    const response = await fetch(`${base}/v1/print`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        version: 1, format: 'receipt', paperWidth: 120, total: 10,
        items: [{ name: 'Producto', quantity: 1, unitPrice: 10, total: 10 }]
      })
    });
    assert.equal(response.status, 400);
    assert.equal(sent, false);
  });
  assert.throws(() => createBridgeServer({
    config: { ...config, printer: { ...config.printer, host: '8.8.8.8' } },
    transport: async () => assert.fail('transport must not run')
  }), /IPv4 privada/);
});
