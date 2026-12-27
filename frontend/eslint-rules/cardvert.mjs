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
    const { sourceCode } = context;
    const isSdkImport = (node) =>
      node?.type === "ImportExpression" && node.source.value === SENTRY_SDK;
    // What a name is bound to, by scope: "sdk" (the whole module), "init", or neither.
    const binding = (identifier) => {
      let scope = sourceCode.getScope(identifier);
      let variable = null;
      for (; scope && !variable; scope = scope.upper) variable = scope.set.get(identifier.name);
      const definition = variable?.defs[0];
      if (!definition) return null;
      const { node, type } = definition;
      if (type === "ImportBinding") {
        if (definition.parent.source.value !== SENTRY_SDK) return null;
        if (node.type !== "ImportSpecifier") return "sdk";
        return node.imported.name === "init" ? "init" : null;
      }
      // const sdk = await import("@sentry/nextjs")
      if (type === "Variable" && node.id === definition.name) {
        const value = node.init?.type === "AwaitExpression" ? node.init.argument : node.init;
        return isSdkImport(value) ? "sdk" : null;
      }
      // import("@sentry/nextjs").then((sdk) => ...)
      if (type === "Parameter" && node.params[0] === definition.name) {
        const call = node.parent;
        return call?.type === "CallExpression" &&
          call.arguments[0] === node &&
          call.callee.type === "MemberExpression" &&
          call.callee.property.name === "then" &&
          isSdkImport(call.callee.object)
          ? "sdk"
          : null;
      }
      return null;
    };
    const isInit = ({ callee }) => {
      if (callee.type === "Identifier") return binding(callee) === "init";
      if (callee.type !== "MemberExpression") return false;
      const named = callee.computed ? callee.property.value : callee.property.name;
      if (named !== "init") return false;
      const target = callee.object;
      if (target.type === "Identifier") return binding(target) === "sdk";
      return target.type === "AwaitExpression" && isSdkImport(target.argument);
    };
    // The last beforeSend wins, and a spread after it could replace it.
    // The last beforeSend wins; a spread or a computed key after it could replace it.
    const filters = (options) => {
      if (options?.type !== "ObjectExpression") return false;
      let filtered = false;
      for (const property of options.properties) {
        const literalKey = property.type === "Property" && property.key.type === "Literal";
        if (property.type !== "Property" || (property.computed && !literalKey)) {
          filtered = false;
          continue;
        }
        if ((property.key.name ?? property.key.value) !== "beforeSend") continue;
        const { value } = property;
        filtered =
          !(value.type === "Identifier" && value.name === "undefined") &&
          !(value.type === "Literal" && value.value === null);
      }
      return filtered;
    };
    return {
      CallExpression(node) {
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
