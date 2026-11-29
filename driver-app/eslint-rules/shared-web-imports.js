// @ts-check
/**
 * `cardvert/shared-web-imports`: the app may reuse website code only from
 * ../frontend/src/lib (plus images under ../frontend/public), and every web file it
 * reaches — directly or through that file's own imports — must not import
 * next/*, server-only or React (contract §11 item 17). The rule follows the web
 * files' imports itself, because `eslint .` here never lints ../frontend.
 */
const fs = require("node:fs");
const path = require("node:path");

const APP_ROOT = path.resolve(__dirname, "..");
const WEB_ROOT = path.resolve(APP_ROOT, "../frontend");
const WEB_SRC = path.join(WEB_ROOT, "src");
const WEB_LIB = path.join(WEB_SRC, "lib");
const WEB_PUBLIC = path.join(WEB_ROOT, "public");
const BANNED = /^(next(\/.*)?|server-only|react|react\/.*|react-dom(\/.*)?)$/;
const EXTENSIONS = ["", ".ts", ".tsx", ".d.ts", ".js", ".mjs", ".json", "/index.ts", "/index.tsx"];
const SPECIFIER =
  /(?:^|[\s;])(?:import|export)\s(?:[^'"]*?\sfrom\s)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;

/** @param {string} from @param {string} specifier */
function resolveWebPath(from, specifier) {
  if (specifier.startsWith("@web/")) return path.join(WEB_SRC, specifier.slice(5));
  if (specifier.startsWith("@/")) return path.join(WEB_SRC, specifier.slice(2));
  if (specifier.startsWith(".")) return path.resolve(path.dirname(from), specifier);
  return null;
}

/** @param {string} base */
function existingFile(base) {
  for (const extension of EXTENSIONS) {
    const candidate = base + extension;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** @param {string} child @param {string} parent */
const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);

/** @type {Map<string, string | null>} */
const cache = new Map();

/**
 * First banned import reachable from a web file, as "a.ts → b.ts → next/x", or null.
 * @param {string} file @param {Set<string>} seen @returns {string | null}
 */
function bannedChain(file, seen = new Set()) {
  if (cache.has(file)) return cache.get(file) ?? null;
  if (seen.has(file) || /\.(json|png|jpe?g|webp)$/.test(file)) return null;
  seen.add(file);
  const source = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
  let result = null;
  for (const match of source.matchAll(SPECIFIER)) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? "";
    const label = path.relative(WEB_SRC, file);
    if (BANNED.test(specifier)) {
      result = `${label} → ${specifier}`;
      break;
    }
    const target = resolveWebPath(file, specifier);
    const resolved = target && existingFile(target);
    if (!resolved) continue;
    if (!inside(resolved, WEB_LIB) && !inside(resolved, WEB_PUBLIC)) {
      result = `${label} → ${specifier} (outside frontend/src/lib)`;
      break;
    }
    const nested = bannedChain(resolved, seen);
    if (nested) {
      result = `${label} → ${nested}`;
      break;
    }
  }
  cache.set(file, result);
  return result;
}

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      outside: "Shared web imports must come from frontend/src/lib (or images in frontend/public).",
      missing: "Shared web module not found: {{specifier}}",
      banned: "Shared web module pulls in a web-only import: {{chain}}",
    },
  },
  create(context) {
    const filename = context.filename;
    /** @param {import("estree").Node} node @param {unknown} value */
    function check(node, value) {
      if (typeof value !== "string") return;
      const target = resolveWebPath(filename, value);
      if (!target || !inside(path.resolve(target), WEB_ROOT)) return;
      const resolved = existingFile(target);
      if (!resolved) return context.report({ node, messageId: "missing", data: { specifier: value } });
      if (!inside(resolved, WEB_LIB) && !inside(resolved, WEB_PUBLIC))
        return context.report({ node, messageId: "outside" });
      const chain = bannedChain(resolved);
      if (chain) context.report({ node, messageId: "banned", data: { chain } });
    }
    return {
      ImportDeclaration: (node) => check(node, node.source.value),
      ExportNamedDeclaration: (node) => node.source && check(node, node.source.value),
      ExportAllDeclaration: (node) => check(node, node.source.value),
      ImportExpression: (node) => node.source.type === "Literal" && check(node, node.source.value),
      CallExpression: (node) => {
        const [first] = node.arguments;
        if (node.callee.type === "Identifier" && node.callee.name === "require" && first?.type === "Literal")
          check(node, first.value);
      },
    };
  },
};

module.exports = { rules: { "shared-web-imports": rule } };
