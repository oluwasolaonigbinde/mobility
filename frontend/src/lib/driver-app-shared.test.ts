import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

/**
 * The Android driver app (driver-app/, D177) imports these modules directly, so
 * they and everything they load at runtime must stay free of Next, React and
 * server-only code. Split a module before adding such an import to one of them.
 */
const SHARED = [
  "lib/api/client-type.ts",
  "lib/api/errors.ts",
  "lib/api/public-action-message.ts",
  "lib/apply/application-rules.ts",
  "lib/apply/car-year.ts",
  "lib/apply/continuation.ts",
  "lib/assignments/installation-views.ts",
  "lib/auth/account-setup-rules.ts",
  "lib/auth/password-rules.ts",
  "lib/auth/sign-in-rules.ts",
  "lib/complaints/complaint-read.ts",
  "lib/complaints/complaint-rules.ts",
  "lib/complaints/driver-help.ts",
  "lib/complaints/labels.ts",
  "lib/driver-agreement.ts",
  "lib/driver/assignments.ts",
  "lib/driver/campaign-journey.ts",
  "lib/driver/campaign-journey-loader.ts",
  "lib/driver/daily-earnings.ts",
  "lib/driver/daily-earnings-loader.ts",
  "lib/driver/document-renewals.ts",
  "lib/driver/driver-read.ts",
  "lib/driver/earnings-parity-fixtures.ts",
  "lib/driver/earnings-views.ts",
  "lib/driver/frozen-job.ts",
  "lib/driver/profile-views.ts",
  "lib/driver/trip-earnings-loader.ts",
  "lib/files/artwork-download.ts",
  "lib/files/document-upload.ts",
  "lib/files/installation-photo-upload.ts",
  "lib/format.ts",
  "lib/notifications/notification-feed.ts",
  "lib/payouts/transfer-weeks.ts",
  "lib/trips/fix-point.ts",
  "lib/trips/tracker-messages.ts",
  "lib/trips/tracking-presentation.ts",
  "lib/trips/trip-evidence.ts",
  "lib/trips/trip-protocol.ts",
];
const SRC = path.resolve(__dirname, "..");
const ALLOWED_PACKAGES = new Set(["zod"]);
const IMPORT = /^(import|export)\s+(type\s+)?[^;]*?\sfrom\s+"([^"]+)";|^import\s+"([^"]+)";/gms;

function runtimeImports(file: string): string[] {
  const source = readFileSync(path.join(SRC, file), "utf8");
  return [...source.matchAll(IMPORT)]
    .filter((match) => !match[2])
    .map((match) => match[3] ?? match[4]!);
}

function resolve(from: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) return `${specifier.slice(2)}.ts`;
  if (specifier.startsWith(".")) return `${path.join(path.dirname(from), specifier)}.ts`;
  return null;
}

it("keeps every module shared with the driver app free of framework and server code", () => {
  const seen = new Set<string>();
  const queue = [...SHARED];
  const packages = new Set<string>();
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of runtimeImports(file)) {
      const local = resolve(file, specifier);
      if (local) queue.push(local);
      else packages.add(`${specifier} (from ${file})`);
    }
  }

  expect([...packages].filter((name) => !ALLOWED_PACKAGES.has(name.split(" ")[0]!))).toEqual([]);
  // The walk really followed imports: the journey loader pulls in zone geometry.
  expect(seen.has("lib/zones/frozen-geometry.ts")).toBe(true);
  expect(seen.size).toBeGreaterThan(SHARED.length);
});

it("recognises the import forms it must refuse", () => {
  expect(runtimeImports("lib/api/public-action-error.ts")).toContain("next/navigation");
  expect(runtimeImports("lib/driver/api-read.ts")).toContain("server-only");
  expect(runtimeImports("lib/complaints/read.ts")).toContain("server-only");
  // Type-only imports are erased and never load code.
  expect(runtimeImports("lib/api/client-type.ts")).toEqual([]);
});
