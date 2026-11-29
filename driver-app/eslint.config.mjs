import tseslint from "typescript-eslint";
import cardvert from "./eslint-rules/shared-web-imports.js";

export default tseslint.config(
  { ignores: ["node_modules/**", "coverage/**", ".expo/**", "android/**", "ios/**", "dist/**"] },
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,js,mjs}"],
    plugins: { cardvert },
    rules: {
      "cardvert/shared-web-imports": "error",
      // All logging goes through src/log/logger.ts, which redacts.
      "no-console": "error",
    },
  },
  {
    files: ["*.config.js", "babel.config.js", "metro.config.js", "jest.config.js", "eslint-rules/**/*.js"],
    languageOptions: { sourceType: "commonjs", globals: { require: "readonly", module: "writable", __dirname: "readonly" } },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
