import { describe, it, expect } from 'vitest';
import {
  decryptDatabaseBytes,
  encryptDatabaseBytes,
  generateDatabaseKey,
  isEncryptedDatabaseBytes,
  ENCRYPTED_DB_MAGIC,
} from '../src/core/storage/dbEncryption';

const text = new TextEncoder();
const decodeText = new TextDecoder();

function samplePlaintext(): Uint8Array {
  // Looks like the start of a real SQLite file, plus a recognisable payload.
  return text.encode('SQLite format 3\0' + 'AAPL order data that must stay secret');
}

describe('dbEncryption (whole-file AES-256-GCM)', () => {
  it('encrypts and decrypts back to the original bytes', async () => {
    const key = await generateDatabaseKey();
    const plaintext = samplePlaintext();
    const encrypted = await encryptDatabaseBytes(plaintext, key);
    expect(isEncryptedDatabaseBytes(encrypted)).toBe(true);
    expect(decodeText.decode(encrypted.subarray(0, 8))).toBe(ENCRYPTED_DB_MAGIC);
    expect(await decryptDatabaseBytes(encrypted, key)).toEqual(plaintext);
  });

  it('uses a fresh IV per encryption, so the same bytes encrypt differently', async () => {
    const key = await generateDatabaseKey();
    const plaintext = samplePlaintext();
    const first = await encryptDatabaseBytes(plaintext, key);
    const second = await encryptDatabaseBytes(plaintext, key);
    expect(first).not.toEqual(second);
    expect(await decryptDatabaseBytes(first, key)).toEqual(plaintext);
    expect(await decryptDatabaseBytes(second, key)).toEqual(plaintext);
  });

  it('does not leave the plaintext readable in the ciphertext', async () => {
    const key = await generateDatabaseKey();
    const encrypted = await encryptDatabaseBytes(samplePlaintext(), key);
    const asText = decodeText.decode(encrypted);
    expect(asText).not.toContain('AAPL');
    expect(asText).not.toContain('SQLite format');
  });

  it('refuses to decrypt with a different key', async () => {
    const key = await generateDatabaseKey();
    const otherKey = await generateDatabaseKey();
    const encrypted = await encryptDatabaseBytes(samplePlaintext(), key);
    await expect(decryptDatabaseBytes(encrypted, otherKey)).rejects.toThrow();
  });

  it('refuses to decrypt a tampered file', async () => {
    const key = await generateDatabaseKey();
    const encrypted = await encryptDatabaseBytes(samplePlaintext(), key);
    const tampered = new Uint8Array(encrypted);
    tampered[tampered.length - 1] ^= 0xff;
    await expect(decryptDatabaseBytes(tampered, key)).rejects.toThrow();
  });

  it('reports plaintext bytes as not encrypted and refuses to decrypt them', async () => {
    const key = await generateDatabaseKey();
    const plaintext = samplePlaintext();
    expect(isEncryptedDatabaseBytes(plaintext)).toBe(false);
    expect(isEncryptedDatabaseBytes(new Uint8Array(0))).toBe(false);
    await expect(decryptDatabaseBytes(plaintext, key)).rejects.toThrow(/not encrypted/);
  });

  it('rejects keys that are not 32 bytes', async () => {
    const shortKey = new Uint8Array(16);
    await expect(encryptDatabaseBytes(samplePlaintext(), shortKey)).rejects.toThrow(/32 bytes/);
  });
});
