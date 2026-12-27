/**
 * The driver's session (contract P4, P5 and §11 item 5).
 *
 * - The access token lives only in the phone's secure storage; the password is used
 *   for one request and never kept.
 * - One refresh routine, shared by the screens and the background task.
 * - Every change of credential (sign-in, sign-out, password change, account switch)
 *   runs under one lock, and a reply is applied only if it still belongs to the token
 *   that asked, so a late reply can never undo a newer sign-in.
 * - A lapse mid-trip (revoked, or past the 12-hour cap) clears the token but keeps the
 *   driver as the owner of the trip data on the phone, so recording carries on and
 *   only that same driver resumes sending it.
 */

import { ApiError } from "@web/lib/api/errors";
import { CHANGE_PASSWORD_COPY, changePasswordSchema } from "@web/lib/auth/password-rules";
import {
  SIGN_IN_COPY,
  SIGN_OUT_UNCONFIRMED,
  credentialsSchema,
  signInFailureMessage,
} from "@web/lib/auth/sign-in-rules";
import { SIGNED_OUT } from "@web/lib/trips/tracker-messages";
import { createApiClient, logout as logoutRequest, type ApiClient } from "../api/client";
import { publicErrorMessage } from "../api/public-error";
import type { SecretStore } from "../engine/crypto";
import type { SignOutBlock } from "../engine/sync-engine";
import { log } from "../log/logger";
import { refreshDecision, tokenTiming, type TokenTiming } from "./token";

export const SESSION_COPY = {
  // The website's sign-in, sign-out and change-password wording, imported from the
  // shared modules (frontend/src/lib/auth/sign-in-rules.ts and password-rules.ts).
  ...SIGN_IN_COPY,
  ...CHANGE_PASSWORD_COPY,
  signOutUnconfirmed: SIGN_OUT_UNCONFIRMED,
  signedOut: SIGNED_OUT,
  // The API's own refusal for a non-driver account on the app (D177).
  driversOnly: "This app is for Cardvert drivers.",
  // App only: sign-out is refused while a trip, an unanswered Start or unsent points
  // are on the phone.
  signOutDuringTrip: "End your trip before signing out.",
  signOutWhileStarting:
    "Cardvert couldn't confirm whether your trip started. Check your connection, then try signing out again.",
  signOutWithUnsent:
    "Some trip updates haven't reached Cardvert yet. Keep the app open until they are sent, then sign out.",
  // App only: another driver's unsent trip is on this phone.
  removeOtherTrip:
    "Another driver's trip is still saved on this phone and hasn't all been sent. Signing in will remove it, and that driving may not be paid.",
} as const;

export type SessionStatus =
  | "loading"
  | "signed_out"
  | "active"
  | "must_change_password"
  /** The session ended on its own (revoked or past 12 hours); trip data is kept. */
  | "lapsed";

export type LapseReason = "revoked" | "expired" | "not_driver";

/** The API's code for the end of a session, as the reason the app shows. */
function lapseReasonFor(code: string | undefined): LapseReason {
  if (code === "SESSION_EXPIRED") return "expired";
  if (code === "DRIVER_APP_ONLY") return "not_driver";
  return "revoked";
}

export interface SessionState {
  status: SessionStatus;
  /** The signed-in driver, or after a lapse or sign-out the driver whose data is here. */
  driverId: string | null;
  /** `not_driver`: the API refused the account as not a driver (show `driversOnly`). */
  lapseReason: LapseReason | null;
  /** A different driver has signed in and must confirm removing the other trip. */
  accountSwitchPending: boolean;
}

interface SessionRecord extends TokenTiming {
  token: string;
  driverId: string;
  mustChangePassword: boolean;
  lastRefreshAttemptMs: number | null;
}

interface OwnerRecord {
  driverId: string;
  lapsed: LapseReason | null;
}

interface IssuedSession {
  access_token: string;
  expires_in: number;
  user: { id: string; role: string; must_change_password: boolean };
}

/** What the session needs from the trip engine; wired by the runtime. */
export interface SessionHooks {
  /** True when this driver has an open trip or trip data left on the phone. */
  hasTripData(driverId: string): Promise<boolean>;
  /** Removes a driver's trip data and key from the phone. */
  removeDriverData(driverId: string): Promise<void>;
  /**
   * Runs one sign-out attempt in the trip engine's turn, so it can never overlap
   * Start. The attempt is told why sign-out is not allowed right now, if it is not.
   */
  guardSignOut(attempt: (block: SignOutBlock | null) => Promise<LogoutResult>): Promise<LogoutResult>;
}

