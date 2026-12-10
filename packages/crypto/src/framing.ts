import { AEAD_TAG_BYTES, type NoiseCipherState } from './noise.ts';

export const MAX_CIPHERTEXT_RECORD_BYTES = 60 * 1024;
export const MAX_PLAINTEXT_RECORD_BYTES = MAX_CIPHERTEXT_RECORD_BYTES - AEAD_TAG_BYTES;
export const RECORD_HEADER_BYTES = 1;
export const MAX_CHUNK_PAYLOAD_BYTES = MAX_PLAINTEXT_RECORD_BYTES - RECORD_HEADER_BYTES;
export const DEFAULT_MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

const EMPTY_AD = Buffer.alloc(0);
const FRAME_SINGLE = 0x01;
const FRAME_CHUNK = 0x02;
const FRAME_CHUNK_END = 0x03;

export interface EncryptedTransportOptions {
  send: NoiseCipherState;
  receive: NoiseCipherState;
  maxMessageBytes?: number;
}

/**
 * Splits logical messages into <= 60 KiB Noise transport records and reassembles them
 * within a strict memory budget. Fails closed on any authentication or framing error.
 */
export class EncryptedTransport {
  private readonly sendCipher: NoiseCipherState;
  private readonly receiveCipher: NoiseCipherState;
  private readonly maxMessageBytes: number;
  private pendingChunks: Buffer[] = [];
  private pendingBytes = 0;
  private closed = false;

  constructor(options: EncryptedTransportOptions) {
    const limit = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
    if (!Number.isSafeInteger(limit) || limit < MAX_CHUNK_PAYLOAD_BYTES || limit > 64 * 1024 * 1024) {
      throw new Error('Invalid maxMessageBytes limit');
    }
    this.sendCipher = options.send;
    this.receiveCipher = options.receive;
    this.maxMessageBytes = limit;
  }

  isClosed(): boolean {
    return this.closed;
  }

  /** Encrypts a logical message into one or more <= 60 KiB Noise ciphertext records. */
  sealMessage(plaintext: Uint8Array): Buffer[] {
    if (this.closed) throw new Error('Encrypted transport is closed');
    if (plaintext.byteLength > this.maxMessageBytes) {
      throw new Error(`Logical message exceeds limit (${plaintext.byteLength} > ${this.maxMessageBytes})`);
    }
    if (plaintext.byteLength <= MAX_CHUNK_PAYLOAD_BYTES) {
      const frame = Buffer.allocUnsafe(RECORD_HEADER_BYTES + plaintext.byteLength);
      frame[0] = FRAME_SINGLE;
      Buffer.from(plaintext).copy(frame, RECORD_HEADER_BYTES);
      return [this.sendCipher.encryptWithAd(EMPTY_AD, frame)];
    }

    const records: Buffer[] = [];
    for (let offset = 0; offset < plaintext.byteLength; offset += MAX_CHUNK_PAYLOAD_BYTES) {
      const end = Math.min(offset + MAX_CHUNK_PAYLOAD_BYTES, plaintext.byteLength);
      const isLast = end === plaintext.byteLength;
      const chunkLen = end - offset;
      const frame = Buffer.allocUnsafe(RECORD_HEADER_BYTES + chunkLen);
      frame[0] = isLast ? FRAME_CHUNK_END : FRAME_CHUNK;
      Buffer.from(plaintext.subarray(offset, end)).copy(frame, RECORD_HEADER_BYTES);
      records.push(this.sendCipher.encryptWithAd(EMPTY_AD, frame));
    }
    return records;
  }

  /**
   * Decrypts one incoming <= 60 KiB Noise record.
   * Returns the complete logical message if finished, or `null` if awaiting more chunks.
   */
  openRecord(ciphertext: Uint8Array): Buffer | null {
    if (this.closed) throw new Error('Encrypted transport is closed');
    if (ciphertext.byteLength < AEAD_TAG_BYTES + RECORD_HEADER_BYTES || ciphertext.byteLength > MAX_CIPHERTEXT_RECORD_BYTES) {
      this.close();
      throw new Error('Invalid encrypted record length');
    }

    let plaintext: Buffer;
    try {
      plaintext = this.receiveCipher.decryptWithAd(EMPTY_AD, ciphertext);
    } catch (error) {
      this.close();
      throw error;
    }

    if (plaintext.byteLength < RECORD_HEADER_BYTES) {
      this.close();
      throw new Error('Missing record frame header');
    }

    const frameType = plaintext[0];
    const body = plaintext.subarray(RECORD_HEADER_BYTES);

    if (frameType === FRAME_SINGLE) {
      if (this.pendingChunks.length > 0) {
        this.close();
        throw new Error('Unexpected single frame while chunked message is incomplete');
      }
      if (body.byteLength > this.maxMessageBytes) {
        this.close();
        throw new Error('Logical message exceeds maximum allowed size');
      }
      return Buffer.from(body);
    }

    if (frameType === FRAME_CHUNK || frameType === FRAME_CHUNK_END) {
      if (frameType === FRAME_CHUNK_END && this.pendingChunks.length === 0) {
        this.close();
        throw new Error('Unexpected chunk end without preceding chunk');
      }
      if (this.pendingBytes + body.byteLength > this.maxMessageBytes) {
        this.close();
        throw new Error('Reassembled message exceeds maximum allowed size');
      }
      this.pendingChunks.push(Buffer.from(body));
      this.pendingBytes += body.byteLength;
      if (frameType === FRAME_CHUNK) {
        return null;
      }
      const complete = Buffer.concat(this.pendingChunks, this.pendingBytes);
      this.pendingChunks = [];
      this.pendingBytes = 0;
      return complete;
    }

    this.close();
    throw new Error(`Unknown encrypted frame type: ${frameType}`);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const chunk of this.pendingChunks) chunk.fill(0);
    this.pendingChunks = [];
    this.pendingBytes = 0;
    this.sendCipher.destroy();
    this.receiveCipher.destroy();
  }
}
