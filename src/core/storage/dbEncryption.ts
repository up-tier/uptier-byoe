/**
 * Whole-file encryption for the SQLite database file (`uptier-byoe.sqlite`).
 *
 * Why whole-file encryption instead of SQLCipher: the app stores its data with
 * sql.js, a WebAssembly build of SQLite. SQLCipher is a native fork of SQLite
 * and cannot be linked into the sql.js WASM build, so it would not work in the
 * Electron renderer, in the web preview, or in tests. Whole-file AES-256-GCM
 * encryption of the bytes sql.js exports works in all three places because it
 * only needs the WebCrypto API, which is available in Electron (main and
 * renderer), in browsers, and in Node 19+ (tests).
 *
 * File format: magic header `UPDBENC1` (8 bytes) + random IV (12 bytes) +
 * AES-256-GCM ciphertext (the 16-byte auth tag is appended by WebCrypto).
 * The 32-byte key is random per machine. In Electron it is generated once,
 * encrypted with the OS keychain via `safeStorage`, and stored in the user-data
 * folder as `uptier-byoe.key` (see `electron/main.ts`). A copied database file
 * is therefore unreadable without the machine's keychain: the key file is
 * itself keychain-encrypted, and the database bytes are ciphertext.
 *
 * Legacy plaintext databases are still readable: bytes without the magic
 * header are returned unchanged and are re-saved encrypted on the next write.
 * The exported backup file is intentionally plaintext (see `backup.ts`); the
 * app warns about that on export.
 *
 * Key rotation: there is no automatic rotation. To rotate the key, quit the
 * app, export a backup (the backup file is plaintext and does not depend on
 * the key), delete `uptier-byoe.key` and `uptier-byoe.sqlite` from the
 * user-data folder, start the app again (it generates a fresh key and an
 * empty database), and import the backup. Keep the old key file and a copy
 * of the old database until the restore is confirmed: a copy of the old
 * encrypted database can only be opened with the old key.
 *
 * Additional authenticated data (AAD) is deliberately not used. The key is
 * random per machine and the AES-GCM auth tag already authenticates the
 * ciphertext, so binding the ciphertext to a file name or user would require
 * a format change (and a migration with data-loss risk) for marginal gain.
 */

export const ENCRYPTED_DB_MAGIC = 'UPDBENC1';
const ENCRYPTED_DB_MAGIC_BYTES = new TextEncoder().encode(ENCRYPTED_DB_MAGIC);
export const DATABASE_KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;

/**
 * Copy bytes into a fresh `Uint8Array` backed by a plain `ArrayBuffer`.
 * WebCrypto's `BufferSource` parameters require an `ArrayBuffer` (not a
 * `SharedArrayBuffer`), and a plain `Uint8Array` is typed as
 * `Uint8Array<ArrayBufferLike>` under current TypeScript, which the WebCrypto
 * signatures reject. The copy is small (a database file) and keeps every
 * caller able to pass any `Uint8Array`.
 */
function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/** Generate a fresh random 256-bit database key. */
export async function generateDatabaseKey(): Promise<Uint8Array> {
  const key = new Uint8Array(DATABASE_KEY_LENGTH_BYTES);
  globalThis.crypto.getRandomValues(key);
  return key;
}

/** True when the bytes look like an encrypted database file (magic header). */
export function isEncryptedDatabaseBytes(bytes: Uint8Array): boolean {
  return isEncryptedBytesWithMagic(bytes, ENCRYPTED_DB_MAGIC_BYTES);
}

/**
 * Generic magic-header check shared with the other whole-blob envelopes
 * built on this module (the encrypted core app state, stateEncryption.ts,
 * uses the same AES-256-GCM format under a different magic header).
 */
export function isEncryptedBytesWithMagic(bytes: Uint8Array, magicBytes: Uint8Array): boolean {
  if (bytes.length < magicBytes.length) return false;
  return magicBytes.every((byte, index) => bytes[index] === byte);
}

async function importDatabaseKey(key: Uint8Array): Promise<CryptoKey> {
  if (key.length !== DATABASE_KEY_LENGTH_BYTES) {
    throw new Error(
      `Database key must be ${DATABASE_KEY_LENGTH_BYTES} bytes, got ${key.length}.`,
    );
  }
  return globalThis.crypto.subtle.importKey('raw', toArrayBufferView(key), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}

/**
 * Encrypt raw bytes under an explicit magic header. Every call uses a
 * fresh random IV, so two saves of the same plaintext produce different
 * ciphertext. The database envelope and the core-state envelope share
 * this one implementation so the crypto exists exactly once.
 */
export async function encryptBytesWithMagic(
  plaintext: Uint8Array,
  key: Uint8Array,
  magicBytes: Uint8Array,
): Promise<Uint8Array> {
  const cryptoKey = await importDatabaseKey(key);
  const iv = new Uint8Array(IV_LENGTH_BYTES);
  globalThis.crypto.getRandomValues(iv);
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    toArrayBufferView(plaintext),
  );
  const out = new Uint8Array(magicBytes.length + iv.length + ciphertext.byteLength);
  out.set(magicBytes, 0);
  out.set(iv, magicBytes.length);
  out.set(new Uint8Array(ciphertext), magicBytes.length + iv.length);
  return out;
}

/**
 * Decrypt bytes produced by {@link encryptBytesWithMagic}. Throws when
 * the bytes do not carry the magic header, the key is wrong, or the data
 * was tampered with (AES-GCM authentication fails). Callers should treat
 * that as "unreadable".
 */
export async function decryptBytesWithMagic(
  bytes: Uint8Array,
  key: Uint8Array,
  magicBytes: Uint8Array,
): Promise<Uint8Array> {
  if (!isEncryptedBytesWithMagic(bytes, magicBytes)) {
    throw new Error('Bytes are not encrypted (missing magic header).');
  }
  const cryptoKey = await importDatabaseKey(key);
  const iv = bytes.slice(magicBytes.length, magicBytes.length + IV_LENGTH_BYTES);
  const ciphertext = bytes.slice(magicBytes.length + IV_LENGTH_BYTES);
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBufferView(iv) },
    cryptoKey,
    toArrayBufferView(ciphertext),
  );
  return new Uint8Array(plaintext);
}

/**
 * Encrypt raw SQLite bytes. Every call uses a fresh random IV, so two saves
 * of the same database produce different ciphertext.
 */
export async function encryptDatabaseBytes(
  plaintext: Uint8Array,
  key: Uint8Array,
): Promise<Uint8Array> {
  return encryptBytesWithMagic(plaintext, key, ENCRYPTED_DB_MAGIC_BYTES);
}

/**
 * Decrypt bytes produced by {@link encryptDatabaseBytes}. Throws when the
 * bytes are not encrypted, the key is wrong, or the file was tampered with
 * (AES-GCM authentication fails). Callers should treat that as "unreadable".
 */
export async function decryptDatabaseBytes(
  bytes: Uint8Array,
  key: Uint8Array,
): Promise<Uint8Array> {
  if (!isEncryptedDatabaseBytes(bytes)) {
    throw new Error('Database bytes are not encrypted (missing magic header).');
  }
  return decryptBytesWithMagic(bytes, key, ENCRYPTED_DB_MAGIC_BYTES);
}
