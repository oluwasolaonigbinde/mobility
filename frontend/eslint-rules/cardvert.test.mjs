// Run with: node --test eslint-rules/ (from frontend/). Lints in-memory examples
// with the real eslint.config.mjs, so it proves the rules are wired in.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const eslint = new ESLint({ cwd: frontend });

async function ruleIds(code, file = "src/app/example/view.tsx") {
  const [result] = await eslint.lintText(code, { filePath: path.join(frontend, file) });
  return result.messages.map((message) => message.ruleId);
}

const client = '"use client";\n';
const BFF = "cardvert/no-server-modules-in-client";

for (const specifier of [
  "@/lib/api/client",
  "@/lib/env",
  "@/lib/auth/session",
  "@/lib/auth/current-user",
  "../../lib/env",
]) {
  test(`a "use client" file importing ${specifier} fails`, async () => {
    const ids = await ruleIds(`${client}import * as m from "${specifier}";\nexport const x = m;\n`);
    assert.ok(ids.includes(BFF), ids.join(","));
  });
}

test("re-exports and dynamic imports from a client file fail", async () => {
  assert.ok((await ruleIds(`${client}export { getEnv } from "@/lib/env";\n`)).includes(BFF));
  assert.ok(
    (await ruleIds(`${client}export const load = () => import("@/lib/auth/session");\n`)).includes(
      BFF,
    ),
  );
});

test("a server file may import server-only modules", async () => {
  const ids = await ruleIds('import * as m from "@/lib/env";\nexport const x = m;\n');
  assert.ok(!ids.includes(BFF), ids.join(","));
});

test("a client file may import client-safe modules", async () => {
  const ids = await ruleIds(`${client}import * as m from "@/lib/format";\nexport const x = m;\n`);
  assert.ok(!ids.includes(BFF), ids.join(","));
});

for (const code of [
  'export const s = new EventSource("/api/x");\n',
  'export const s = new WebSocket("wss://x");\n',
  'export const s = new window.EventSource("/api/x");\n',
  'export const s = new globalThis.WebSocket("wss://x");\n',
]) {
  test(`push channels are refused: ${code.trim()}`, async () => {
    const ids = await ruleIds(code, "src/lib/example.ts");
    assert.ok(
      ids.includes("no-restricted-globals") || ids.includes("no-restricted-properties"),
      ids.join(","),
    );
  });
}

test("browser prompts fail (REQ-430)", async () => {
  assert.ok(
    (await ruleIds('export const ok = () => window.confirm("Sure?");\n')).includes("no-alert"),
  );
});

test("Sentry.init without beforeSend fails", async () => {
  const syntax = "cardvert/sentry-init-filters";
  const bare = 'import * as Sentry from "@sentry/nextjs";\nSentry.init({ dsn: "x" });\n';
  const filtered = bare.replace('dsn: "x"', 'dsn: "x", beforeSend: (event) => event');
  assert.ok((await ruleIds(bare, "src/instrumentation.ts")).includes(syntax));
  assert.ok((await ruleIds(bare)).includes(syntax));
  assert.ok(!(await ruleIds(filtered, "src/instrumentation.ts")).includes(syntax));
});

test("an alert dialog is built only by the shared ConfirmationDialog", async () => {
  const code = 'export const Box = () => <div role="alertdialog" />;\n';
  assert.ok((await ruleIds(code)).includes("no-restricted-syntax"));
  const shared = await ruleIds(code, "src/components/ui/confirmation-dialog.tsx");
  assert.ok(!shared.includes("no-restricted-syntax"), shared.join(","));
});