export interface SessionOptions {
  baseUrl: string;
  secrets: SecretStore;
  hooks: SessionHooks;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}

export type LoginResult =
  | { status: "signed_in" }
  | { status: "must_change_password" }
  /** Show `SESSION_COPY.removeOtherTrip`, then confirm or cancel the switch. */
  | { status: "confirm_removal" }
  | { status: "invalid"; fieldErrors: Partial<Record<"email" | "password", string>> }
  | { status: "failed"; error: string };

export type LogoutResult =
  | { status: "signed_out"; everywhere: boolean }
  | { status: "blocked"; reason: SignOutBlock; error: string }
  | { status: "failed"; error: string };

export type ChangePasswordResult =
  | { status: "changed" }
  | {
      status: "invalid";
      fieldErrors: Partial<Record<"currentPassword" | "newPassword" | "confirmPassword", string>>;
    }
  | { status: "failed"; error: string };

export type RefreshOutcome =
  | "no_session"
  | "fresh"
  | "capped"
  | "throttled"
  | "refreshed"
  | "expired"
  | "revoked"
  | "failed"
  | "unreachable"
  | "superseded";

export type SessionCheck = "valid" | "missing" | "revoked" | "wrong-role" | "unavailable";

const SIGN_OUT_REFUSALS: Readonly<Record<SignOutBlock, string>> = {
  trip: SESSION_COPY.signOutDuringTrip,
  starting: SESSION_COPY.signOutWhileStarting,
  unsent: SESSION_COPY.signOutWithUnsent,
};

const SESSION_KEY = "cardvert.session";
const OWNER_KEY = "cardvert.device-owner";

function bearerOf(input: RequestInfo | URL, init?: RequestInit): string | null {
  const headers =
    typeof input === "object" && "headers" in input ? input.headers : new Headers(init?.headers);
  const value = headers.get("authorization");
  return value?.toLowerCase().startsWith("bearer ") ? value.slice(7) : null;
}

