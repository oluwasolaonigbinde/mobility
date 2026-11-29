import { sha256 } from "@noble/hashes/sha2.js";

/**
 * Hermes has no WebCrypto. The shared web evidence module (`trip-evidence.ts`) only
 * needs `crypto.subtle.digest("SHA-256", bytes)`, so this provides exactly that,
 * backed by @noble/hashes. Nothing else of `crypto.subtle` is emulated.
 */

type DigestAlgorithm = string | { name: string };
type DigestInput = ArrayBuffer | ArrayBufferView;

function algorithmName(algorithm: DigestAlgorithm): string {
  return (typeof algorithm === "string" ? algorithm : algorithm.name).toUpperCase();
}

function bytesOf(data: DigestInput): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError("digest data must be an ArrayBuffer or a typed array");
}

export async function sha256Digest(algorithm: DigestAlgorithm, data: DigestInput): Promise<ArrayBuffer> {
  if (algorithmName(algorithm) !== "SHA-256")
    throw new Error("Only SHA-256 digests are available in the app");
  const digest = sha256(bytesOf(data));
  return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength) as ArrayBuffer;
}

interface CryptoHost {
  crypto?: { subtle?: { digest?: unknown } } & Record<string, unknown>;
}

/**
 * Adds `crypto.subtle.digest` when the runtime lacks it. A runtime that already has a
 * native digest (Node, browsers) keeps it.
 */
export function installCryptoSubtleShim(host: CryptoHost = globalThis as unknown as CryptoHost): void {
  if (typeof host.crypto?.subtle?.digest === "function") return;
  const cryptoObject = host.crypto ?? {};
  const subtle = { ...(cryptoObject.subtle ?? {}), digest: sha256Digest };
  Object.defineProperty(cryptoObject, "subtle", { value: subtle, configurable: true });
  if (!host.crypto)
    Object.defineProperty(host, "crypto", { value: cryptoObject, configurable: true });
}
