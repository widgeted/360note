import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createDecryptStream, decryptBuffer, decryptFile, encryptBuffer, encryptFile } from './crypto.js';

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), '360note-crypto-'));
}

describe('crypto', () => {
  it('round-trips v1 buffers', () => {
    const plain = crypto.randomBytes(4096);
    const encrypted = encryptBuffer(plain, 'test:aad');
    expect(encrypted[0]).toBe(1);
    expect(decryptBuffer(encrypted, 'test:aad').equals(plain)).toBe(true);
    expect(() => decryptBuffer(encrypted, 'wrong:aad')).toThrow();
  });

  it('streams v2 files and still reads legacy v1 payloads', async () => {
    const dir = await tempDir();
    try {
      const plainPath = path.join(dir, 'plain.bin');
      const encryptedPath = path.join(dir, 'encrypted.bin');
      const restoredPath = path.join(dir, 'restored.bin');
      const legacyPath = path.join(dir, 'legacy.bin');
      const legacyOut = path.join(dir, 'legacy-out.bin');
      const plain = crypto.randomBytes(2 * 1024 * 1024 + 13);
      await fs.writeFile(plainPath, plain);
      await encryptFile(plainPath, encryptedPath, 'test:file');
      expect((await fs.readFile(encryptedPath))[0]).toBe(2);
      await decryptFile(encryptedPath, restoredPath, 'test:file');
      expect((await fs.readFile(restoredPath)).equals(plain)).toBe(true);
      await expect(decryptFile(encryptedPath, path.join(dir, 'bad.bin'), 'wrong:aad')).rejects.toThrow();
      await expect(fs.stat(path.join(dir, 'bad.bin'))).rejects.toThrow();

      await fs.writeFile(legacyPath, encryptBuffer(plain.subarray(0, 8192), 'test:file'));
      await decryptFile(legacyPath, legacyOut, 'test:file');
      expect((await fs.readFile(legacyOut)).equals(plain.subarray(0, 8192))).toBe(true);

      // Restores may overwrite an attachment that still exists; the write must
      // be atomic and must not terminate the process on EEXIST/ENOSPC.
      const overwrite = path.join(dir, 'overwrite.bin');
      await fs.writeFile(overwrite, 'old contents');
      await encryptFile(plainPath, overwrite, 'test:file');
      await decryptFile(overwrite, overwrite, 'test:file');
      expect((await fs.readFile(overwrite)).equals(plain)).toBe(true);
      await expect(encryptFile(plainPath, path.join(dir, 'missing', 'x.bin'), 'test:file')).rejects.toThrow();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('streams v1 and v2 payloads across arbitrary chunk boundaries and authenticates the tail', async () => {
    const plain = crypto.randomBytes(70_000);
    const v1 = encryptBuffer(plain, 'test:chunk');
    const v2 = Buffer.concat([Buffer.from([2]), v1.subarray(1, 13), v1.subarray(29), v1.subarray(13, 29)]);
    for (const [label, payload] of [['v1', v1], ['v2', v2]] as const) {
      const chunks: Buffer[] = [];
      const source = Readable.from((async function* () {
        for (let index = 0; index < payload.length; index += 7) yield payload.subarray(index, index + 7);
      })());
      const output = createDecryptStream('test:chunk');
      source.pipe(output);
      for await (const chunk of output) chunks.push(Buffer.from(chunk as Buffer));
      expect(Buffer.concat(chunks).equals(plain), label).toBe(true);
    }
    const tampered = Buffer.from(v2);
    tampered[tampered.length - 1] ^= 0xff;
    const bad = createDecryptStream('test:chunk');
    Readable.from([tampered]).pipe(bad);
    await expect((async () => { for await (const _ of bad) { /* drain */ } })()).rejects.toThrow();
    const truncated = v2.subarray(0, v2.length - 3);
    const short = createDecryptStream('test:chunk');
    Readable.from([truncated]).pipe(short);
    await expect((async () => { for await (const _ of short) { /* drain */ } })()).rejects.toThrow();
  });
});
