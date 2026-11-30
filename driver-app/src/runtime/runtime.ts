/**
 * One object for the whole app process: the session, the trip engine and the queue
 * they share. The screens, the background location task and the headless simulation
 * all use this same instance, which is what makes the queue single-writer on the
 * phone. Nothing native is imported here; `app-runtime.ts` binds the Expo modules.
 */

import { deleteQueueKey, type RandomSource, type SecretStore } from "../engine/crypto";
import type { LocationFix } from "../engine/fix-mapping";
import { UNREADABLE_EVIDENCE_CODE, errorCode, openPingQueue } from "../engine/ping-queue";
import { serialRecorder } from "../engine/recorder";
import type { QueueStore } from "../engine/store";
import {
  TripEngine,
  type CaptureControl,
  type EngineAlert,
  type EngineState,
  type SignOutBlock,
} from "../engine/sync-engine";
import { createTripApi } from "../engine/trip-api";
import { log } from "../log/logger";
import { takePastedLink, type ClipboardAccess, type EmailLinkKind, type EmailLinkResult } from "../session/link-parser";
import { PasswordResetFlow } from "../session/password-reset";
import {
  SessionManager,
  type ChangePasswordResult,
  type LoginResult,
  type LogoutResult,
  type SessionState,
} from "../session/session";

export type RuntimeAlert = "lapse" | EngineAlert["kind"];

export interface RuntimeDeps {
  apiBaseUrl: string;
  websiteBaseUrl: string;
  secrets: SecretStore;
  openStore(): Promise<QueueStore>;
  random: RandomSource;
  capture: CaptureControl;
  alerts?: { show(kind: RuntimeAlert): void; clear(kind: RuntimeAlert): void };
  clipboard?: ClipboardAccess;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
}

export interface RuntimeSnapshot {
  session: SessionState;
  /** null while signed out with no trip data on the phone. */
  engine: EngineState | null;
}

export const TICK_INTERVAL_MS = 5_000;

export class DriverRuntime {
  readonly session: SessionManager;
  private engine: TripEngine | null = null;
  private engineDriverId: string | null = null;
  private unsubscribeEngine: (() => void) | null = null;
  private store: Promise<QueueStore> | null = null;
  /** The recorder, for every caller in the process: one call at a time, each wait bounded. */
  private readonly capture: CaptureControl;
  /** The half of `start` that needs only the phone (`restoreLocal`). */
  private local: Promise<void> | null = null;
  private started: Promise<void> | null = null;
  /** Opening the right driver's queue for each session change, one at a time. */
  private opening: Promise<void> = Promise.resolve();
  private syncing: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private snapshot: RuntimeSnapshot;
  private readonly listeners = new Set<() => void>();
  private lastStatus: SessionState["status"] = "loading";

  constructor(private readonly deps: RuntimeDeps) {
    this.capture = serialRecorder(deps.capture);
    this.session = new SessionManager({
      baseUrl: deps.apiBaseUrl,
      secrets: deps.secrets,
      fetch: deps.fetch,
      now: deps.now,
      hooks: {
        hasTripData: (driverId) => this.hasTripData(driverId),
        removeDriverData: (driverId) => this.removeDriverData(driverId),
        guardSignOut: (attempt) => this.guardSignOut(attempt),
      },
    });
    this.snapshot = { session: this.session.getState(), engine: null };
    this.session.subscribe(() => {
      this.publish();
      void this.sessionChanged();
    });
  }

  // --- state for the screens --------------------------------------------------------

  getSnapshot = (): RuntimeSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(): void {
    this.snapshot = {
      session: this.session.getState(),
      engine: this.engine?.getState() ?? null,
    };
    for (const listener of this.listeners) listener();
  }

  /** The engine of the driver whose data is on this phone, if any. */
  getEngine(): TripEngine | null {
    return this.engine;
  }

  /** A fresh reset-password flow for the reset screen; it owns no stored state. */
  createPasswordResetFlow(): PasswordResetFlow {
    return new PasswordResetFlow(this.session.publicApi, this.deps.websiteBaseUrl, this.deps.clipboard);
  }

  /**
   * Reads the token from a link pasted from a Cardvert email (the application and
   * account-setup screens), through the one shared parser, and clears the clipboard if
   * it still holds that link. Nothing is kept here.
   */
  readEmailLink(text: string, kind: EmailLinkKind): Promise<EmailLinkResult> {
    return takePastedLink(text, this.deps.websiteBaseUrl, kind, this.deps.clipboard);
  }

