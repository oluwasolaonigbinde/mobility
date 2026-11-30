/**
 * Every driver page is native since stage 5 (contract §11 item 16). What is left is a
 * link the shared web modules produce that the app has no screen for: it opens on the
 * website in the phone's browser.
 */

function websiteOrigin(websiteBaseUrl: string): string {
  const base = new URL(websiteBaseUrl);
  if (base.protocol !== "https:") throw new Error("The website base URL must be https");
  return base.origin;
}

/**
 * A link the shared web modules produce (for example a journey step's
 * `/driver/assignments#photos-…`), on the website. Only driver pages are allowed, so a
 * bad value can never send the driver somewhere else.
 */
export function websitePathUrl(websiteBaseUrl: string, path: string): string {
  if (!/^\/driver(?=$|[/?#])/.test(path)) throw new Error("Not a driver page");
  const url = new URL(path, websiteOrigin(websiteBaseUrl));
  return url.href;
}
