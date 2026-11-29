import { Linter } from "eslint";
import { join } from "node:path";
import { parser } from "typescript-eslint";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../eslint-rules/shared-web-imports.js");

function lint(code: string): string[] {
  const linter = new Linter({ configType: "flat" });
  return linter
    .verify(
      code,
      [
        {
          files: ["**/*.ts"],
          plugins: { cardvert: plugin },
          languageOptions: { parser, sourceType: "module" },
          rules: { "cardvert/shared-web-imports": "error" },
        },
      ],
      join(__dirname, "../src/example.ts"),
    )
    .map((message) => message.message);
}

describe("cardvert/shared-web-imports", () => {
  it("allows pure web modules", () => {
    expect(lint('import { batchPayloadHash } from "@web/lib/trips/trip-evidence";')).toEqual([]);
    expect(lint('import type { paths } from "@web/lib/api/schema";')).toEqual([]);
    expect(lint('import { isUuidParam } from "@web/lib/api/route-params";')).toEqual([]);
    expect(lint('import mark from "../../frontend/public/brand/terrax/terrax-mark.jpg";')).toEqual([]);
    expect(lint('import { useState } from "react";')).toEqual([]);
  });

  it("refuses a web module that pulls in next/*", () => {
    expect(lint('import { publicActionError } from "@web/lib/api/public-action-error";')).toEqual([
      "Shared web module pulls in a web-only import: lib/api/public-action-error.ts → next/navigation",
    ]);
  });

  it("follows web imports transitively and refuses server-only", () => {
    const [message] = lint('export * from "@web/lib/api/client";');
    expect(message).toMatch(/lib\/api\/client\.ts → server-only/);
  });

  it("refuses web code outside frontend/src/lib and missing modules", () => {
    expect(lint('import { TabBar } from "@web/components/driver/tab-bar";')).toEqual([
      "Shared web imports must come from frontend/src/lib (or images in frontend/public).",
    ]);
    expect(lint('import x from "@web/lib/nope";')).toEqual(["Shared web module not found: @web/lib/nope"]);
  });
});
