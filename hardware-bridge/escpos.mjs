const MAX_ITEMS = 100;
const MAX_AMOUNT = 1_000_000_000;

function assertAmount(value, label) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT) {
    throw new TypeError(`${label} no válido.`);
  }
  return amount;
}

function printable(value, maxLength) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function wrapLine(value, width) {
  const words = printable(value, 1200).split(' ').filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (word.length > width) {
      if (line) lines.push(line);
      line = '';
      for (let offset = 0; offset < word.length; offset += width) {
        const segment = word.slice(offset, offset + width);
        if (segment.length === width) lines.push(segment);
        else line = segment;
      }
      continue;
    }
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function money(value) {
  return `$${new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(value)}`;
}

function validateReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || receipt.version !== 1 || receipt.format !== 'receipt') {
    throw new TypeError('Formato de recibo no válido.');
  }
  if (![58, 80].includes(Number(receipt.paperWidth))) throw new TypeError('Ancho de papel no válido.');
  if (receipt.observation !== undefined
    && (typeof receipt.observation !== 'string' || receipt.observation.length > 500)) {
    throw new TypeError('Observación del recibo no válida.');
  }
  if (!Array.isArray(receipt.items) || receipt.items.length < 1 || receipt.items.length > MAX_ITEMS) {
    throw new TypeError('La cantidad de líneas del recibo no es válida.');
  }
  assertAmount(receipt.total, 'Total');
  for (const item of receipt.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError('Línea de recibo no válida.');
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) throw new TypeError('Cantidad de producto no válida.');
    assertAmount(item.unitPrice, 'Precio unitario');
    assertAmount(item.total, 'Subtotal');
  }
}

export function buildReceiptBytes(receipt) {
  validateReceipt(receipt);
  const width = Number(receipt.paperWidth) === 58 ? 32 : 48;
  const parts = [];
  const command = (...values) => parts.push(Buffer.from(values));
  const add = value => {
    for (const line of wrapLine(value, width)) parts.push(Buffer.from(`${line}\n`, 'ascii'));
  };
  const amountLine = (left, right) => {
    const a = printable(left, width);
    const b = printable(right, width);
    const gap = Math.max(1, width - a.length - b.length);
    add(`${a}${' '.repeat(gap)}${b}`);
  };

  command(0x1b, 0x40);
  command(0x1b, 0x61, 0x01);
  command(0x1b, 0x45, 0x01);
  add('NICO THE WORLD POS');
  command(0x1b, 0x45, 0x00);
  add(`Recibo: ${printable(receipt.receiptNumber, 40) || 'POS'}`);
  command(0x1b, 0x61, 0x00);
  add('.'.repeat(width));

  for (const item of receipt.items) {
    add(`${item.quantity} x ${item.name || 'Producto'}${item.variant ? ` / ${item.variant}` : ''}`);
    amountLine(`${money(assertAmount(item.unitPrice, 'Precio unitario'))} c/u`, money(assertAmount(item.total, 'Subtotal')));
  }

  const observation = printable(receipt.observation || '', 500);
  if (observation) {
    add('.'.repeat(width));
    add('OBSERVACION');
    for (const line of wrapLine(observation, width)) add(line);
  }
  add('.'.repeat(width));
  command(0x1b, 0x45, 0x01);
  amountLine('TOTAL', money(assertAmount(receipt.total, 'Total')));
  command(0x1b, 0x45, 0x00);
  command(0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x01);
  return Buffer.concat(parts);
}

export function buildCashDrawerBytes(drawerPin) {
  if (![0, 1].includes(Number(drawerPin))) throw new TypeError('Pin del cajón no válido.');
  return Buffer.from([0x1b, 0x70, Number(drawerPin), 0x19, 0xfa]);
}
