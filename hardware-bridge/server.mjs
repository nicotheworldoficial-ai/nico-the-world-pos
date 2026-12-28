import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCashDrawerBytes, buildReceiptBytes } from './escpos.mjs';

const MAX_BODY_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 5000;

class BridgeError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::ffff:127.0.0.1';
}

function validateConfig(config) {
  if (!config || typeof config !== 'object' || !Array.isArray(config.allowedOrigins) || config.allowedOrigins.length === 0) {
    throw new Error('Configura al menos un origen permitido en config.json.');
  }
  for (const origin of config.allowedOrigins) {
    let url;
    try { url = new URL(origin); } catch { throw new Error('La allowlist contiene un origen no válido.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin || origin === 'null') {
      throw new Error('La allowlist debe contener orígenes exactos, sin rutas ni comodines.');
    }
  }
  if (!Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) {
    throw new Error('El puerto del puente debe estar entre 1024 y 65535.');
  }
  const printer = config.printer;
  if (!printer || typeof printer.host !== 'string' || !/^[a-zA-Z0-9.-]{1,253}$/.test(printer.host)
      || !Number.isInteger(printer.port) || printer.port < 1 || printer.port > 65535
      || ![58, 80].includes(Number(printer.paperWidth)) || ![0, 1].includes(Number(printer.drawerPin))) {
    throw new Error('La configuración de la impresora o del cajón no es válida.');
  }
  if (isIP(printer.host) !== 4 || !isPrivateIPv4(printer.host)) {
    throw new Error('La impresora debe configurarse con una dirección IPv4 privada.');
  }
  return config;
}

function isPrivateIPv4(address) {
  const parts = address.split('.').map(Number);
  return parts[0] === 10
    || parts[0] === 192 && parts[1] === 168
    || parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}

async function sendRawToPrinter(bytes, printer) {
  await new Promise((resolvePromise, rejectPromise) => {
    const socket = createConnection({ host: printer.host, port: printer.port, timeout: REQUEST_TIMEOUT_MS });
    let settled = false;
    let connected = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error.safeFallback = !connected;
      rejectPromise(error);
    };
    socket.once('connect', () => {
      connected = true;
      socket.end(bytes, () => {
        if (settled) return;
        settled = true;
        resolvePromise();
      });
    });
    socket.once('error', fail);
    socket.once('timeout', () => fail(new Error('Tiempo de conexión agotado con la impresora.')));
  });
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  if ((request.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new BridgeError(415, 'El puente solo acepta application/json.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new BridgeError(413, 'La solicitud excede el tamaño permitido.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BridgeError(400, 'El JSON de la solicitud no es válido.');
  }
}

export function createBridgeServer({ config, transport = sendRawToPrinter }) {
  validateConfig(config);
  const allowedOrigins = new Set(config.allowedOrigins);
  return createServer(async (request, response) => {
    if (!isLoopback(request.socket.remoteAddress)) {
      sendJson(response, 403, { error: 'Solo se aceptan conexiones locales.' });
      return;
    }
    const origin = request.headers.origin;
    if (!allowedOrigins.has(origin)) {
      sendJson(response, 403, { error: 'Origen no autorizado.' });
      return;
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-NTW-Bridge-Request');
    response.setHeader('Access-Control-Allow-Private-Network', 'true');
    response.setHeader('Cache-Control', 'no-store');

    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === 'GET' && request.url === '/health') {
      sendJson(response, 200, { ok: true, version: 1, printerConfigured: true });
      return;
    }
    if (request.method !== 'POST' || !['/v1/print', '/v1/cash-drawer/open'].includes(request.url)) {
      sendJson(response, 404, { error: 'Ruta no disponible.' });
      return;
    }
    if (request.headers['x-ntw-bridge-request'] !== 'v1') {
      sendJson(response, 403, { error: 'Falta la confirmación de solicitud del puente.' });
      return;
    }

    try {
      const body = await readJson(request);
      if (request.url === '/v1/print') {
        await transport(buildReceiptBytes(body), config.printer);
        sendJson(response, 200, { ok: true });
        return;
      }
      if (!body || body.version !== 1 || body.action !== 'open') {
        throw new BridgeError(400, 'La apertura del cajón requiere la acción explícita open.');
      }
      await transport(buildCashDrawerBytes(config.printer.drawerPin), config.printer);
      sendJson(response, 200, { ok: true });
    } catch (error) {
      if (error instanceof BridgeError) {
        sendJson(response, error.status, { error: error.message });
      } else if (error instanceof TypeError) {
        sendJson(response, 400, { error: error.message });
      } else {
        console.error('Falló la comunicación con la impresora ESC/POS.');
        sendJson(response, 503, {
          error: 'No se pudo confirmar la impresión.',
          safeFallback: error.safeFallback === true
        });
      }
    }
  });
}

async function loadConfig(configPath) {
  const content = await readFile(configPath, 'utf8');
  return validateConfig(JSON.parse(content));
}

async function main() {
  const argumentIndex = process.argv.indexOf('--config');
  const configPath = argumentIndex >= 0
    ? resolve(process.argv[argumentIndex + 1] || '')
    : resolve('config.json');
  const config = await loadConfig(configPath);
  const server = createBridgeServer({ config });
  server.listen(config.port, '127.0.0.1', () => {
    console.info(`NTW Hardware Bridge escuchando en 127.0.0.1:${config.port}.`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
    && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch(error => {
    console.error(`No se pudo iniciar el puente: ${error.message}`);
    process.exitCode = 1;
  });
}
