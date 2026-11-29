import Constants from "expo-constants";

/** Build-time hosts from app.config.ts `extra`; re-checked here so a bad build fails closed. */
export interface AppConfig {
  apiBaseUrl: string;
  websiteBaseUrl: string;
}

function origin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function readAppConfig(extra: unknown = Constants.expoConfig?.extra): AppConfig {
  const values = (extra ?? {}) as Record<string, unknown>;
  const apiBaseUrl = origin(values.apiBaseUrl);
  const websiteBaseUrl = origin(values.websiteBaseUrl);
  if (!apiBaseUrl || !websiteBaseUrl) throw new Error("Cardvert Driver build is missing its https hosts");
  return { apiBaseUrl, websiteBaseUrl };
}
