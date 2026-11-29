const path = require("node:path");

const webSrc = path.resolve(__dirname, "../frontend/src");

// Contract §11 item 17: 90% lines on the evidence, queue, sync, storage and session modules.
const GATED = ["src/engine", "src/session", "src/storage", "src/shims", "src/evidence"];
const coverageThreshold = Object.fromEntries(
  GATED.map((folder) => [`./${folder}/**/*.{ts,tsx}`, { lines: 90 }]),
);

/** @type {import("jest").Config} */
module.exports = {
  preset: "jest-expo",
  setupFiles: ["<rootDir>/jest.setup.ts"],
  testMatch: ["<rootDir>/__tests__/**/*.test.ts?(x)", "<rootDir>/src/**/*.test.ts?(x)"],
  moduleNameMapper: {
    "^@web/(.*)$": `${webSrc}/$1`,
    "^@/(.*)$": `${webSrc}/$1`,
  },
  // Shared web files resolve their bare imports (e.g. zod) from the app's node_modules.
  modulePaths: ["<rootDir>/node_modules"],
  transformIgnorePatterns: [
    "/node_modules/(?!(.pnpm|react-native|@react-native|@react-native-community|expo|@expo|@expo-google-fonts|react-navigation|@react-navigation|@noble))",
    "/node_modules/@react-native/babel-preset/",
  ],
  collectCoverageFrom: ["src/**/*.{ts,tsx}", "!src/**/*.d.ts"],
  coverageThreshold,
};