async function errorCodeOf(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.clone().json()) as { error?: { code?: unknown } };
    return typeof body.error?.code === "string" ? body.error.code : undefined;
  } catch {
    return undefined;
  }
}

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export class SessionManager {
  private state: SessionState = {
    status: "loading",
    driverId: null,
    lapseReason: null,
    accountSwitchPending: false,
  };
  private readonly listeners = new Set<(state: SessionState) => void>();
  private readonly now: () => number;
  private readonly baseFetch: typeof globalThis.fetch;
  private record: SessionRecord | null = null;
  private owner: OwnerRecord | null = null;
  /** A sign-in for a different driver, held in memory until removal is confirmed. */
  private pendingSwitch: { issued: IssuedSession; obtainedAtMs: number } | null = null;
  private credentialTail: Promise<void> = Promise.resolve();
  private refreshing: Promise<RefreshOutcome> | null = null;
  private restored: Promise<void> | null = null;

  /** Authenticated calls: adds the current bearer and watches for a dead session. */
  readonly api: ApiClient;
  /** Calls made before sign-in (sign-in, password reset): never carry a bearer. */
  readonly publicApi: ApiClient;

  constructor(private readonly options: SessionOptions) {
    this.now = options.now ?? Date.now;
    this.baseFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.api = createApiClient({
      baseUrl: options.baseUrl,
      getToken: () => this.record?.token ?? null,
      fetch: (input, init) => this.guardedFetch(input, init),
    });
    this.publicApi = createApiClient({ baseUrl: options.baseUrl, fetch: this.baseFetch });
  }

  // --- state ------------------------------------------------------------------------

  getState(): SessionState {
    return this.state;
  }

  subscribe(listener: (state: SessionState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** True when uploads may be tried: signed in and not locked behind a password change. */
  canUpload(): boolean {
    return this.state.status === "active";
  }

  private publish(): void {
    const record = this.record;
    const next: SessionState = record
      ? {
          status: record.mustChangePassword ? "must_change_password" : "active",
          driverId: record.driverId,
          lapseReason: null,
          accountSwitchPending: this.pendingSwitch !== null,
        }
      : {
          status: this.owner?.lapsed ? "lapsed" : "signed_out",
          driverId: this.owner?.driverId ?? null,
          lapseReason: this.owner?.lapsed ?? null,
          accountSwitchPending: this.pendingSwitch !== null,
        };
    const changed = (Object.keys(next) as (keyof SessionState)[]).some(
      (key) => next[key] !== this.state[key],
    );
    this.state = next;
    if (changed) for (const listener of this.listeners) listener(next);
  }

  /** One credential change at a time; replies are applied in the order they were asked. */
  private locked<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.credentialTail.then(operation);
    this.credentialTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  // --- storage ----------------------------------------------------------------------

  /** Loads the saved session. Safe to call from the screens and the background task. */
  restore(): Promise<void> {
    this.restored ??= this.locked(async () => {
      const { secrets } = this.options;
      const record = parseJson<SessionRecord>(await secrets.getItem(SESSION_KEY));
      this.owner = parseJson<OwnerRecord>(await secrets.getItem(OWNER_KEY));
      this.record =
        record && typeof record.token === "string" && typeof record.driverId === "string"
          ? record
          : null;
      if (this.record && this.now() >= this.record.capAtMs) await this.lapseLocked("expired");
      this.publish();
    });
    return this.restored;
  }

  private async saveRecord(record: SessionRecord | null): Promise<void> {
    this.record = record;
    if (record) await this.options.secrets.setItem(SESSION_KEY, JSON.stringify(record));
    else await this.options.secrets.deleteItem(SESSION_KEY);
  }

  private async saveOwner(owner: OwnerRecord | null): Promise<void> {
    this.owner = owner;
    if (owner) await this.options.secrets.setItem(OWNER_KEY, JSON.stringify(owner));
    else await this.options.secrets.deleteItem(OWNER_KEY);
  }

  private async storeIssued(issued: IssuedSession, obtainedAtMs: number): Promise<void> {
    await this.saveOwner({ driverId: issued.user.id, lapsed: null });
    await this.saveRecord({
      token: issued.access_token,
      driverId: issued.user.id,
      mustChangePassword: issued.user.must_change_password,
      lastRefreshAttemptMs: null,
      ...tokenTiming(issued.access_token, issued.expires_in, obtainedAtMs),
    });
    this.publish();
  }

  // --- lapse ------------------------------------------------------------------------

  private async lapseLocked(reason: LapseReason): Promise<void> {
    const record = this.record;
    if (!record) return;
    log.warn("session_lapsed", { reason });
    await this.saveOwner({ driverId: record.driverId, lapsed: reason });
    await this.saveRecord(null);
    this.publish();
  }

  /** Clears `token` if it is still the current one. Never touches a newer token. */
  private lapse(token: string, reason: LapseReason): Promise<void> {
    return this.locked(async () => {
      if (this.record?.token === token) await this.lapseLocked(reason);
    });
  }

  /**
   * Every authenticated reply passes through here. A 401 for the token still in use
   * means the session is gone; `PASSWORD_CHANGE_REQUIRED` from any call locks the app
   * to Change password. The follow-up waits its turn behind any credential change in
   * flight, and acts only if the token is still the one that was refused.
   */
  private async guardedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const sent = bearerOf(input, init);
    const response = await this.baseFetch(input, init);
    if (!sent || (response.status !== 401 && response.status !== 403)) return response;
    const code = await errorCodeOf(response);
    if (response.status === 401) {
      void this.lapse(sent, lapseReasonFor(code));
    } else if (code === "PASSWORD_CHANGE_REQUIRED") {
      void this.locked(async () => {
        if (this.record?.token !== sent || this.record.mustChangePassword) return;
        await this.saveRecord({ ...this.record, mustChangePassword: true });
        this.publish();
      });
    } else if (code === "DRIVER_APP_ONLY" || code === "USER_NOT_ACTIVE") {
      // A non-driver or suspended account has no place on the app's route.
      void this.lapse(sent, lapseReasonFor(code));
    }
    return response;
  }

  // --- sign-in ----------------------------------------------------------------------

  async login(email: string, password: string): Promise<LoginResult> {
    await this.restore();
    const parsed = credentialsSchema.safeParse({ email, password });
    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors;
      return {
        status: "invalid",
        fieldErrors: { email: fields.email?.[0], password: fields.password?.[0] },
      };
    }
    return this.locked(async () => {
      let issued: IssuedSession | undefined;
      try {
        ({ data: issued } = await this.publicApi.POST("/api/v1/auth/login", { body: parsed.data }));
      } catch (error) {
        // The API does not say whether the email exists; neither does the app.
        const message =
          error instanceof ApiError && error.code === "DRIVER_APP_ONLY"
            ? SESSION_COPY.driversOnly
            : signInFailureMessage(error);
        return { status: "failed", error: message };
      }
      if (!issued) return { status: "failed", error: SESSION_COPY.signInUnavailable };
      // The server refuses other roles on the app's route; this is the second check.
      if (issued.user.role !== "driver") return { status: "failed", error: SESSION_COPY.driversOnly };
      const obtainedAtMs = this.now();
      const owner = this.owner;
      if (
        owner &&
        owner.driverId !== issued.user.id &&
        (await this.options.hooks.hasTripData(owner.driverId))
      ) {
        // Another driver's unsent trip is on this phone: nothing is stored yet.
        this.pendingSwitch = { issued, obtainedAtMs };
        this.publish();
        return { status: "confirm_removal" };
      }
      await this.adopt(issued, obtainedAtMs);
      return { status: issued.user.must_change_password ? "must_change_password" : "signed_in" };
    });
  }

  private async adopt(issued: IssuedSession, obtainedAtMs: number): Promise<void> {
    const previous = this.owner?.driverId;
    this.pendingSwitch = null;
    // The old token goes first: nothing of the previous account is usable from here on.
    if (this.record && this.record.driverId !== issued.user.id) await this.saveRecord(null);
    if (previous && previous !== issued.user.id) await this.options.hooks.removeDriverData(previous);
    await this.storeIssued(issued, obtainedAtMs);
  }

  /** The driver confirmed that the other driver's trip may be removed. */
  confirmAccountSwitch(): Promise<LoginResult> {
    return this.locked(async () => {
      const pending = this.pendingSwitch;
      if (!pending) return { status: "failed", error: SESSION_COPY.signInUnavailable };
      await this.adopt(pending.issued, pending.obtainedAtMs);
      return {
        status: pending.issued.user.must_change_password ? "must_change_password" : "signed_in",
      };
    });
  }

  /** The driver backed out: the new sign-in is dropped and nothing on the phone changes. */
  cancelAccountSwitch(): Promise<void> {
    return this.locked(async () => {
      this.pendingSwitch = null;
      this.publish();
    });
  }

  // --- refresh ----------------------------------------------------------------------

  /**
   * The one refresh routine. Callers on the screens and in the background task share
   * a single request: under 20 minutes left, at most once per 5 minutes, and never
   * when the 12-hour cap leaves nothing to gain.
   */
  refreshIfNeeded(): Promise<RefreshOutcome> {
    this.refreshing ??= this.runRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async runRefresh(): Promise<RefreshOutcome> {
    await this.restore();
    const record = this.record;
    if (!record) return "no_session";
    const token = record.token;
    const startedAt = this.now();
    const decision = refreshDecision(record, record.lastRefreshAttemptMs, startedAt);
    if (decision === "expired_cap") {
      await this.lapse(token, "expired");
      return "expired";
    }
    if (decision !== "due") return decision;
    await this.locked(async () => {
      if (this.record?.token === token)
        await this.saveRecord({ ...this.record, lastRefreshAttemptMs: startedAt });
    });
    let issued: IssuedSession | undefined;
    try {
      ({ data: issued } = await this.api.POST("/api/v1/auth/refresh"));
    } catch (error) {
      if (!(error instanceof ApiError)) return "unreachable"; // the token is kept
      if (error.status === 401 || (error.status === 403 && error.code !== "PASSWORD_CHANGE_REQUIRED")) {
        const reason = lapseReasonFor(error.code);
        await this.lapse(token, reason);
        return reason === "expired" ? "expired" : "revoked";
      }
      return "failed";
    }
    if (!issued) return "failed";
    const reply = issued;
    return this.locked(async () => {
      const current = this.record;
      // Signed out, password changed or another driver signed in meanwhile.
      if (!current || current.token !== token) return "superseded";
      if (reply.user.role !== "driver" || reply.user.id !== current.driverId) {
        await this.lapseLocked(reply.user.role !== "driver" ? "not_driver" : "revoked");
        return "revoked";
      }
      await this.storeIssued(reply, this.now());
      return "refreshed";
    });
  }

  /** Asks the server whether the session is still good, then refreshes it if due. */
  async check(): Promise<SessionCheck> {
    await this.restore();
    const record = this.record;
    if (!record) return "missing";
    const token = record.token;
    try {
      const { data: me } = await this.api.GET("/api/v1/me");
      if (!me) return "unavailable";
      if (me.user.role !== "driver" || me.user.id !== record.driverId) {
        await this.lapse(token, me.user.role !== "driver" ? "not_driver" : "revoked");
        return "wrong-role";
      }
      const mustChange = me.user.must_change_password;
      await this.locked(async () => {
        if (this.record?.token !== token || this.record.mustChangePassword === mustChange) return;
        await this.saveRecord({ ...this.record, mustChangePassword: mustChange });
        this.publish();
      });
    } catch (error) {
      if (!(error instanceof ApiError)) return "unavailable";
      if (error.status !== 401 && error.status !== 403) return "unavailable";
      await this.lapse(token, lapseReasonFor(error.code));
      return error.code === "DRIVER_APP_ONLY" ? "wrong-role" : "revoked";
    }
    const refreshed = await this.refreshIfNeeded();
    return refreshed === "revoked" || refreshed === "expired" ? "revoked" : "valid";
  }

  // --- sign-out ---------------------------------------------------------------------

  /**
   * Sign out, as the website does it: the server signs the driver out everywhere, and
   * only a confirmed reply counts. A failed request says so and changes nothing here.
   * Refused while a trip is open, a Start has no answer yet or points are still unsent.
   * The check and the request are one turn of the trip engine, so no Start can reach
   * the server between them.
   */
  async logout(): Promise<LogoutResult> {
    await this.restore();
    return this.locked(async () => {
      const record = this.record;
      if (!record) return { status: "signed_out", everywhere: false };
      return this.options.hooks.guardSignOut(async (block) => {
        if (block) return { status: "blocked", reason: block, error: SIGN_OUT_REFUSALS[block] };
        const result = await logoutRequest(
          { baseUrl: this.options.baseUrl, fetch: this.baseFetch },
          record.token,
        );
        if (result.globalRevocationFailed)
          return { status: "failed", error: SESSION_COPY.signOutUnconfirmed };
        // 204: signed out everywhere. 401/403: the token was already dead; drop it here.
        await this.saveOwner({ driverId: record.driverId, lapsed: null });
        await this.saveRecord(null);
        this.publish();
        return { status: "signed_out", everywhere: result.globalRevocationConfirmed };
      });
    });
  }

  // --- password ---------------------------------------------------------------------

  /** Change password. On success the server issues a new session, which replaces the old one. */
  async changePassword(input: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  }): Promise<ChangePasswordResult> {
    await this.restore();
    const parsed = changePasswordSchema.safeParse(input);
    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors;
      return {
        status: "invalid",
        fieldErrors: {
          currentPassword: fields.currentPassword?.[0],
          newPassword: fields.newPassword?.[0],
          confirmPassword: fields.confirmPassword?.[0],
        },
      };
    }
    return this.locked(async () => {
      const record = this.record;
      if (!record) return { status: "failed", error: SESSION_COPY.signedOut };
      let issued: IssuedSession | undefined;
      try {
        ({ data: issued } = await this.api.POST("/api/v1/auth/change-password", {
          body: {
            current_password: parsed.data.currentPassword,
            new_password: parsed.data.newPassword,
          },
        }));
      } catch (error) {
        if (!(error instanceof ApiError)) return { status: "failed", error: SESSION_COPY.changeUnconfirmed };
        if (error.status === 429)
          return { status: "failed", error: SESSION_COPY.changeTooManyAttempts };
        if (error.code === "CURRENT_PASSWORD_INCORRECT")
          return {
            status: "invalid",
            fieldErrors: { currentPassword: SESSION_COPY.currentPasswordWrong },
          };
        return { status: "failed", error: publicErrorMessage(error) };
      }
      if (!issued) return { status: "failed", error: SESSION_COPY.changeUnconfirmed };
      if (issued.user.role !== "driver" || issued.user.id !== record.driverId)
        return { status: "failed", error: SESSION_COPY.signInUnavailable };
      // The old token died with the password; only the new one is kept.
      await this.storeIssued(issued, this.now());
      return { status: "changed" };
    });
  }
}
