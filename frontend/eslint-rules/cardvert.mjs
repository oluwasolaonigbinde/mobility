// Cardvert repository ESLint rules (REQ-360, items 7g and 7h).
import path from "node:path";

// Server-only modules: a "use client" file never imports them (BFF rule).
const SERVER_ONLY = ["lib/api/client", "lib/env", "lib/auth/session", "lib/auth/current-user"];

function serverModule(specifier, filename) {
  let target;
  if (specifier.startsWith("@/")) {
    target = specifier.slice(2);
  } else if (specifier.startsWith(".")) {
    const parts = path.resolve(path.dirname(filename), specifier).split(path.sep);
    const src = parts.lastIndexOf("src");
    if (src === -1) return null;
    target = parts.slice(src + 1).join("/");
  } else {
    return null;
  }
  target = target.replace(/\.(ts|tsx|js|mjs)$/, "").replace(/\/index$/, "");
  return SERVER_ONLY.includes(target) ? target : null;
}

const noServerModulesInClient = {
  meta: {
    type: "problem",
    docs: { description: 'A "use client" file must not import server-only modules.' },
    messages: {
      serverOnly:
        '"use client" file imports server-only {{module}}; call it from a server component or route handler (BFF).',
    },
    schema: [],
  },
  create(context) {
    const program = context.sourceCode.ast;
    const isClient = program.body.some(
      (node) => node.type === "ExpressionStatement" && node.directive === "use client",
    );
    if (!isClient) return {};
    const check = (source) => {
      if (!source || typeof source.value !== "string") return;
      const found = serverModule(source.value, context.filename);
      if (found) context.report({ node: source, messageId: "serverOnly", data: { module: found } });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
    };
  },
};

const plugin = { rules: { "no-server-modules-in-client": noServerModulesInClient } };

const pollOnly = "No WebSocket or server-sent events: Cardvert polls (REQ-360).";

export const cardvertRules = [
  {
    files: ["src/**/*.{ts,tsx,js,jsx,mjs}"],
    plugins: { cardvert: plugin },
    rules: {
      "cardvert/no-server-modules-in-client": "error",
      "no-restricted-globals": [
        "error",
        { name: "EventSource", message: pollOnly },
        { name: "WebSocket", message: pollOnly },
      ],
      "no-restricted-properties": [
        "error",
        ...["window", "globalThis", "self"].flatMap((object) => [
          { object, property: "EventSource", message: pollOnly },
          { object, property: "WebSocket", message: pollOnly },
        ]),
      ],
    },
  },
];
