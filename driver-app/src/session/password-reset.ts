/**
 * Forgot and reset password, ported from the website
 * (`app/forgot-password/actions.ts`, `app/reset-password/actions.ts`), with the
 * rules and wording imported from `frontend/src/lib/auth/password-rules.ts`. In the
 * app the reset link is pasted from the email, never opened as an app link (staff and
 * advertiser reset emails use the same address), and only its token is kept, in
 * memory, for as long as the screen is open.
 */

import { ApiError } from "@web/lib/api/errors";
import {
  NEW_PASSWORD_TOO_SHORT,
  PASSWORD_RESET_COPY,
  PASSWORD_RESET_REQUEST_ERRORS,
  newPasswordRefusal,
  passwordResetCompleteSchema,
  passwordResetRequestSchema,
  type NewPasswordRefusal,
} from "@web/lib/auth/password-rules";
import type { ApiClient } from "../api/client";
import { publicErrorMessage } from "../api/public-error";
import {
  RESET_PASSWORD_LINK,
  takePastedLink,
  type ClipboardAccess,
  type EmailLinkProblem,
} from "./link-parser";

export const RESET_COPY = {
  // Website wording, imported from frontend/src/lib/auth/password-rules.ts.
  ...PASSWORD_RESET_COPY,
  requestNotConfigured: PASSWORD_RESET_REQUEST_ERRORS.EMAIL_NOT_CONFIGURED,
  requestRateLimited: PASSWORD_RESET_REQUEST_ERRORS.PASSWORD_RESET_RATE_LIMITED,
  // App only: the link is pasted rather than opened.
  pasteAction: "Paste the link from your email",
  notALink: "That isn't a link. Copy the whole link from your Cardvert email and paste it here.",
  wrongSite: "That link isn't from Cardvert. Copy the link from your Cardvert email.",
  wrongPage: "That isn't a password reset link. Copy the reset link from your Cardvert email.",
} as const;

export interface ResetRequestState {
  error?: string;
  /** What is wrong with the typed address, shown under it. */
  emailError?: string;
  done?: string;
  email?: string;
}

/** "Forgot password": always the same answer, whether or not the email has an account. */
export async function requestPasswordReset(api: ApiClient, email: string): Promise<ResetRequestState> {
  const parsed = passwordResetRequestSchema.safeParse({ email });
  if (!parsed.success)
    return {
      emailError: parsed.error.flatten().fieldErrors.email?.[0] ?? RESET_COPY.emailInvalid,
      email,
    };
  try {
    await api.POST("/api/v1/auth/password-reset/request", { body: { email: parsed.data.email } });
  } catch (error) {
    return {
      error: publicErrorMessage(error, PASSWORD_RESET_REQUEST_ERRORS, RESET_COPY.requestUnavailable),
      email: parsed.data.email,
    };
  }
  return { done: RESET_COPY.requestDone, email: parsed.data.email };
}

export interface ResetCompleteState extends NewPasswordRefusal {
  /** The link is expired or used: offer "Get a new link". */
  requestNewLink?: boolean;
  done?: string;
}

export async function completePasswordReset(
  api: ApiClient,
  input: { token: string; newPassword: string; confirmPassword: string },
): Promise<ResetCompleteState> {
  const parsed = passwordResetCompleteSchema.safeParse(input);
  if (!parsed.success) return newPasswordRefusal(parsed.error);
  try {
    await api.POST("/api/v1/auth/password-reset/complete", {
      body: { token: parsed.data.token, new_password: parsed.data.newPassword },
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === "PASSWORD_TOO_SHORT") return NEW_PASSWORD_TOO_SHORT;
    return {
      ...(error instanceof ApiError && error.code === "PASSWORD_RESET_INVALID"
        ? { requestNewLink: true }
        : {}),
      error: publicErrorMessage(error, { PASSWORD_RESET_INVALID: RESET_COPY.linkInvalid }, RESET_COPY.resetFailed),
    };
  }
  return { done: RESET_COPY.resetDone };
}

const LINK_PROBLEMS: Readonly<Record<EmailLinkProblem, string>> = {
  not_a_link: RESET_COPY.notALink,
  wrong_site: RESET_COPY.wrongSite,
  wrong_page: RESET_COPY.wrongPage,
  incomplete: RESET_COPY.linkIncomplete,
};

export interface ResetFlowState extends ResetCompleteState {
  /** True once a usable link has been pasted; the token itself is never exposed. */
  hasLink: boolean;
  pending: boolean;
}

/**
 * The reset screen's state. It holds the token of the most recently pasted link only.
 * Pasting a new link replaces the old one at once, and the answer to a request made
 * with the old link is ignored, so a stale "expired" can never land on the new link.
 */
export class PasswordResetFlow {
  private token: string | null = null;
  private generation = 0;
  private state: ResetFlowState = { hasLink: false, pending: false };
  private readonly listeners = new Set<(state: ResetFlowState) => void>();

  constructor(
    private readonly api: ApiClient,
    private readonly websiteOrigin: string,
    private readonly clipboard?: ClipboardAccess,
  ) {}

  getState(): ResetFlowState {
    return this.state;
  }

  subscribe(listener: (state: ResetFlowState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(state: ResetFlowState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  /** Reads the token from a pasted link; the link text itself is not kept. */
  async pasteLink(text: string): Promise<boolean> {
    const generation = ++this.generation;
    this.token = null;
    this.set({ hasLink: false, pending: false });
    const result = await takePastedLink(text, this.websiteOrigin, RESET_PASSWORD_LINK, this.clipboard);
    if (generation !== this.generation) return false;
    if (!result.ok) {
      this.set({ hasLink: false, pending: false, error: LINK_PROBLEMS[result.problem] });
      return false;
    }
    this.token = result.token;
    this.set({ hasLink: true, pending: false });
    return true;
  }

  async complete(newPassword: string, confirmPassword: string): Promise<void> {
    const token = this.token;
    if (!token || this.state.pending) return;
    const generation = this.generation;
    this.set({ hasLink: true, pending: true });
    const result = await completePasswordReset(this.api, { token, newPassword, confirmPassword });
    // A new link was pasted while this one was being checked: its answer is dropped.
    if (generation !== this.generation) return;
    // A link is single-use: once it worked or was refused as invalid, it is forgotten.
    if (result.done || result.requestNewLink) this.token = null;
    this.set({ ...result, hasLink: this.token !== null, pending: false });
  }

  /** Leaving the screen: nothing of the link survives. */
  clear(): void {
    this.generation += 1;
    this.token = null;
    this.set({ hasLink: false, pending: false });
  }
}
