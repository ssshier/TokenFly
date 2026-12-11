import QRCode from 'qrcode';
import { writeFile } from 'node:fs/promises';

export interface TerminalQrOptions {
  /** Use white background + black foreground ANSI sequences for reliable camera scanning on dark/light terminals. */
  ansi?: boolean;
  /** Quiet zone width in QR modules (defaults to 4). */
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
  const margin = options.margin ?? 4;
  const useAnsi = options.ansi ?? Boolean(process.stdout.isTTY);

  const isDark = (row: number, col: number): boolean => {
    if (row < 0 || col < 0 || row >= size || col >= size) return false;
    return Boolean(data[row * size + col]);
  };

  const lines: string[] = [];
  const total = size + margin * 2;
  for (let y = -margin; y < size + margin; y += 2) {
    let row = '';
    let previousBackground: boolean | null = null;
    let previousForeground: boolean | null = null;
    for (let x = -margin; x < size + margin; x++) {
      const top = isDark(y, x);
      const bottom = y + 1 < size + margin ? isDark(y + 1, x) : false;
      if (useAnsi) {
        // Fill the whole terminal cell with a background color. Unlike block glyphs,
        // this also fills terminal font spacing; only mixed cells need a half block.
        if (top !== previousBackground) {
          row += top ? '\u001b[48;2;0;0;0m' : '\u001b[48;2;255;255;255m';
          previousBackground = top;
        }
        if (top === bottom) {
          row += ' ';
        } else {
          if (bottom !== previousForeground) {
            row += bottom ? '\u001b[38;2;0;0;0m' : '\u001b[38;2;255;255;255m';
            previousForeground = bottom;
          }
          row += '▄';
        }
      } else if (top && bottom) row += '█';
      else if (top) row += '▀';
      else if (bottom) row += '▄';
      else row += ' ';
    }
    if (!useAnsi && row.length !== total) {
      row = row.padEnd(total, ' ');
    }
    lines.push(useAnsi ? `${row}\u001b[0m` : row);
  }
  return lines.join('\n');
}

/** Saves a crisp white-margin QR PNG image so users can scan or share without terminal font distortion. */
export async function renderPairingQrPng(text: string): Promise<Buffer> {
  if (!text) throw new Error('QR payload must not be empty');
  return QRCode.toBuffer(text, {
    errorCorrectionLevel: 'M',
    margin: 4,
    scale: 10,
    color: { dark: '#000000ff', light: '#ffffffff' },
  });
}

export async function savePairingQrPng(text: string, filePath: string): Promise<void> {
  const png = await renderPairingQrPng(text);
  await writeFile(filePath, png, { mode: 0o600, flag: 'wx' });
}
