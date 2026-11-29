import { webcrypto } from "node:crypto";
import vectors from "@web/lib/trips/trip-evidence-v2-vectors.json";
import {
  batchPayloadHash,
  buildEvidenceManifest,
  type EvidencePing,
} from "@web/lib/trips/trip-evidence";
import { evidenceSelfCheck } from "../src/evidence/self-check";
import { installCryptoSubtleShim, sha256Digest } from "../src/shims/crypto-subtle";

/**
 * The website's own `trip-evidence.ts`, imported directly, run once through the
 * app's @noble/hashes digest shim (what Hermes uses) and once through Node's
 * WebCrypto (what the website uses). The shared vectors file is the conformance check.
 */

type Backend = "shim" | "webcrypto";
const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");

function useBackend(backend: Backend): void {
  const value =
    backend === "shim" ? { subtle: { digest: sha256Digest } } : { subtle: webcrypto.subtle };
  Object.defineProperty(globalThis, "crypto", { value, configurable: true, writable: true });
}

afterEach(() => {
  if (originalCrypto) Object.defineProperty(globalThis, "crypto", originalCrypto);
  else delete (globalThis as { crypto?: unknown }).crypto;
});

async function run(backend: Backend, tripId: string, batches: EvidencePing[][], complete = true) {
  useBackend(backend);
  const hashes = [];
  for (const pings of batches) hashes.push(await batchPayloadHash(pings));
  const manifest = await buildEvidenceManifest(
    tripId,
    hashes.map((payload_hash, index) => ({
      batch_sequence: index,
      idempotency_key: `batch-${index}`,
      payload_hash_version: 2 as const,
      payload_hash,
      submitted_count: batches[index]!.length,
    })),
    complete,
  );
  return { hashes, manifest };
}

const ping = (overrides: Partial<EvidencePing>, sequence: number): EvidencePing => ({
  recorded_at: "2026-09-01T12:34:56.789+01:00",
  lat: 6.45,
  lon: 3.39,
  accuracy_m: 10,
  speed_mps: 5,
  heading_degrees: 90,
  sequence_number: sequence,
  ...overrides,
});

describe("trip evidence through the app's digest shim", () => {
  it.each<Backend>(["shim", "webcrypto"])("reproduces the shared v2 vectors (%s)", async (backend) => {
    useBackend(backend);
    const payloadHash = await batchPayloadHash(vectors.batch.pings);
    expect(payloadHash).toBe(vectors.batch.payload_hash);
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
    expect(manifest.root_sha256).toBe(vectors.manifest_root);
  });

  it("matches the web module under WebCrypto for multi-point, null and -0 batches", async () => {
    const batches: EvidencePing[][] = [
      [
        ping({}, 0),
        ping({ recorded_at: "2026-09-01T11:35:01.789Z", lat: 6.4501234567, lon: 3.3912345678 }, 1),
        ping({ recorded_at: "2026-09-01T11:35:06.001Z", accuracy_m: null, speed_mps: null, heading_degrees: null }, 2),
      ],
      [
        ping({ recorded_at: "2026-09-01T11:35:11.000Z", speed_mps: -0, heading_degrees: -0, lat: -0 }, 3),
        ping({ recorded_at: "2026-09-01T23:59:59.999+01:00", accuracy_m: 0.1, speed_mps: 0, heading_degrees: 359.9 }, 4),
      ],
    ];
    const shim = await run("shim", vectors.trip_id, batches, false);
    const web = await run("webcrypto", vectors.trip_id, batches, false);
    expect(shim).toEqual(web);
    expect(shim.manifest.ping_count).toBe(5);
    // -0 is canonicalised to 0 by the shared module, so it hashes like 0.
    const zero = await run("shim", vectors.trip_id, [[ping({ lat: 0, speed_mps: 0 }, 0)]]);
    const negativeZero = await run("shim", vectors.trip_id, [[ping({ lat: -0, speed_mps: -0 }, 0)]]);
    expect(negativeZero.hashes).toEqual(zero.hashes);
  });

  it("refuses non-SHA-256 digests and reads typed-array views exactly", async () => {
    await expect(sha256Digest("SHA-1", new Uint8Array())).rejects.toThrow(/SHA-256/);
    const bytes = new TextEncoder().encode("xxcardvertxx");
    const view = new Uint8Array(bytes.buffer, 2, 8);
    const [fromView, fromCopy] = await Promise.all([
      sha256Digest({ name: "sha-256" }, view),
      webcrypto.subtle.digest("SHA-256", new TextEncoder().encode("cardvert")),
    ]);
    expect(Buffer.from(fromView)).toEqual(Buffer.from(fromCopy));
    expect(Buffer.from(await sha256Digest("SHA-256", bytes.buffer))).toEqual(
      Buffer.from(await webcrypto.subtle.digest("SHA-256", bytes)),
    );
  });

  it("installs only when the runtime lacks a digest", () => {
    const bare: { crypto?: { subtle?: { digest?: unknown } } } = {};
    installCryptoSubtleShim(bare);
    expect(bare.crypto?.subtle?.digest).toBe(sha256Digest);

    const withRandom: { crypto?: Record<string, unknown> & { subtle?: { digest?: unknown } } } = {
      crypto: { getRandomValues: () => null },
    };
    installCryptoSubtleShim(withRandom);
    expect(withRandom.crypto?.subtle?.digest).toBe(sha256Digest);
    expect(withRandom.crypto?.getRandomValues).toBeDefined();

    const native = { crypto: { subtle: { digest: webcrypto.subtle.digest } } };
    installCryptoSubtleShim(native);
    expect(native.crypto.subtle.digest).toBe(webcrypto.subtle.digest);
  });
});

describe("on-phone evidence self-check", () => {
  it("passes on the shim", async () => {
    useBackend("shim");
    await expect(evidenceSelfCheck()).resolves.toBe(true);
  });

  it("fails closed when the digest is wrong or missing", async () => {
    Object.defineProperty(globalThis, "crypto", {
      value: { subtle: { digest: async () => new ArrayBuffer(32) } },
      configurable: true,
    });
    await expect(evidenceSelfCheck()).resolves.toBe(false);
    Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
    await expect(evidenceSelfCheck()).resolves.toBe(false);
  });
});
