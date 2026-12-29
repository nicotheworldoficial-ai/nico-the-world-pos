const LEFT_PATTERNS = [
  '0001101', '0011001', '0010011', '0111101', '0100011',
  '0110001', '0101111', '0111011', '0110111', '0001011'
];
const LEFT_G_PATTERNS = [
  '0100111', '0110011', '0011011', '0100001', '0011101',
  '0111001', '0000101', '0010001', '0001001', '0010111'
];
const RIGHT_PATTERNS = [
  '1110010', '1100110', '1101100', '1000010', '1011100',
  '1001110', '1010000', '1000100', '1001000', '1110100'
];
const FIRST_DIGIT_PARITY = [
  'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
  'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'
];

export function isValidEan13(value) {
  const digits = String(value || '');
  if (!/^\d{13}$/.test(digits)) return false;
  const sum = [...digits.slice(0, 12)].reduce((total, digit, index) =>
    total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return (10 - sum % 10) % 10 === Number(digits[12]);
}

export function renderEan13Svg(value) {
  const digits = String(value || '');
  if (!isValidEan13(digits)) throw new Error('Se requiere un EAN-13 válido.');

  const parity = FIRST_DIGIT_PARITY[Number(digits[0])];
  let bits = '101';
  for (let index = 0; index < 6; index++) {
    const digit = Number(digits[index + 1]);
    bits += parity[index] === 'L' ? LEFT_PATTERNS[digit] : LEFT_G_PATTERNS[digit];
  }
  bits += '01010';
  for (let index = 7; index < 13; index++) bits += RIGHT_PATTERNS[Number(digits[index])];
  bits += '101';
  if (bits.length !== 95) throw new Error('No se pudo construir el EAN-13.');

  const bars = [...bits].map((bit, index) => {
    if (bit !== '1') return '';
    const guard = index < 3 || (index >= 45 && index < 50) || index >= 92;
    return `<rect x="${11 + index}" y="0" width="1" height="${guard ? 52 : 45}"/>`;
  }).join('');
  return `<svg class="ean13-bars" role="img" aria-label="Código EAN-13 ${digits}" viewBox="0 0 113 52" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges"><g fill="#111">${bars}</g></svg>`;
}
