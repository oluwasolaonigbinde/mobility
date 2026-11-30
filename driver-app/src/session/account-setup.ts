/**
 * Driver account setup, ported from the website (`app/driver-account-setup/`), with
 * the rules and wording imported from `frontend/src/lib/auth/account-setup-rules.ts`.
 * The link from the approval email is pasted ("Paste the link from your email") or
 * handed over by an App Link; both go through the shared link parser
 * (`ACCOUNT_SETUP_LINK`). Only its token is kept, in memory, for as long as the screen
 * is open; it is sent only to the API, with no bearer, and never stored, logged or put
 * in a navigation parameter.
 */

import { ApiError } from "@web/lib/api/errors";
import {
  ACCOUNT_SETUP_COPY,
  ACCOUNT_SETUP_ERRORS,
  accountSetupSchema,
} from "@web/lib/auth/account-setup-rules";
import type { ApiClient } from "../api/client";
import { publicErrorMessage } from "../api/public-error";
import { ACCOUNT_SETUP_LINK, type EmailLinkKind, type EmailLinkProblem, type EmailLinkResult } from "./link-parser";

export const SETUP_COPY = {
  // Website wording, imported from frontend/src/lib/auth/account-setup-rules.ts.
  ...ACCOUNT_SETUP_COPY,
  // App only: the link is pasted rather than opened.
  pasteAction: "Paste the link from your email",
  linkAccepted: "Link added. Choose your password.",
  notALink: "That isn't a link. Copy the whole link from your Cardvert email and paste it here.",
  wrongSite: "That link isn't from Cardvert. Copy the link from your Cardvert email.",
  wrongPage: "That isn't an account set-up link. Copy the set-up link from your Cardvert email.",
} as const;

export interface SetupCompleteState {
  error?: string;
  /** The link is expired, used or refused: it is forgotten and a new one is needed. */
  linkSpent?: boolean;
  done?: string;
}

export async function completeAccountSetup(
  api: ApiClient,
  input: { token: string; newPassword: string; confirmPassword: string },
): Promise<SetupCompleteState> {
  const parsed = accountSetupSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? SETUP_COPY.checkFields };
  try {
    await api.POST("/api/v1/auth/driver-account-setup/complete", {
      body: { token: parsed.data.token, new_password: parsed.data.newPassword },
    });
  } catch (error) {
    return {
      ...(error instanceof ApiError && error.code === "DRIVER_ACCOUNT_SETUP_INVALID" ? { linkSpent: true } : {}),
      error: publicErrorMessage(error, ACCOUNT_SETUP_ERRORS, SETUP_COPY.unavailable),
    };
  }
  return { done: SETUP_COPY.done };
}

// --- App Links hand the link over here, in memory, until the screen takes it ----------

let handedOver: { token: string | null } | null = null;
const listeners = new Set<() => void>();

/** For an App Link: the parsed token, or null when the link carried no usable one. */
export function handOverAccountSetupLink(token: string | null): void {
  handedOver = { token };
  for (const listener of listeners) listener();
}

/** Takes the link handed over, once; null when there is none. */
export function takeAccountSetupLink(): { token: string | null } | null {
  const link = handedOver;
  handedOver = null;
  return link;
}

export function onAccountSetupLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// --- The screen's state --------------------------------------------------------------

export interface SetupFlowState extends SetupCompleteState {
  /** True once a usable link is held; the token itself is never exposed. */
  hasLink: boolean;
  /** The website's "This link is incomplete" page: the right link with no usable token. */
  incomplete: boolean;
  pending: boolean;
}

const PASTE_PROBLEMS: Readonly<Record<Exclude<EmailLinkProblem, "incomplete">, string>> = {
  not_a_link: SETUP_COPY.notALink,
  wrong_site: SETUP_COPY.wrongSite,
  wrong_page: SETUP_COPY.wrongPage,
};

const IDLE: SetupFlowState = { hasLink: false, incomplete: false, pending: false };

/**
 * Holds the token of the most recent link only. A new link replaces the old one at
 * once and the answer to a request made with the old one is ignored. Once the link
 * worked or was refused as spent it is forgotten.
 */
export class AccountSetupFlow {
  private token: string | null = null;
  private generation = 0;
  private state: SetupFlowState = IDLE;
  private readonly listeners = new Set<(state: SetupFlowState) => void>();

  constructor(
    private readonly api: ApiClient,
    private readonly readLink: (text: string, kind: EmailLinkKind) => Promise<EmailLinkResult>,
  ) {}

  getState(): SetupFlowState {
    return this.state;
  }

  subscribe(listener: (state: SetupFlowState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(state: SetupFlowState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  /** A link opened as an App Link, already parsed: its token, or null if it had none. */
  useLink(token: string | null): void {
    this.generation += 1;
    this.token = token;
    this.set({ ...IDLE, hasLink: token !== null, incomplete: token === null });
  }

  /** Reads the token from a pasted link; the link text itself is not kept. */
  async pasteLink(text: string): Promise<boolean> {
    const generation = ++this.generation;
    this.token = null;
    this.set(IDLE);
    const result = await this.readLink(text, ACCOUNT_SETUP_LINK);
    if (generation !== this.generation) return false;
    if (result.ok) {
      this.useLink(result.token);
      return true;
    }
    if (result.problem === "incomplete") this.useLink(null);
    else this.set({ ...IDLE, error: PASTE_PROBLEMS[result.problem] });
    return result.problem === "incomplete";
  }

  async complete(newPassword: string, confirmPassword: string): Promise<void> {
    const token = this.token;
    if (!token || this.state.pending) return;
    const generation = this.generation;
    this.set({ ...IDLE, hasLink: true, pending: true });
    const result = await completeAccountSetup(this.api, { token, newPassword, confirmPassword });
    if (generation !== this.generation) return;
    if (result.done || result.linkSpent) this.token = null;
    this.set({ ...IDLE, ...result, hasLink: this.token !== null });
  }

  /** Leaving the screen: nothing of the link survives. */
  clear(): void {
    this.generation += 1;
    this.token = null;
    this.set(IDLE);
  }
}
