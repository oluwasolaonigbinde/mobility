import { Linking } from "react-native";

/**
 * Driver pages whose native screens arrive in later stages (contract §11 item 16).
 * Until then the app opens the same page on the website in the phone's browser.
 * Each later PR swaps its own screen in and removes its entry here.
 */
export const WEBSITE_PAGES = {
  jobs: "/driver/assignments",
  earnings: "/driver/earnings",
  // Profile's native screen links here for everything but sign-out until PR4.
  profile: "/driver/profile",
  help: "/driver/help",
  // The website has no notifications page: the bell's panel lives in the /driver header.
  notifications: "/driver",
  // The application journey is ported in PR5.
  apply: "/apply",
} as const;

export type WebsitePage = keyof typeof WEBSITE_PAGES;

function websiteOrigin(websiteBaseUrl: string): string {
  const base = new URL(websiteBaseUrl);
  if (base.protocol !== "https:") throw new Error("The website base URL must be https");
  return base.origin;
}

export function websitePageUrl(websiteBaseUrl: string, page: WebsitePage): string {
  return new URL(WEBSITE_PAGES[page], websiteOrigin(websiteBaseUrl)).href;
}

/**
 * A link the shared web modules produce (for example a journey step's
 * `/driver/assignments#photos-…`), on the website. Only driver pages and `/apply`
 * are allowed, so a bad value can never send the driver somewhere else.
 */
export function websitePathUrl(websiteBaseUrl: string, path: string): string {
  if (!/^\/(driver|apply)(?=$|[/?#])/.test(path)) throw new Error("Not a driver page");
  const url = new URL(path, websiteOrigin(websiteBaseUrl));
  return url.href;
}

export async function openWebsitePage(websiteBaseUrl: string, page: WebsitePage): Promise<void> {
  await Linking.openURL(websitePageUrl(websiteBaseUrl, page));
}
