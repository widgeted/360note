import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { PassThrough, Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';

function masterKey(): Buffer {
  if (config.masterKeyB64) {
    const key = Buffer.from(config.masterKeyB64, 'base64');
    if (key.length !== 32) throw new Error('NOTE360_MASTER_KEY must be 32 bytes base64');
    return key;
  }
  if (config.env === 'production') throw new Error('NOTE360_MASTER_KEY is required in production');
  return crypto.createHash('sha256').update('360note-development-master-key').digest();
}

export function validateCryptoConfig(): void {
  masterKey();
}

const KEY = () => masterKey();

/** AES-256-GCM. Format: [version=1][iv 12][tag 16][ciphertext]. */
export function encryptBuffer(plain: Buffer, aad = '360note', key?: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key ?? KEY(), iv);
  cipher.setAAD(Buffer.from(aad));
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([1]), iv, tag, encrypted]);
}

export function decryptBuffer(payload: Buffer, aad = '360note', key?: Buffer): Buffer {
  if (payload.length < 29) throw new Error('Invalid encrypted payload');
  const version = payload[0];
  if (version !== 1 && version !== 2) throw new Error('Unsupported encrypted payload version');
  const iv = payload.subarray(1, 13);
  // v1 stores the tag before the ciphertext; v2 stores it after so both
  // encryption and decryption can run as streams.
  const tag = version === 1 ? payload.subarray(13, 29) : payload.subarray(payload.length - 16);
  const data = version === 1 ? payload.subarray(29) : payload.subarray(13, payload.length - 16);
  if (data.length === 0) throw new Error('Invalid encrypted payload');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key ?? KEY(), iv);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** Streaming AES-256-GCM: [version=2][iv 12][ciphertext][tag 16]. */
export async function encryptFile(inputPath: string, outputPath: string, aad = '360note', key?: Buffer): Promise<number> {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key ?? KEY(), iv);
  cipher.setAAD(Buffer.from(aad));
  const tempPath = `${outputPath}.tmp-${crypto.randomUUID()}`;
  let handle: fsp.FileHandle | null = null;
  try {
    handle = await fsp.open(tempPath, 'wx', 0o600);
    await handle.write(Buffer.from([2]));
    await handle.write(iv);
    for await (const chunk of fs.createReadStream(inputPath, { highWaterMark: 1024 * 1024 })) {
      const output = cipher.update(chunk as Buffer);
      if (output.length) await handle.write(output);
    }
    const final = cipher.final();
    if (final.length) await handle.write(final);
    await handle.write(cipher.getAuthTag());
    await handle.close();
    handle = null;
    // Atomic replace: an interrupted write never truncates the previous
    // attachment or backup, and a live restore may overwrite an existing file.
    await fsp.rename(tempPath, outputPath);
    return (await fsp.stat(outputPath)).size;
  } catch (error) {
    await handle?.close().catch(() => {});
    await fsp.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Streaming AES-256-GCM decryption for both v1 (tag before ciphertext) and v2
 * (tag after ciphertext) payloads. Authenticity is still verified in final():
 * an error is emitted before a consumer can treat the stream as complete.
 */
export function createDecryptStream(aad = '360note', key?: Buffer): Transform {
  const decipherKey = key ?? KEY();
  let version = 0;
  let decipher: crypto.DecipherGCM | null = null;
  let header: Buffer = Buffer.alloc(0);
  let pending: Buffer = Buffer.alloc(0);

  const makeDecipher = (iv: Buffer, tag: Buffer | null) => {
    const next = crypto.createDecipheriv('aes-256-gcm', decipherKey, iv);
    next.setAAD(Buffer.from(aad));
    if (tag) next.setAuthTag(tag);
    return next as crypto.DecipherGCM;
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      try {
        let data = chunk;
        if (!decipher) {
          header = header.length ? Buffer.concat([header, chunk]) : chunk;
          if (header.length < 1) {
            callback();
            return;
          }
          const nextVersion = header[0];
          if (nextVersion === 1) {
            if (header.length < 29) {
              callback();
              return;
            }
            version = 1;
            decipher = makeDecipher(header.subarray(1, 13), header.subarray(13, 29));
            data = header.subarray(29);
          } else if (nextVersion === 2) {
            if (header.length < 13) {
              callback();
              return;
            }
            version = 2;
            decipher = makeDecipher(header.subarray(1, 13), null);
            data = header.subarray(13);
          } else {
            throw new Error('Unsupported encrypted payload version');
          }
          header = Buffer.alloc(0);
        }
        if (version === 1) {
          if (data.length) {
            const output = decipher.update(data);
            if (output.length) this.push(output);
          }
        } else if (data.length) {
          pending = pending.length ? Buffer.concat([pending, data]) : data;
          if (pending.length > 16) {
            const cut = pending.length - 16;
            const output = decipher.update(pending.subarray(0, cut));
            if (output.length) this.push(output);
            pending = pending.subarray(cut);
          }
        }
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
    flush(callback) {
      try {
        if (!decipher) throw new Error('Invalid encrypted payload');
        if (version === 2) {
          if (pending.length !== 16) throw new Error('Invalid encrypted payload');
          decipher.setAuthTag(pending);
        }
        const output = decipher.final();
        if (output.length) this.push(output);
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
  });
}

/** Decrypt a v1 or v2 payload to a file without holding the whole archive. */
export async function decryptFile(inputPath: string, outputPath: string, aad = '360note', key?: Buffer): Promise<void> {
  const tempPath = `${outputPath}.tmp-${crypto.randomUUID()}`;
  try {
    await pipeline(
      fs.createReadStream(inputPath, { highWaterMark: 1024 * 1024 }),
      createDecryptStream(aad, key),
      fs.createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }),
    );
    await fsp.rename(tempPath, outputPath);
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

/** Pipe an encrypted Node stream through AES-GCM decryption. */
export function decryptReadable(source: Readable, aad = '360note', key?: Buffer): Readable {
  const output = new PassThrough();
  void pipeline(source, createDecryptStream(aad, key), output).catch((error) => {
    output.destroy(error as Error);
  });
  return output;
}

export function encryptString(plain: string, aad = '360note'): string {
  return encryptBuffer(Buffer.from(plain, 'utf8'), aad).toString('base64');
}

export function decryptString(payload: string, aad = '360note'): string {
  return decryptBuffer(Buffer.from(payload, 'base64'), aad).toString('utf8');
}

export function sha256(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function randomId(): string {
  return crypto.randomUUID();
}

export function randomDigits(length: number): string {
  let output = '';
  while (output.length < length) output += crypto.randomInt(0, 10).toString();
  return output;
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function generateRecoveryKey(): string {
  const raw = Array.from({ length: 20 }, () => RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)]).join('');
  return raw.match(/.{1,4}/g)!.join('-');
}

export function normalizeRecoveryKey(key: string): string {
  return key.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryKey(key: string): string {
  return crypto
    .createHmac('sha256', config.sessionSecret)
    .update(normalizeRecoveryKey(key))
    .digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

interface SignedTokenPayload {
  typ: string;
  [key: string]: unknown;
  exp: number;
}

type SignedTokenInput = { typ: string; [key: string]: unknown; exp?: number };

export function signToken(payload: SignedTokenInput, ttlSeconds = 300): string {
  const body: SignedTokenPayload = {
    ...payload,
    exp: payload.exp ?? Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', config.sessionSecret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifyToken<T extends Record<string, unknown> = Record<string, unknown>>(token: string): (T & { typ: string; exp: number }) | null {
  const [encoded, signature] = token.split('.');
  if (!encoded || !signature) return null;
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(encoded).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T & { typ: string; exp: number };
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}
