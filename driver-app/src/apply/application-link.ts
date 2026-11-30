import type { EmailLinkProblem } from "../session/link-parser";

/**
 * The application link from the email, in memory only (contract P13, §11 items 6 and 7):
 * the website's `lib/apply/application-link.ts` for the phone. The website reads the
 * token from the address bar once and forgets the address; the app reads it from a
 * pasted link through the shared link parser (`APPLICATION_LINK`), and an App Link
 * hands its token over here. Either way only the token is kept, here until the Apply
 * screen takes it and then in that screen's memory, never in storage, a log or
 * navigation params.
 */

export type ApplicationLink = { token: string | null; invalid: boolean };

let handedOver: ApplicationLink | null = null;
const listeners = new Set<() => void>();

/**
 * For an App Link (or any other way the app is given the link): the parsed token, or
 * null when the link carried no usable one, as the website treats a bad fragment.
 * The Apply screen takes it at once if it is open, or when it opens.
 */
export function handOverApplicationLink(token: string | null): void {
  handedOver = token ? { token, invalid: false } : { token: null, invalid: true };
  for (const listener of listeners) listener();
}

/** Takes the link handed over, once; null when there is none. */
export function takeApplicationLink(): ApplicationLink | null {
  const link = handedOver;
  handedOver = null;
  return link;
}

export function onApplicationLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** App-only wording: a pasted link that isn't an application link at all. */
export const APPLY_LINK_COPY = {
  pasteAction: "Paste the link from your email",
  pasteHint: "Already applied? Paste the link from your latest Cardvert email to carry on.",
  notALink: "That isn't a link. Copy the whole link from your Cardvert email and paste it here.",
  wrongSite: "That link isn't from Cardvert. Copy the link from your Cardvert email.",
  wrongPage: "That isn't an application link. Copy the link from your latest Cardvert email.",
} as const;

/**
 * The message for a pasted link that is not an application link. A link to the right
 * page whose token is missing or unreadable is not refused here: it opens as an
 * unavailable link, as the website shows one.
 */
export function pastedLinkProblem(problem: EmailLinkProblem): string | null {
  if (problem === "not_a_link") return APPLY_LINK_COPY.notALink;
  if (problem === "wrong_site") return APPLY_LINK_COPY.wrongSite;
  if (problem === "wrong_page") return APPLY_LINK_COPY.wrongPage;
  return null;
}
