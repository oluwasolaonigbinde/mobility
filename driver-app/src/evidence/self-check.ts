import { bytesToHex, hexToBytes } from "@noble/ciphers/utils.js";
import { watDay } from "@web/lib/driver/daily-earnings";
import { formatMoney } from "@web/lib/format";
import vectors from "@web/lib/trips/trip-evidence-v2-vectors.json";
import { batchPayloadHash, buildEvidenceManifest } from "@web/lib/trips/trip-evidence";
import { openJson, sealJson, type RandomSource } from "../engine/crypto";

/**
 * On-phone conformance checks (contract AC1). Jest proves the engine on Node; these
 * prove, on this phone's own JavaScript engine, the few things Node can't vouch for:
 * the evidence hash, the queue's encryption, 64-bit byte writes and the shared money
 * and date formatting. The Phone check screen shows the result. Each check fails
 * closed: anything unexpected, including a thrown error, is a "No".
 */

export interface SelfCheck {
  id: "evidence" | "queue_cipher" | "int64_bytes" | "formatters";
  ok: boolean;
  /** What to tell the driver (and support) when this check fails. */
  message: string;
}

/** The shared web evidence module must reproduce the shared vectors on this phone. */
export async function evidenceSelfCheck(): Promise<boolean> {
  try {
    const payloadHash = await batchPayloadHash(vectors.batch.pings);
    if (payloadHash !== vectors.batch.payload_hash) return false;
    const manifest = await buildEvidenceManifest(
      vectors.trip_id,
      [
        {
          batch_sequence: vectors.batch.batch_sequence,
          idempotency_key: vectors.batch.idempotency_key,
          payload_hash_version: 2,
          payload_hash: payloadHash,
          submitted_count: vectors.batch.pings.length,
        },
      ],
      true,
    );
    return manifest.root_sha256 === vectors.manifest_root;
  } catch {
    return false;
  }
}

/**
 * A fixed key, nonce and record, and the AES-256-GCM bytes they must produce. The
 * expected bytes were computed with Node's own cipher (the Jest suite recomputes them),
 * so a match proves this phone encrypts exactly as the reference does. Test values
 * only: no real queue ever uses this key or nonce.
 */
export const CIPHER_VECTOR = {
  key: "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
  nonce: "a0a1a2a3a4a5a6a7a8a9aaab",
  additionalData: "cardvert-driver-app-queue:v1:self-check:pending:trip:key",
  // Non-ASCII on purpose: reading it back goes through the phone's text decoder.
  record: {
    recorded_at: "2026-11-27T08:00:00.123Z",
    lat: 6.5244,
    lon: 3.3792,
    accuracy_m: null,
    note: "₦1,234.50 — Ìkẹjà ✓",
    sequence_number: 7,
  },
  /** Ciphertext followed by the 16-byte tag. */
  ciphertext:
    "9d3a0e4826a470db0701d8b27358fafc429c6b26bf867341ae3972b647914531e84677d19e1060677db026a4680ea1c3" +
    "7135737a56e4365c2d31657c9e43ab838385b74312c4878381909e7bf691a198f765dec8a9edbb1481015bb88bb8af16" +
    "29b50799309aa1aeaefbe4d011a82ea44fb1db17b4f63b1ccd534d8698778128b464d511b027df7942349cee6068abe1" +
    "f5a84b68a7e9e318d346376141171c4817",
} as const;

function queueCipherCheck(): boolean {
  const key = hexToBytes(CIPHER_VECTOR.key);
  const fixedNonce: RandomSource = {
    randomUUID: () => "",
    randomBytes: () => hexToBytes(CIPHER_VECTOR.nonce),
  };
  const sealed = sealJson(key, fixedNonce, CIPHER_VECTOR.additionalData, CIPHER_VECTOR.record);
  if (bytesToHex(sealed.ciphertext) !== CIPHER_VECTOR.ciphertext) return false;
  const opened = openJson<unknown>(key, CIPHER_VECTOR.additionalData, sealed);
  if (JSON.stringify(opened) !== JSON.stringify(CIPHER_VECTOR.record)) return false;
  // A record moved under another binding must not open.
  try {
    openJson<unknown>(key, `${CIPHER_VECTOR.additionalData}:moved`, sealed);
    return false;
  } catch {
    return true;
  }
}

/** The cipher writes its length block with 64-bit DataView calls; older engines lack them. */
function int64BytesCheck(): boolean {
  const view = new DataView(new ArrayBuffer(16));
  view.setBigInt64(0, BigInt(-2), false);
  view.setBigUint64(8, BigInt("1099511627781"), false); // 2^40 + 5
  const bytes = bytesToHex(new Uint8Array(view.buffer));
  return (
    bytes === "fffffffffffffffe0000010000000005" &&
    view.getBigInt64(0, false) === BigInt(-2) &&
    view.getBigUint64(8, false) === BigInt("1099511627781")
  );
}

/** Money and Lagos dates must read on the phone exactly as they do on the website. */
function formattersCheck(): boolean {
  return (
    formatMoney("1234.5") === "₦1,234.50" &&
    formatMoney(-0.5) === "-₦0.50" &&
    // 23:30 UTC is already the next day in Lagos (UTC+1).
    watDay(new Date("2026-11-27T23:30:00Z")) === "2026-11-28" &&
    watDay(new Date("2026-11-27T22:59:59Z")) === "2026-11-27"
  );
}

const CHECKS: readonly {
  id: SelfCheck["id"];
  message: string;
  run: () => boolean | Promise<boolean>;
}[] = [
  {
    id: "evidence",
    message: "This phone can't check trip records the way Cardvert does.",
    run: evidenceSelfCheck,
  },
  {
    id: "queue_cipher",
    message: "This phone can't lock and unlock saved trip updates correctly.",
    run: queueCipherCheck,
  },
  {
    id: "int64_bytes",
    message: "This phone is missing a number feature Cardvert needs to protect saved trip updates.",
    run: int64BytesCheck,
  },
  {
    id: "formatters",
    message: "This phone can't show naira amounts and Lagos dates the way Cardvert does.",
    run: formattersCheck,
  },
];

/** Every on-phone check, in a fixed order. Never throws. */
export async function phoneSelfChecks(): Promise<SelfCheck[]> {
  const results: SelfCheck[] = [];
  for (const { id, message, run } of CHECKS) {
    let ok = false;
    try {
      ok = (await run()) === true;
    } catch {
      ok = false;
    }
    results.push({ id, ok, message });
  }
  return results;
}
