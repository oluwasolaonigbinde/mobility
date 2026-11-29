// `npm run simulate`: the headless trip simulation against a real API (README).
const base = require("./jest.config.js");

/** @type {import("jest").Config} */
module.exports = {
  ...base,
  testMatch: ["<rootDir>/scripts/**/*.sim.ts"],
  collectCoverage: false,
  coverageThreshold: undefined,
};
