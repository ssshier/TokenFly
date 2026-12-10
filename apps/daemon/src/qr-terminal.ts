import QRCode from 'qrcode';

export interface TerminalQrOptions {
  /** Use white background + black foreground ANSI sequences for reliable camera scanning on dark/light terminals. */
  ansi?: boolean;
  /** Quiet zone width in QR modules (defaults to 2). */
  margin?: number;
}

/**
 * Renders a UTF-8 half-block QR code suitable for displaying in a desktop terminal
 * so the Android TokenFly app can scan the pairing URI directly with its camera.
 */
export function renderTerminalQr(text: string, options: TerminalQrOptions = {}): string {
  if (!text) throw new Error('QR payload must not be empty');
  const qr = QRCode.create(text, { errorCorrectionLevel: 'L' });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const margin = options.margin ?? 3;
  const useAnsi = options.ansi ?? Boolean(process.stdout.isTTY);

  const isDark = (row: number, col: number): boolean => {
    if (row < 0 || col < 0 || row >= size || col >= size) return false;
    return Boolean(data[row * size + col]);
  };

  const lines: string[] = [];
  const total = size + margin * 2;
  for (let y = -margin; y < size + margin; y += 2) {
    let row = '';
    for (let x = -margin; x < size + margin; x++) {
      const top = isDark(y, x);
      const bottom = y + 1 < size + margin ? isDark(y + 1, x) : false;
      if (top && bottom) row += '█';
      else if (top) row += '▀';
      else if (bottom) row += '▄';
      else row += ' ';
    }
    if (row.length !== total) {
      row = row.padEnd(total, ' ');
    }
    lines.push(useAnsi ? `\u001b[107m\u001b[30m${row}\u001b[0m` : row);
  }
  return lines.join('\n');
}

/** Saves a crisp white-margin QR PNG image so users can scan or share without terminal font distortion. */
export async function savePairingQrPng(text: string, filePath: string): Promise<void> {
  if (!text) throw new Error('QR payload must not be empty');
  await QRCode.toFile(filePath, text, {
    errorCorrectionLevel: 'L',
    margin: 2,
    width: 420,
    color: { dark: '#000000ff', light: '#ffffffff' },
  });
}