  // --- lifecycle --------------------------------------------------------------------

  /**
   * Restores the session, opens the owner's queue, and then lines the trip up with
   * the server when the driver is signed in. Idempotent.
   */
  async start(): Promise<void> {
    await this.restoreLocal();
    await this.started;
  }

  /**
   * The half of `start` that needs only the phone: the saved session is read and its
   * owner's queue is open, with the trip and whether it is this phone's as the saved
   * records have them. The server is asked afterwards, as a step in the engine's lane
   * (`start` waits for that; a location update does not).
   */
  private restoreLocal(): Promise<void> {
    if (!this.local) {
      let synced: Promise<void> = Promise.resolve();
      this.local = this.session.restore().then(() => {
        synced = this.sessionChanged();
        return this.opening;
      });
      this.started = this.local.then(() => synced);
      // A caller that waits only for the local half must not leave this unhandled.
      this.started.catch(() => undefined);
    }
    return this.local;
  }

  /** Starts the few-second clock that keeps uploads and recovery moving. */
  startTicking(): void {
    this.timer ??= setInterval(() => void this.tick().catch(() => undefined), TICK_INTERVAL_MS);
  }

  stopTicking(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private getStore(): Promise<QueueStore> {
    this.store ??= this.deps.openStore().catch((error: unknown) => {
      this.store = null;
      throw error;
    });
    return this.store;
  }

  /**
   * Keeps the engine in step with the session; changes are applied one at a time, each
   * in two halves. The first needs only the phone: the right driver's queue is open
   * (`opening`). The second asks the server, and waits its turn behind the one before
   * it (`syncing`). The first never waits for a second, so a location update is
   * recorded as soon as the queue is open.
   */
  private sessionChanged(): Promise<void> {
    const opened = this.opening.then(() => this.openForSession());
    this.opening = opened.then(
      () => undefined,
      () => undefined,
    );
    const run = this.syncing.then(() => opened).then((follow) => follow?.());
    this.syncing = run.catch(() => undefined);
    return run;
  }

  /** The local half. Returns what is left to do with the server, if the session is known. */
  private async openForSession(): Promise<(() => Promise<void>) | null> {
    const state = this.session.getState();
    if (state.status === "loading") return null;
    if (state.driverId !== this.engineDriverId) {
      await this.disposeEngine();
      if (state.driverId) await this.createEngine(state.driverId);
    }
    const engine = this.engine;
    engine?.sessionChanged();
    const previous = this.lastStatus;
    this.lastStatus = state.status;
    let signedIn = false;
    if (state.status === "lapsed" && previous !== "lapsed") {
      // Mid-trip: recording carries on, and the driver is told to sign in again.
      if (engine?.getState().trip) this.deps.alerts?.show("lapse");
    } else if (state.status === "active" && previous !== "active") {
      this.deps.alerts?.clear("lapse");
      signedIn = true;
    }
    return async () => {
      // Signed in (again): send what was saved while away.
      if (signedIn) await engine?.refresh({ visible: false });
      this.publish();
    };
  }

  private async createEngine(driverId: string): Promise<void> {
    const { deps } = this;
    const engine = new TripEngine({
      openQueue: async () =>
        openPingQueue({
          driverId,
          store: await this.getStore(),
          secrets: deps.secrets,
          random: deps.random,
          now: deps.now,
        }),
      api: createTripApi(this.session.api),
      capture: this.capture,
      canUpload: () => this.session.canUpload() && this.session.getState().driverId === driverId,
      random: deps.random,
      now: deps.now,
      alert: (alert) => deps.alerts?.show(alert.kind),
    });
    this.engine = engine;
    this.engineDriverId = driverId;
    this.unsubscribeEngine = engine.subscribe(() => this.publish());
    await engine.open();
  }

  private async disposeEngine(): Promise<void> {
    const engine = this.engine;
    this.unsubscribeEngine?.();
    this.unsubscribeEngine = null;
    this.engine = null;
    this.engineDriverId = null;
    await engine?.close();
  }

  // --- what the session asks of the trip data ---------------------------------------

  private async hasTripData(driverId: string): Promise<boolean> {
    try {
      const queue = await openPingQueue({
        driverId,
        store: await this.getStore(),
        secrets: this.deps.secrets,
        random: this.deps.random,
        now: this.deps.now,
      });
      return await queue.hasTripData();
    } catch (error) {
      // Data that can't be read is still data: removing it needs the same yes.
      if (errorCode(error) === UNREADABLE_EVIDENCE_CODE) return true;
      log.warn("trip_data_check_failed");
      return true;
    }
  }

  /** Confirmed account switch: recording stops and the other driver's data is removed. */
  private async removeDriverData(driverId: string): Promise<void> {
    if (this.engineDriverId === driverId) {
      await this.capture.stop().catch(() => undefined);
      await this.disposeEngine();
    }
    await (await this.getStore()).deleteOwner(driverId);
    await deleteQueueKey(this.deps.secrets, driverId);
    for (const kind of ["lapse", "location_permission", "location_off", "another_device", "storage"] as const)
      this.deps.alerts?.clear(kind);
  }

  /** Sign-out waits its turn behind a Start, and holds a later one back. */
  private async guardSignOut(
    attempt: (block: SignOutBlock | null) => Promise<LogoutResult>,
  ): Promise<LogoutResult> {
    const engine = this.engine;
    return engine ? engine.duringSignOut(attempt) : attempt(null);
  }

  // --- session actions for the screens ----------------------------------------------
  // Each waits until the engine has caught up with the new session, so the screen
  // that follows already sees the right trip state.

  /** Resolves once the engine reflects the current session. */
  async settled(): Promise<void> {
    await this.start();
    await this.syncing;
  }

  async login(email: string, password: string): Promise<LoginResult> {
    await this.start();
    const result = await this.session.login(email, password);
    await this.syncing;
    if (result.status === "signed_in") await this.engine?.refresh({ visible: true });
    return result;
  }

  async confirmAccountSwitch(): Promise<LoginResult> {
    const result = await this.session.confirmAccountSwitch();
    await this.syncing;
    if (result.status === "signed_in") await this.engine?.refresh({ visible: true });
    return result;
  }

  /**
   * Called when the driver confirms Sign out. The engine is told in that same step,
   * before anything is waited for, so an upload that start-up is still preparing does
   * not leave the phone behind the driver's yes. That holds until the sign-out has had
   * its turn in the engine, or is over without one, whichever way it ends.
   */
  async logout(): Promise<LogoutResult> {
    const over = this.engine?.signOutAsked();
    try {
      await this.start();
      const result = await this.session.logout();
      await this.syncing;
      return result;
    } finally {
      over?.();
    }
  }

  async changePassword(input: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  }): Promise<ChangePasswordResult> {
    await this.start();
    const result = await this.session.changePassword(input);
    await this.syncing;
    return result;
  }

