/**
 * Reads a private file from its short-lived signed address into a same-page blob: URL.
 * The page's security policy allows fetching from storage and blob: images, never
 * remote images or embedded frames, so a signed address is never put in an <img>.
 */
const VIEWABLE = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

export type PrivateFile = { url: string; isPdf: boolean } | { error: string };

export async function loadPrivateFile(signedUrl: string): Promise<PrivateFile> {
  try {
    const response = await fetch(signedUrl, {
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) return { error: "Couldn't load" };
    const blob = await response.blob();
    if (!VIEWABLE.has(blob.type)) return { error: "Can't be shown" };
    return { url: URL.createObjectURL(blob), isPdf: blob.type === "application/pdf" };
  } catch {
    return { error: "Couldn't load" };
  }
}
