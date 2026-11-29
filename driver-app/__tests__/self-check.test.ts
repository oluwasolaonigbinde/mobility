import { createCipheriv } from "node:crypto";
import * as dailyEarnings from "@web/lib/driver/daily-earnings";
import * as format from "@web/lib/format";
import * as queueCrypto from "../src/engine/crypto";
import { CIPHER_VECTOR, phoneSelfChecks } from "../src/evidence/self-check";

/**
 * The checks the Phone check screen runs on the phone itself. Here they run on Node,
 * where every one must pass, and each is then broken the way an incomplete JavaScript
 * engine would break it, to prove it fails closed with its plain line.
 */

const outcome = async () => Object.fromEntries((await phoneSelfChecks()).map((check) => [check.id, check.ok]));
const ALL_PASS = { evidence: true, queue_cipher: true, int64_bytes: true, formatters: true };

afterEach(() => jest.restoreAllMocks());

describe("on-phone self-checks", () => {
  it("all pass on a correct engine, each with a plain line ready for a failure", async () => {
    const checks = await phoneSelfChecks();
    expect(Object.fromEntries(checks.map((check) => [check.id, check.ok]))).toEqual(ALL_PASS);
    for (const check of checks) {
      expect(check.message).toMatch(/^This phone /);
      expect(check.message).not.toMatch(/AES|GCM|BigInt|DataView|Intl|hash|cipher|undefined/i);
    }
  });

  it("holds the cipher to bytes computed by Node's own AES-256-GCM", () => {
    const cipher = createCipheriv(
      "aes-256-gcm",
      Buffer.from(CIPHER_VECTOR.key, "hex"),
      Buffer.from(CIPHER_VECTOR.nonce, "hex"),
    );
    cipher.setAAD(Buffer.from(CIPHER_VECTOR.additionalData, "utf8"));
    const expected = Buffer.concat([
      cipher.update(Buffer.from(JSON.stringify(CIPHER_VECTOR.record), "utf8")),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("hex");
    expect(CIPHER_VECTOR.ciphertext).toBe(expected);
  });

  it("fails the cipher check when a record does not read back as written", async () => {
    // A text decoder that mangles non-ASCII: the record opens, but not as it was sealed.
    const openJson = queueCrypto.openJson;
    jest.spyOn(queueCrypto, "openJson").mockImplementation((key, aad, sealed) => {
      const value = openJson<Record<string, unknown>>(key, aad, sealed);
      return { ...value, note: "?1,234.50" } as never;
    });
    expect(await outcome()).toEqual({ ...ALL_PASS, queue_cipher: false });
  });

  it("fails the cipher check when encryption gives different bytes, throws, or accepts a moved record", async () => {
    const sealJson = queueCrypto.sealJson;
    jest.spyOn(queueCrypto, "sealJson").mockImplementation((key, random, aad, value) => {
      const sealed = sealJson(key, random, aad, value);
      sealed.ciphertext[0] = sealed.ciphertext[0]! ^ 1;
      return sealed;
    });
    expect(await outcome()).toEqual({ ...ALL_PASS, queue_cipher: false });
    jest.restoreAllMocks();
    jest.spyOn(queueCrypto, "sealJson").mockImplementation(() => {
      throw new TypeError("TextEncoder is not defined");
    });
    expect(await outcome()).toEqual({ ...ALL_PASS, queue_cipher: false });
    jest.restoreAllMocks();
    // An engine whose authentication check never fails would open a moved record.
    const openJson = queueCrypto.openJson;
    jest.spyOn(queueCrypto, "openJson").mockImplementation((key, _aad, sealed) =>
      openJson(key, CIPHER_VECTOR.additionalData, sealed),
    );
    expect(await outcome()).toEqual({ ...ALL_PASS, queue_cipher: false });
  });

  it("fails the 64-bit check when the engine lacks the call or writes the wrong bytes", async () => {
    const setBigInt64 = Object.getOwnPropertyDescriptor(DataView.prototype, "setBigInt64")!;
    try {
      // The shared evidence hash writes its numbers with this call too, so it fails with it.
      Object.defineProperty(DataView.prototype, "setBigInt64", { value: undefined, configurable: true });
      expect(await outcome()).toEqual({ ...ALL_PASS, int64_bytes: false, evidence: false });
      // Present, but little-endian whatever it is told.
      Object.defineProperty(DataView.prototype, "setBigInt64", {
        value(this: DataView, offset: number, value: bigint) {
          setBigInt64.value.call(this, offset, value, true);
        },
        configurable: true,
      });
      expect(await outcome()).toMatchObject({ int64_bytes: false, queue_cipher: true, formatters: true });
    } finally {
      Object.defineProperty(DataView.prototype, "setBigInt64", setBigInt64);
    }
    expect(await outcome()).toEqual(ALL_PASS);
  });

  it("fails the formatter check when naira or the Lagos date would read differently from the website", async () => {
    // An engine without the naira sign falls back to the currency code.
    jest.spyOn(format, "formatMoney").mockImplementation((value) => `NGN ${Number(value).toFixed(2)}`);
    expect(await outcome()).toEqual({ ...ALL_PASS, formatters: false });
    jest.restoreAllMocks();
    // An engine without time zones gives the UTC day.
    jest.spyOn(dailyEarnings, "watDay").mockImplementation((date) => date.toISOString().slice(0, 10));
    expect(await outcome()).toEqual({ ...ALL_PASS, formatters: false });
    jest.restoreAllMocks();
    jest.spyOn(format, "formatMoney").mockImplementation(() => {
      throw new RangeError("Invalid currency code");
    });
    expect(await outcome()).toEqual({ ...ALL_PASS, formatters: false });
  });

  it("fails the evidence check, and only that one, when the digest is wrong", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      value: { subtle: { digest: async () => new ArrayBuffer(32) } },
      configurable: true,
    });
    try {
      expect(await outcome()).toEqual({ ...ALL_PASS, evidence: false });
    } finally {
      if (original) Object.defineProperty(globalThis, "crypto", original);
      else delete (globalThis as { crypto?: unknown }).crypto;
    }
  });
});
