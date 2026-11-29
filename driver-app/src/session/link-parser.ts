/**
 * The one parser for links pasted from a Cardvert email (contract §11 item 6, P13).
 * It accepts only https, on the configured website host, on one exact route, with the
 * expected key in the fragment. The token is read from the link and the link itself
 * is then forgotten: nothing here stores or logs it.
 *
 * PR1 uses it for password reset. PR5 reuses it for the application and account-setup
 * links, which is why the route and key are parameters.
 */

export interface EmailLinkKind {
  /** Exact path, e.g. "/reset-password". */
  route: string;
  /** The fragment key that carries the token. */
  fragmentKey: string;
  /** Some links carry a query (`/apply?step=…`); it is ignored, never required. */
  allowQuery?: boolean;
}

export const RESET_PASSWORD_LINK: EmailLinkKind = { route: "/reset-password", fragmentKey: "token" };
export const APPLICATION_LINK: EmailLinkKind = {
  route: "/apply",
  fragmentKey: "application_access_token",
  allowQuery: true,
};
export const ACCOUNT_SETUP_LINK: EmailLinkKind = {
  route: "/driver-account-setup",
  fragmentKey: "token",
};

export type EmailLinkProblem = "not_a_link" | "wrong_site" | "wrong_page" | "incomplete";
export type EmailLinkResult = { ok: true; token: string } | { ok: false; problem: EmailLinkProblem };

const MAX_TOKEN_LENGTH = 512;
// scheme://authority/path?query#fragment — split by hand so the result does not depend
// on the phone's URL implementation.
const LINK = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(?:#(.*))?$/i;

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return null;
  }
}

/** `host[:port]` of an https origin such as the app's configured website. */
function originHost(origin: string): string | null {
  const match = LINK.exec(origin.trim());
  if (!match || match[1]?.toLowerCase() !== "https") return null;
  return (match[2] ?? "").toLowerCase().replace(/:443$/, "") || null;
}

export function parseEmailLink(input: string, websiteOrigin: string, kind: EmailLinkKind): EmailLinkResult {
  const text = input.trim();
  const expectedHost = originHost(websiteOrigin);
  const match = LINK.exec(text);
  if (!match || !expectedHost || /\s/.test(text)) return { ok: false, problem: "not_a_link" };
  const [, scheme = "", authority = "", path = "", query, fragment] = match;
  if (scheme.toLowerCase() !== "https") return { ok: false, problem: "wrong_site" };
  // No credentials, and the host must be the configured one exactly (no look-alikes).
  if (authority.includes("@") || authority.toLowerCase().replace(/:443$/, "") !== expectedHost)
    return { ok: false, problem: "wrong_site" };
  if (path !== kind.route || (query !== undefined && query !== "?" && !kind.allowQuery))
    return { ok: false, problem: "wrong_page" };
  if (fragment === undefined) return { ok: false, problem: "incomplete" };
  const values: string[] = [];
  let otherTokenKey = false;
  for (const pair of fragment.split("&")) {
    const separator = pair.indexOf("=");
    const key = decode(separator < 0 ? pair : pair.slice(0, separator));
    if (key === kind.fragmentKey) values.push(separator < 0 ? "" : pair.slice(separator + 1));
    else if (key !== null && /token/i.test(key)) otherTokenKey = true;
  }
  // A link for another page's token (e.g. an application link) is the wrong link.
  if (values.length === 0) return { ok: false, problem: otherTokenKey ? "wrong_page" : "incomplete" };
  const token = values.length === 1 ? decode(values[0] ?? "") : null;
  if (!token || token.length > MAX_TOKEN_LENGTH || /[\u0000- \u007f-\u009f]/u.test(token))
    return { ok: false, problem: "incomplete" };
  return { ok: true, token };
}

/** The phone's clipboard, as far as the parser needs it. */
export interface ClipboardAccess {
  getString(): Promise<string>;
  setString(value: string): Promise<void>;
}

/**
 * Reads the token from a pasted link, then clears the clipboard if it still holds
 * that same link, so the one-time link does not linger where other apps can read it.
 * The caller keeps only the returned token, in memory.
 */
export async function takePastedLink(
  input: string,
  websiteOrigin: string,
  kind: EmailLinkKind,
  clipboard?: ClipboardAccess,
): Promise<EmailLinkResult> {
  const result = parseEmailLink(input, websiteOrigin, kind);
  if (result.ok && clipboard) {
    try {
      if ((await clipboard.getString()).trim() === input.trim()) await clipboard.setString("");
    } catch {
      // The clipboard is not readable on this phone; the token is still usable.
    }
  }
  return result;
}
