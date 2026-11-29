/* eslint-disable @typescript-eslint/no-require-imports -- Expo loads config plugins with require() */
const { withAppBuildGradle } = require("expo/config-plugins");

/**
 * Release signing for APKs built in GitHub Actions (contract P9, §11 item 14).
 *
 * `expo prebuild --clean` regenerates `android/`, so this plugin writes the signing
 * config instead of the repo keeping it. It acts only when
 * `CARDVERT_ANDROID_KEYSTORE_FILE` is set at prebuild time. Otherwise the Expo template
 * is left unchanged. Gradle reads the keystore path and passwords from the environment
 * at build time, so no secret is ever written into `build.gradle`.
 */

const KEYSTORE_FILE_ENV = "CARDVERT_ANDROID_KEYSTORE_FILE";

const RELEASE_SIGNING_CONFIG = `
        release {
            // Added by plugins/with-release-signing.js; values come from the CI environment.
            storeFile file(System.getenv("${KEYSTORE_FILE_ENV}"))
            storePassword System.getenv("CARDVERT_ANDROID_KEYSTORE_PASSWORD")
            keyAlias System.getenv("CARDVERT_ANDROID_KEY_ALIAS")
            keyPassword System.getenv("CARDVERT_ANDROID_KEY_PASSWORD")
            storeType "pkcs12"
        }`;

const DEBUG_SIGNING = "signingConfig signingConfigs.debug";

/**
 * Adds a `release` signing config and makes the release build type use it.
 * @param {string} gradle contents of android/app/build.gradle
 * @returns {string}
 */
function applyReleaseSigning(gradle) {
  if (gradle.includes("signingConfigs.release")) return gradle;

  const signingConfigs = gradle.indexOf("signingConfigs {");
  const buildTypes = gradle.indexOf("buildTypes {");
  const release = buildTypes < 0 ? -1 : gradle.indexOf("release {", buildTypes);
  const releaseSigning = release < 0 ? -1 : gradle.indexOf(DEBUG_SIGNING, release);
  const releaseEnd = release < 0 ? -1 : gradle.indexOf("}", release);
  // Fail the build rather than ship an APK signed with the template's debug key.
  if (signingConfigs < 0 || releaseSigning < 0 || releaseSigning > releaseEnd)
    throw new Error("with-release-signing: android/app/build.gradle no longer matches the Expo template");

  const insertAt = signingConfigs + "signingConfigs {".length;
  const signed =
    gradle.slice(0, releaseSigning) +
    "signingConfig signingConfigs.release" +
    gradle.slice(releaseSigning + DEBUG_SIGNING.length);
  return signed.slice(0, insertAt) + RELEASE_SIGNING_CONFIG + signed.slice(insertAt);
}

/** @type {import("expo/config-plugins").ConfigPlugin} */
const withReleaseSigning = (config) => {
  if (!process.env[KEYSTORE_FILE_ENV]) return config;
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== "groovy")
      throw new Error("with-release-signing: expected a Groovy android/app/build.gradle");
    mod.modResults.contents = applyReleaseSigning(mod.modResults.contents);
    return mod;
  });
};

module.exports = withReleaseSigning;
module.exports.applyReleaseSigning = applyReleaseSigning;
