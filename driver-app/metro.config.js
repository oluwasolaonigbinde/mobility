// Metro: lets the app import pure modules straight from the website's source tree
// (../frontend/src/lib) instead of copying them. See README "Shared web code".
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const webRoot = path.resolve(projectRoot, "../frontend");
const webSrc = path.join(webRoot, "src");

const config = getDefaultConfig(projectRoot);

// Only the shared library folder and the brand/icon images are visible to the bundler.
config.watchFolders = [
  path.join(webSrc, "lib"),
  path.join(webRoot, "public", "brand"),
  path.join(webRoot, "public", "icons"),
];

// Shared files resolve their own bare imports (e.g. zod) from the app's node_modules
// when the website's dependencies are not installed.
config.resolver.nodeModulesPaths = [path.join(projectRoot, "node_modules")];

// `@web/…` is the app's alias; `@/…` is the website's own alias used inside shared files.
const defaultResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const alias = /^@web\/(.*)$/.exec(moduleName) ?? /^@\/(.*)$/.exec(moduleName);
  const target = alias ? path.join(webSrc, alias[1]) : moduleName;
  return (defaultResolve ?? context.resolveRequest)(context, target, platform);
};

module.exports = config;
