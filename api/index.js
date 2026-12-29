const fs = require('node:fs');
const path = require('node:path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mjs': 'text/javascript; charset=utf-8'
};

module.exports = (request, response) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, 'https://placeholder.local').pathname);
  } catch {
    response.statusCode = 400;
    response.end('Ruta inválida');
    return;
  }
  let relative = pathname.replace(/^\/+/, '');
  if (!relative) relative = 'index.html';
  else if (relative.endsWith('/')) relative += 'index.html';
  else if (!path.posix.extname(relative)) relative += '/index.html';

  const root = process.cwd();
  const filePath = path.resolve(root, relative);
  if (!filePath.startsWith(path.resolve(root) + path.sep)) {
    response.statusCode = 403;
    response.end('Acceso denegado');
    return;
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    response.statusCode = 404;
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.end('No encontrado');
    return;
  }
  response.statusCode = 200;
  response.setHeader('Content-Type', MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream');
  response.setHeader('Cache-Control', filePath.endsWith('service-worker.js')
    ? 'no-cache, no-store, must-revalidate'
    : 'public, max-age=300, must-revalidate');
  response.end(fs.readFileSync(filePath));
};
