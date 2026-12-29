import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const output = path.join(root, 'public');

fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const excludedDirs = new Set([
  '.git',
  '.github',
  '.copilot',
  'api',
  'docs',
  'hardware-bridge',
  'scripts',
  'node_modules',
  'public',
  'supabase',
  'backups'
]);

const excludedFiles = new Set([
  '.gitignore',
  '.env',
  'package.json',
  'vercel.json',
  'desktop.ini',
  'token-github-actions-ntw.txt'
]);

function copyEntry(source, destination) {
  const stat = fs.statSync(source);
  if (stat.isDirectory()) {
    const name = path.basename(source);
    if (excludedDirs.has(name)) return;
    fs.mkdirSync(destination, { recursive: true });
    for (const entry of fs.readdirSync(source)) {
      copyEntry(path.join(source, entry), path.join(destination, entry));
    }
    return;
  }
  if (excludedFiles.has(path.basename(source))) return;
  if (/\.env(?:\.|$)/.test(path.basename(source))) return;
  if (/\.(sql|md)$/i.test(source) && path.dirname(source) !== root) return;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

for (const entry of fs.readdirSync(root)) {
  copyEntry(path.join(root, entry), path.join(output, entry));
}

const showcaseSource = path.join(root, 'assets', 'img', 'showcase');
const showcaseRootDest = path.join(root, 'img', 'showcase');
const showcasePublicDest = path.join(output, 'img', 'showcase');
if (fs.existsSync(showcaseSource)) {
  fs.mkdirSync(showcaseRootDest, { recursive: true });
  fs.mkdirSync(showcasePublicDest, { recursive: true });
  for (const entry of fs.readdirSync(showcaseSource)) {
    if (/\.(png|jpe?g|webp|svg)$/i.test(entry)) {
      fs.copyFileSync(path.join(showcaseSource, entry), path.join(showcaseRootDest, entry));
      fs.copyFileSync(path.join(showcaseSource, entry), path.join(showcasePublicDest, entry));
    }
  }
}

const requiredPaths = [
  'index.html',
  'admin/index.html',
  'ingreso/index.html',
  'domicilios/index.html',
  'seguimiento/index.html',
  'service-worker.js'
];

const missingPaths = requiredPaths.filter((relativePath) =>
  !fs.existsSync(path.join(output, relativePath))
);

if (missingPaths.length) {
  throw new Error(`Vercel static output is missing: ${missingPaths.join(', ')}`);
}

console.log('Vercel static output prepared:', output);