  // --- entry points -----------------------------------------------------------------

  /**
   * The background location task: record first, then keep the session alive. It waits
   * only for what is on the phone (`restoreLocal`), never for the server: after a
   * restart the first fixes are saved while the trip is still being lined up with it.
   */
  async onLocations(fixes: LocationFix[]): Promise<void> {
    await this.restoreLocal();
    const engine = this.engine;
    if (!engine) {
      // No driver owns trip data on this phone: nothing may be recorded.
      await this.capture.stop().catch(() => undefined);
      return;
    }
    // Recording never waits for the network; the refresh runs alongside it.
    const refresh = this.session.refreshIfNeeded().catch(() => undefined);
    await engine.handleFixes(fixes);
    await refresh;
  }

  async onLocationError(): Promise<void> {
    await this.restoreLocal();
    await this.engine?.handleLocationError();
  }

  async tick(): Promise<void> {
    // Before anything is waited for (start-up, the session, the engine's lane): what
    // the screen says of the recorder keeps to the clock, whatever the network does.
    this.engine?.showRecording();
    await this.start();
    await this.session.refreshIfNeeded().catch(() => undefined);
    await this.engine?.tick();
  }

  /** The app came on screen: confirm the session, then line the trip up with the server. */
  async foreground(): Promise<void> {
    // At once, as on every tick: what the screen says of the recorder waits for nothing.
    this.engine?.showRecording();
    await this.start();
    await this.session.check().catch(() => undefined);
    await this.syncing;
    await this.engine?.refresh({ visible: true });
  }
}
