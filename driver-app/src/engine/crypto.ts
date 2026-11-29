import { gcm } from "@noble/ciphers/aes.js";
import { bytesToHex, bytesToUtf8, hexToBytes, utf8ToBytes } from "@noble/ciphers/utils.js";

/**
 * Queue encryption (contract §11 item 7): AES-256-GCM from @noble/ciphers under a
 * per-driver key that lives only in the phone's secure storage. Hermes has no
 * WebCrypto, so the web queue's `crypto.subtle` calls are replaced by this module;
 * the record binding (owner, kind, trip, storage key as additional data) is the same.
 */

/** The randomness the engine needs; the app binds expo-crypto, Jest binds node:crypto. */
export interface RandomSource {
  randomUUID(): string;
  randomBytes(length: number): Uint8Array;
}

/** A small secret store; the app binds expo-secure-store (Android Keystore-backed). */
export interface SecretStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  deleteItem(key: string): Promise<void>;
}

export const QUEUE_KEY_BYTES = 32;
const NONCE_BYTES = 12;

export function queueKeyName(driverId: string): string {
  // expo-secure-store keys allow only letters, digits, ".", "-" and "_".
  return `cardvert.queue-key.${driverId.replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

export async function loadQueueKey(secrets: SecretStore, driverId: string): Promise<Uint8Array | null> {
  const stored = await secrets.getItem(queueKeyName(driverId));
  if (!stored) return null;
  if (!/^[0-9a-f]{64}$/.test(stored)) return null;
  return hexToBytes(stored);
}

export async function createQueueKey(
  secrets: SecretStore,
  random: RandomSource,
  driverId: string,
): Promise<Uint8Array> {
  const key = random.randomBytes(QUEUE_KEY_BYTES);
  if (key.length !== QUEUE_KEY_BYTES) throw new Error("The queue key could not be created");
  await secrets.setItem(queueKeyName(driverId), bytesToHex(key));
  return key;
}

export async function deleteQueueKey(secrets: SecretStore, driverId: string): Promise<void> {
  await secrets.deleteItem(queueKeyName(driverId));
}

export interface Sealed {
  iv: Uint8Array;
  ciphertext: Uint8Array;
}

export function sealJson(
  key: Uint8Array,
  random: RandomSource,
  additionalData: string,
  value: unknown,
): Sealed {
  const iv = random.randomBytes(NONCE_BYTES);
  if (iv.length !== NONCE_BYTES) throw new Error("The record nonce could not be created");
  const ciphertext = gcm(key, iv, utf8ToBytes(additionalData)).encrypt(
    utf8ToBytes(JSON.stringify(value)),
  );
  return { iv, ciphertext };
}

/** Throws when the key, the binding or the bytes do not match (tampering, wrong driver). */
export function openJson<T>(key: Uint8Array, additionalData: string, sealed: Sealed): T {
  const plaintext = gcm(key, sealed.iv, utf8ToBytes(additionalData)).decrypt(sealed.ciphertext);
  return JSON.parse(bytesToUtf8(plaintext)) as T;
}
