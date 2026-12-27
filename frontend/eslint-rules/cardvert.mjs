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

// f1126a12: error reports left the browser unfiltered. Every init of the Sentry
// SDK passes beforeSend, and not as undefined or null.
const SENTRY_SDK = "@sentry/nextjs";

const sentryInitFilters = {
  meta: {
    type: "problem",
    docs: { description: "Sentry init must pass beforeSend." },
    messages: {
      unfiltered: "Sentry init needs beforeSend, so every report passes the privacy filter.",
    },
    schema: [],
  },
  create(context) {
    const namespaces = new Set(); // import * as Sentry, import Sentry
    const inits = new Set(); // import { init }, import { init as start }
    const isSdkImport = (node) =>
      node?.type === "ImportExpression" && node.source.value === SENTRY_SDK;
    // import("@sentry/nextjs").then((sentry) => ...): the callback's parameter is the SDK.
    const noteThenParameter = (node) => {
      const { callee } = node;
      if (
        callee.type === "MemberExpression" &&
        callee.property.name === "then" &&
        isSdkImport(callee.object) &&
        node.arguments[0]?.params?.[0]?.type === "Identifier"
      ) {
        namespaces.add(node.arguments[0].params[0].name);
      }
    };
    const isInit = ({ callee }) =>
      callee.type === "Identifier"
        ? inits.has(callee.name)
        : callee.type === "MemberExpression" &&
          (callee.property.name === "init" || callee.property.value === "init") &&
          ((callee.object.type === "Identifier" && namespaces.has(callee.object.name)) ||
            (callee.object.type === "AwaitExpression" && isSdkImport(callee.object.argument)));
    const filters = (options) =>
      options?.type === "ObjectExpression" &&
      options.properties.some(
        (property) =>
          property.type === "Property" &&
          (property.key.name === "beforeSend" || property.key.value === "beforeSend") &&
          !(property.value.type === "Identifier" && property.value.name === "undefined") &&
          !(property.value.type === "Literal" && property.value.value === null),
      );
    return {
      ImportDeclaration(node) {
        if (node.source.value !== SENTRY_SDK) return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportSpecifier") {
            if (specifier.imported.name === "init") inits.add(specifier.local.name);
          } else {
            namespaces.add(specifier.local.name);
          }
        }
      },
      VariableDeclarator(node) {
        const value = node.init?.type === "AwaitExpression" ? node.init.argument : null;
        if (isSdkImport(value) && node.id.type === "Identifier") namespaces.add(node.id.name);
      },
      CallExpression(node) {
        noteThenParameter(node);
        if (isInit(node) && !filters(node.arguments[0])) {
          context.report({ node, messageId: "unfiltered" });
        }
      },
    };
  },
};

const plugin = {
  rules: {
    "no-server-modules-in-client": noServerModulesInClient,
    "sentry-init-filters": sentryInitFilters,
  },
};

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
      // REQ-430. 4768b746: a browser prompt cannot be styled, tested or read out well.
      "no-alert": "error",
      "cardvert/sentry-init-filters": "error",
    },
  },
  {
    // ee3e0fb6: a hand-built alert dialog missed focus handling.
    files: ["src/**/*.tsx"],
    ignores: ["src/components/ui/confirmation-dialog.tsx", "src/**/*.test.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='role'][value.value='alertdialog']",
          message: "Use ConfirmationDialog from components/ui: it handles focus.",
        },
      ],
    },
  },
];
