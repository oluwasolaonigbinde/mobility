/**
 * The trip engine: everything the website's tracker (trip-tracker.tsx) does that is
 * not drawing. Start, the upload loop, End, reconcile and recovery follow that file
 * step for step, with the same error sorting and wording. It has no React and no
 * native imports, so the screens, the background location task, Jest and the
 * headless simulation all drive this one object.
 *
 * What the app adds, by contract (REQ-343 §11 items 8, 9 and 11):
 *   - recording continues with the screen off, through sign-in lapses and offline;
 *   - one phone per trip (owner, 29 Nov 2026): a trip belongs to the phone that
 *     started it. On any other phone it only shows as running elsewhere: nothing is
 *     recorded or sent for it there, and it can't be ended there. There is no way to
 *     take a trip over. A recurring batch-number conflict still stops recording on
 *     the phone that started the trip: from that stop on it sends nothing for the
 *     trip (no update, End or reconcile) and the points it still held are deleted;
 *   - a frozen End is retried without the driver tapping again;
 *   - a trip's data leaves the phone once its outcome is final.
 *
 * One lane (`step`): everything that decides which trip the phone is on, whether it
 * owns it, or what is sent for it runs one step at a time, each to its end. Saving a
 * fix is the one thing that never waits for it (`recordFixes`). An upload sends one
 * batch in its turn and leaves the rest for later turns (`upload`), so what the driver
 * taps never waits behind a backlog.
 */

import {
  FLUSH_AT_COUNT,
  FLUSH_INTERVAL_MS,
  MAX_BATCH_PINGS,
  RECOVERY_INTERVAL_MS,
} from "@web/lib/trips/tracking-presentation";
import type { EvidenceManifest } from "@web/lib/trips/trip-evidence";
import { log } from "../log/logger";
import * as copy from "./copy";
import type { RandomSource } from "./crypto";
import {
  isStaleFix,
  mapFixToPoint,
  milesBetween,
  type LocationFix,
} from "./fix-mapping";
import {
  CAPTURE_CLOSED_CODE,
  QUEUE_CLOSED_CODE,
  UNREADABLE_EVIDENCE_CODE,
  errorCode,
  type CaptureFault,
  type CaptureStop,
  type PingQueue,
  type RenumberCheck,
  type StoredNotice,
} from "./ping-queue";
import type {
  EndTripResult,
  PingBatchResult,
  StartTripResult,
  TripApi,
  TripAuthority,
  TripRef,
} from "./trip-api";

export { FLUSH_AT_COUNT, FLUSH_INTERVAL_MS, MAX_BATCH_PINGS, RECOVERY_INTERVAL_MS };
/**
 * How long the app goes on saying it is recording without a new fix to show for it: from
 * the newest fix that proves it, and from a start that was made (time for a first fix).
 */
const LIVE_FIX_WINDOW_MS = 15_000;
/**
 * How long after an unanswered Start was sent the server's "no open trip" is not yet
 * believed. The phone stops waiting after 30 seconds (`REQUEST_TIMEOUT_MS`), but the
 * server may still be working on that Start: it is one short transaction
 * (`driver_start_trip`, app/api/v1/trips.py) that can wait up to 10 seconds for a
 * database connection and up to 10 seconds at a lock (app/db/session.py) before it
 * commits the trip, and each statement may run for up to 120 seconds. Three minutes
 * covers those waits; a longer hold only delays sign-out after a lost Start.
 */
export const START_SETTLE_MS = 3 * 60_000;

export interface CaptureReadiness {
  /** "Precise" location is allowed while the app is in use. */
  preciseLocation: boolean;
  /** Only approximate location is allowed; that is refused. */
  approximateOnly: boolean;
  /**
   * Notifications are allowed, and neither the tracking notice's category nor the
   * trip alerts' category is known to be switched off in the phone's settings.
   */
  notifications: boolean;
  /** True when the phone would not list those categories, so one may be switched off. */
  notificationsUnchecked?: boolean;
  /** The phone's location switch is on. */
  locationServices: boolean;
}

/** The native recorder: the foreground service and its location updates. */
export interface CaptureControl {
  readiness(): Promise<CaptureReadiness>;
  /**
   * Only ever called from the visible Start or Resume flow (`beginCapture`).
   * Called whether or not the phone already has the recorder registered. It can have,
   * with no start from this run of the app: Android keeps the registration an earlier
   * run made, and restores it into a new run without asking for fixes again when the
   * phone's Location was off at that moment. On a registered recorder a start asks the
   * phone for fixes again, on the same registration.
   */
  start(): Promise<void>;
  /** Asked for only when recording stops being wanted (`TripEngine.wanted`). */
  stop(): Promise<void>;
}

export interface EngineAlert {
  kind: "location_permission" | "location_off" | "another_device" | "storage";
}

export interface EngineDeps {
  openQueue(): Promise<PingQueue>;
  api: TripApi;
  /**
   * The process's one recorder (`serialRecorder`): its calls reach the phone one at a
   * time, in order, and each wait on it ends.
   */
  capture: CaptureControl;
  /** True when this driver is signed in and uploads may be tried. */
  canUpload(): boolean;
  random: RandomSource;
  now?: () => number;
  /** Raises an alerting notification; never carries trip data. */
  alert?(alert: EngineAlert): void;
}

export interface ReadinessRow {
  label: string;
  ok: boolean;
  fix: string;
}

export type CaptureState = "off" | "running" | "needs_resume" | "stopped";

export interface EngineState {
  /** null while the queue is opening, false when the phone can't store trips. */
  storageReady: boolean | null;
  trip: { id: string; startedAt?: string } | null;
  serverTripVerified: boolean;
  startUncertain: boolean;
  /** An End was sent or frozen and the server's answer is not known yet. */
  authorityUncertain: boolean;
  /**
   * The open trip was not started on this phone: it shows as running elsewhere, and
   * nothing is recorded, sent or ended for it here.
   */
  startedElsewhere: boolean;
  capture: CaptureState;
  captureStop: CaptureStop | null;
  faults: CaptureFault[];
  busy: boolean;
  isSending: boolean;
  /** False after a call could not reach the server at all. */
  online: boolean;
  sessionUsable: boolean;
  error?: string;
  blockers: ReadinessRow[];
  /** Set when End is waiting for the driver's yes or no. */
  endConfirmation: { complete: boolean; message: string } | null;
  syncedCount: number;
  bufferedCount: number;
  deadLetterCount: number;
  rejectedSampleCount: number;
  quarantinedSampleCount: number;
  rejectionCodes: string[];
  recordedMiles: number | null;
  gps: "idle" | "granted" | "denied" | "unavailable";
  /** Accuracy of the latest recorded fix, for "Accurate to about N m". */
  lastFixAccuracyM: number | null;
  notices: StoredNotice[];
}

const INITIAL_STATE: EngineState = {
  storageReady: null,
  trip: null,
  serverTripVerified: false,
  startUncertain: false,
  authorityUncertain: false,
  startedElsewhere: false,
  capture: "off",
  captureStop: null,
  faults: [],
  busy: false,
  isSending: false,
  online: true,
  sessionUsable: false,
  blockers: [],
  endConfirmation: null,
  syncedCount: 0,
  bufferedCount: 0,
  deadLetterCount: 0,
  rejectedSampleCount: 0,
  quarantinedSampleCount: 0,
  rejectionCodes: [],
  recordedMiles: null,
  gps: "idle",
  lastFixAccuracyM: null,
  notices: [],
};

type FinalOutcome = "sealed" | "adjudicated" | "server_ended";

/** The requests that add to a trip, end it or settle it. Only `send` can make them. */
type GatedCalls = Pick<TripApi, "sendPingBatch" | "endTrip" | "reconcileTripEvidence">;

/**
 * Why sign-out is not allowed right now: a trip is open, a Start has no answer yet, or
 * points are still waiting to be sent.
 */
export type SignOutBlock = "trip" | "starting" | "unsent";

/**
 * Whether this phone may still send what it holds for a trip:
 *   - "open": the trip is still running, or the server closed it with the very
 *     manifest this phone froze, so every batch it holds is one the server expects;
 *   - "closed": the trip was closed some other way (another device, the server, or
 *     it no longer exists), so nothing held here was declared and nothing is sent;
 *   - "unknown": the server could not be asked; nothing is sent until it can.
 */
interface SendStanding {
  standing: "open" | "closed" | "unknown";
  /** The server's answer, when the trip still exists. */
  authority?: TripAuthority;
}

/**
 * The notifications row. A new trip is never started on a guess: when the phone would
 * not say whether a notice is switched off, Start waits (`starting`). A trip that is
 * already open keeps recording; only a notice known to be off counts against it.
 */
export function notificationsRow(readiness: CaptureReadiness, starting: boolean): ReadinessRow {
  return starting && readiness.notificationsUnchecked
    ? { label: copy.READINESS.notifications.label, fix: copy.NOTIFICATIONS_UNCHECKED, ok: false }
    : { ...copy.READINESS.notifications, ok: readiness.notifications };
}

export function readinessRows(
  readiness: CaptureReadiness,
  signedIn: boolean,
  starting = false,
): ReadinessRow[] {
  return [
    { ...copy.READINESS.preciseLocation, ok: readiness.preciseLocation },
    notificationsRow(readiness, starting),
    { ...copy.READINESS.locationServices, ok: readiness.locationServices },
    { ...copy.READINESS.session, ok: signedIn },
  ];
}

export class TripEngine {
  private state: EngineState = INITIAL_STATE;
  private readonly listeners = new Set<(state: EngineState) => void>();
  private readonly now: () => number;

  private queue: PingQueue | null = null;
  private trip: { id: string; startedAt?: string } | null = null;
  private endPhase: "capturing" | "preparing" | "submitted" = "capturing";
  /** The end of the lane: the step every new one waits behind (`step`). */
  private lane: Promise<void> = Promise.resolve();
  /** Steps that have been asked for and have not begun yet (`once`). */
  private readonly waiting = new Map<"tick" | "upload" | "more", Promise<void>>();
  /** Steps the driver tapped for that have not begun yet (`action`). */
  private actionsWaiting = 0;
  /** Sign-outs the driver has confirmed that have not reached the lane yet, oldest first (`signOutAsked`). */
  private readonly signOutsAsked = new Set<object>();
  /** True while a sign-out has its step in the lane (`duringSignOut`). */
  private signingOut = false;
  /** Batches sent by the step now running, End's own aside (`upload`). */
  private turnSends = 0;
  /** Trips with more to upload than their turn allowed (`finishUploads`). */
  private readonly unfinished = new Set<string>();
  /** The capture writer: fixes are recorded one delivery at a time, in order. */
  private captureTail: Promise<void> = Promise.resolve();
  /**
   * True from a failed write (or a failed read of what is about to be sent) until the
   * phone is seen to save again. The queue reports every failed write itself (`open`),
   * so none is passed over, whoever catches the error.
   */
  private storageBroken = false;
  /** True once this process has made a write that succeeded (see `clearToSend`). */
  private canSave = false;
  private pendingEndComplete: boolean | null = null;
  private readonly protocolByTrip = new Map<string, 2>();
  private reconciledTrip: string | null = null;
  private readonly terminalLeftovers = new Set<string>();
  /** Trips whose uploads the server refused because it already ended them. */
  private readonly serverEndedTrips = new Set<string>();
  /**
   * Trips this phone owns, as far as this process has established: the trip's saved
   * record says so (`ownedHere`), which is written when the trip is started here. A
   * trip that is not in here is not recorded to, cleared for sending, renumbered or
   * sent for. It leaves when its record leaves the phone.
   */
  private readonly ownedTrips = new Set<string>();
  /**
   * Trips another device is writing, as far as this process knows: found now, or read
   * from the trip's saved record. Nothing is sent for them (`send`). A trip leaves
   * only when its record leaves the phone; saving the stop does not take it out.
   */
  private readonly stoppedTrips = new Set<string>();
  /**
   * Those whose stop is not saved yet. Saving the stop and deleting the points still
   * held is one commit, tried again by `saveStops`.
   */
  private readonly unsavedStops = new Set<string>();
  /**
   * Trips this process has cleared for sending (see `clearToSend`). A trip leaves when
   * the phone moves off it (`setTrip`): as an earlier trip it is cleared again, on its
   * own state, before anything more is sent for it.
   */
  private readonly sendCleared = new Set<string>();
  private readonly alerted = new Set<string>();
  private readonly unsavedFaults = new Set<CaptureFault>();
  /**
   * The last thing this run of the app asked the phone to do with the recorder, and
   * when: a start the phone made ("started"), a start it refused, did not answer in
   * time or could not be asked for ("failed"), both from when that was known, or a
   * switch-off ("stopped", from when it was asked for). Null until this run asks.
   *
   * With `proofAtMs` this is all the engine keeps about the recorder. Whether it should
   * be on is not kept at all: it is read from the trip (`wanted`). Whether it is on is
   * never assumed: only a fix shows that (`live`).
   */
  private asked: { atMs: number; outcome: "started" | "failed" | "stopped" } | null = null;
  /**
   * The newest fix that proves the recorder is recording, by the fix's own time: one
   * saved for the open trip whose own time is later than `asked`. A fix the phone took
   * before a start was refused, or before a switch-off, proves nothing about the
   * recorder after it, however late it is saved. Null when none has proved it since.
   */
  private proofAtMs: number | null = null;
  /** The "Resume trip" that is waiting for the lane or having its step there (`resume`). */
  private resuming: Promise<void> | null = null;
  private captureSinceMs: number | null = null;
  private previousPoint: { lat: number; lon: number } | null = null;
  private lastFlushAt = 0;
  private lastRecoveryAt = 0;
  private closed = false;

  /** The engine reaches the gated calls only through `send`. */
  private readonly deps: Omit<EngineDeps, "api"> & { api: Omit<TripApi, keyof GatedCalls> };
  /**
   * The one gate: every request that adds to a trip, ends it or settles it (/pings,
   * /end, /reconcile) is made here. It is closed when the phone can't save, when
   * another device owns the trip (saved or not), when this phone has not established
   * that the trip is its own, and when this process has not cleared the trip
   * (`clearToSend`). It is asked twice: before the request is built, and again by the
   * API client in the same step as the request leaves the phone, after the sign-in
   * token and everything else the client waits for. A write can fail outside the lane
   * while a request is being prepared (a fix, a notice), so whatever was found at any
   * point before the request left counts. Null when it was closed either time: nothing
   * was sent.
   *
   * `giveWay` closes it as well, for an upload's batch only: true while something the
   * driver tapped is waiting for the lane, or a sign-out the driver has confirmed has
   * not reached it yet or is having its step (`upload`, `uploadsGiveWay`).
   */
  private readonly send: <T>(
    tripId: string,
    request: (api: GatedCalls) => Promise<T>,
    giveWay?: () => boolean,
  ) => Promise<T | null>;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.send = async (tripId, request, giveWay) => {
      let held = false;
      const open = () =>
        !(held =
          this.storageBroken ||
          this.stoppedTrips.has(tripId) ||
          !this.ownedTrips.has(tripId) ||
          !this.sendCleared.has(tripId) ||
          giveWay?.() === true);
      if (!open()) return null;
      const result = await request({
        sendPingBatch: (input) => deps.api.sendPingBatch(input, open),
        endTrip: (id, manifest) => deps.api.endTrip(id, manifest, open),
        reconcileTripEvidence: (id) => deps.api.reconcileTripEvidence(id, open),
      });
      return held ? null : result;
    };
    this.now = deps.now ?? Date.now;
    // The 15-second upload rhythm starts when the process does, as the web's timer does.
    this.lastFlushAt = this.now();
  }

  // --- state ------------------------------------------------------------------------

  getState(): EngineState {
    return this.state;
  }

  subscribe(listener: (state: EngineState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Every change of state goes through here, and what the screen says of the recorder
   * is worked out here each time, from the model alone (`shownCapture`). No caller sets
   * it. So is "Cardvert couldn't start tracking on this phone" on a trip: it stands,
   * whenever nothing else is being said, exactly while the trip should be recorded,
   * the last start failed and no fix has proved the recorder since. It goes with that
   * fix, and with nothing else. (Start says the same line of its own accord before
   * there is a trip.)
   *
   * A "Resume trip" the phone was not ready for (`resumeCapture`) goes the same way:
   * its reasons stand until the trip shows as recording again. The recorder may never
   * have been switched off (the phone's Location was off, and is on again), so fixes
   * come back with no second tap, and then "Resume trip" is no longer there to clear it.
   */
  private patch(patch: Partial<EngineState>): void {
    if (this.closed) return;
    const next = { ...this.state, ...patch };
    this.state = next;
    next.capture = this.shownCapture();
    if (this.wanted() && this.asked?.outcome === "failed" && this.proofAtMs === null)
      next.error ??= copy.CAPTURE_START_FAILED;
    else if (this.trip && next.error === copy.CAPTURE_START_FAILED) next.error = undefined;
    if (this.trip && next.capture === "running" && next.error === copy.START_BLOCKED) {
      next.error = undefined;
      next.blockers = [];
    }
    for (const listener of this.listeners) listener(next);
  }

  /**
   * Whether the phone should be recording: it is on a trip that is its own, that is
   * open here (no End under way or frozen, not stopped for another device or a stopped
   * job), and it can save. The same question as whether a fix may be saved
   * (`recordable`).
   *
   * This alone decides when the recorder is switched off: when it stops being true
   * (`stopCapture`). A recorder is never switched off because a fix is late, because a
   * start failed, or because of what the screen says.
   */
  private wanted(): boolean {
    return this.trip !== null && this.recordable(this.trip.id);
  }

  /**
   * Whether the recorder is taken to be recording right now: a fix proved it within
   * the last `LIVE_FIX_WINDOW_MS` (`proofAtMs`), or the phone made a start within that
   * time, so a first fix is not due yet.
   */
  private live(): boolean {
    const now = this.now();
    const recent = (atMs: number | null) => atMs !== null && now - atMs < LIVE_FIX_WINDOW_MS;
    return recent(this.proofAtMs) || (this.asked?.outcome === "started" && recent(this.asked.atMs));
  }

  /**
   * What the screen says of the recorder. Off a trip, or on one that is not to be
   * recorded here now: "off", or "stopped" when this phone has stopped recording it or
   * can't save. On one that should be recorded: "running" while the recorder is taken
   * to be recording (`live`), otherwise "needs_resume", which offers "Resume trip".
   */
  private shownCapture(): CaptureState {
    if (!this.trip) return "off";
    if (this.state.captureStop || this.storageBroken) return "stopped";
    if (!this.wanted()) return "off";
    return this.live() ? "running" : "needs_resume";
  }

  /**
   * Brings what the screen says of the recorder up to date with the clock: "Tracking"
   * gives way to "Resume trip" once no fix has proved the recorder for
   * `LIVE_FIX_WINDOW_MS`. It reads only the clock and what the engine already holds, so
   * it is not a step, never waits, and switches nothing on or off. Called on every tick
   * (`tick`, and the runtime's own before it waits for anything) and on every recovery
   * pass; a saved fix and every other change of state do the same through `patch`.
   */
  showRecording(): void {
    if (this.shownCapture() !== this.state.capture) this.patch({});
  }

  private setError(error: string | undefined): void {
    this.patch({ error });
  }

  /**
   * The lane: one step at a time, in the order they were asked for, each run to its
   * end before the next begins. Everything that reads and then changes which trip the
   * phone is on, whether it owns it, or what is queued and sent for it is a step:
   * opening, the recovery pass, Start, Resume, End (with its repair and
   * reconcile), every upload (the clock's, a location callback's, a caller's) with the
   * conflict handling and clearing that go with it, moving to another trip or off one,
   * saving a stop, and sign-out. A step keeps its turn while it waits for the server.
   * So no step can find a trip half moved, half cleared or half renumbered by another:
   * there is no other.
   *
   * Three rules keep the lane from locking up, or from holding the driver up:
   *   - A step never waits for another step. Only the public entry points queue one;
   *     the private methods they run call each other directly.
   *   - Every wait on the server or on the recorder inside a step ends. Each API call
   *     is given a time limit where the client is built (`fetchWithTimeout`), and each
   *     recorder call where the recorder is (`serialRecorder`); one that runs out is
   *     handled as a call that failed. Storage has no limit: see the README.
   *   - No step's work grows with the backlog. An upload sends one batch in its turn
   *     and leaves the rest for later turns (`upload`, `finishUploads`). Only End
   *     sends everything in its own step, because it decides on the result.
   *
   * Three things stay outside the lane, because each is one queue write that cannot
   * change who owns a trip, a batch's number or what is sent: saving a fix
   * (`recordFixes`), noting a lost permission (`handleLocationError`) and clearing a
   * notice (`dismissNotice`). If such a write fails, the phone is marked as unable to
   * save in that same step (`storageFailed`), which `send` reads as the request leaves.
   */
  private inLane<T>(step: () => Promise<T>, tapped = false): Promise<T> {
    if (tapped) this.actionsWaiting += 1;
    const result = this.lane.then(() => {
      if (tapped) this.actionsWaiting -= 1;
      this.turnSends = 0;
      return step();
    });
    this.lane = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private step<T>(work: () => Promise<T>, tapped = false): Promise<T> {
    // Once closed (the driver's data is being removed) nothing new starts.
    return this.inLane(() => (this.closed ? Promise.resolve(undefined as T) : work()), tapped);
  }

  /**
   * A step the driver tapped for and is waiting on: Start, "Resume trip", End and
   * sign-out. While one waits, the uploads in the steps ahead of it send nothing more
   * (`upload`), so it waits for no more than the one batch that was already on its way.
   */
  private action<T>(work: () => Promise<T>): Promise<T> {
    return this.step(work, true);
  }

  /**
   * True while an upload gives way: something the driver tapped is waiting for the
   * lane, or a sign-out the driver has confirmed has not reached it yet (`signOutAsked`)
   * or is having its step there (`duringSignOut`).
   */
  private uploadsGiveWay(): boolean {
    return this.actionsWaiting > 0 || this.signOutsAsked.size > 0 || this.signingOut;
  }

  /**
   * A step that needs to run once however often it is asked for while it waits: the
   * clock's, and the upload after a location callback. A slow step in front then holds
   * back one of each, not one for every tick and fix that arrived meanwhile.
   */
  private once(kind: "tick" | "upload" | "more", work: () => Promise<void>): Promise<void> {
    let step = this.waiting.get(kind);
    if (!step) {
      step = this.step(() => {
        this.waiting.delete(kind);
        return work();
      });
      this.waiting.set(kind, step);
    }
    return step;
  }

  /**
   * Carries on the uploads that stopped at one batch for their turn. Each further
   * batch is a step of its own, queued when the one before it has ended: at the back
   * of the lane, behind whatever was asked for meanwhile. Resolves when none is left
   * over. Only for the public entry points, outside the lane: a step never waits for
   * another step.
   *
   * While a confirmed sign-out has not reached the lane it sends nothing, so it stops
   * and leaves the rest noted: that sign-out may be waiting for the very caller that is
   * waiting here (the app's start-up). The rest is carried on when the sign-out's
   * step has ended (`duringSignOut`), or it is given up (`signOutAsked`).
   */
  private async finishUploads(): Promise<void> {
    while (this.unfinished.size > 0 && !this.closed && this.signOutsAsked.size === 0)
      await this.once("more", async () => {
        const trips = [...this.unfinished];
        this.unfinished.clear();
        for (const tripId of trips)
          await this.uploadMore(tripId).catch(() => this.setError(copy.RECOVERY_FAULT));
      });
  }

  /** A step, then the uploads it left for later turns. */
  private async withUploads(step: Promise<void>): Promise<void> {
    await step;
    await this.finishUploads();
  }

  private noteReach(result: { unreachable?: boolean }): void {
    const online = !result.unreachable;
    if (online !== this.state.online) this.patch({ online });
  }

  /** Another device owns the open trip: this phone sends nothing for it. */
  private ownedElsewhere(): boolean {
    return this.state.captureStop === "another_device";
  }

  private usable(): boolean {
    const sessionUsable = this.deps.canUpload();
    if (sessionUsable !== this.state.sessionUsable) this.patch({ sessionUsable });
    return sessionUsable;
  }

  // --- opening ----------------------------------------------------------------------

  /** Opens the driver's queue and restores what the phone already knows. No network. */
  open(): Promise<void> {
    return this.step(async () => {
      if (this.queue) return;
      try {
        const queue = await this.deps.openQueue();
        queue.onWriteFailed = () => this.storageFailed();
        const saved = await queue.driverState();
        this.queue = queue;
        this.trip = saved.activeTrip;
        this.captureSinceMs = saved.captureSinceMs;
        this.patch({
          storageReady: true,
          trip: this.trip,
          notices: saved.notices,
          // A Start sent before the app was closed may still have opened a trip.
          startUncertain: saved.pendingStart !== null,
        });
        this.usable();
        if (this.trip) {
          await this.restoreTripFlags(this.trip.id);
          // The phone has no record of owning the trip it was on: it is taken to be
          // running elsewhere.
          if (!this.ownedTrips.has(this.trip.id)) this.patch({ startedElsewhere: true });
          await this.refreshCounts(this.trip.id);
        }
      } catch (error) {
        log.warn("queue_open_failed", { reason: errorCode(error) ?? "unavailable" });
        this.patch({
          storageReady: false,
          error:
            errorCode(error) === UNREADABLE_EVIDENCE_CODE
              ? copy.UNREADABLE_EVIDENCE
              : copy.STORAGE_UNAVAILABLE,
        });
      }
    });
  }

  private async restoreTripFlags(tripId: string): Promise<void> {
    const queue = this.queue;
    if (!queue) return;
    const meta = await queue.meta(tripId);
    if (meta.app?.ownedHere) this.ownedTrips.add(tripId);
    const stop = this.stoppedTrips.has(tripId) ? "another_device" : (meta.app?.stop ?? null);
    this.patch({ captureStop: stop, faults: meta.app?.faults ?? [] });
    if (meta.endManifest) this.markEndFrozen(meta.endManifest.complete);
  }

  private markEndFrozen(complete: boolean): void {
    this.endPhase = "submitted";
    this.pendingEndComplete = complete;
    this.patch({ authorityUncertain: true });
  }

  /**
   * Stops using the queue (account switch). No new work starts, and whatever is in
   * flight finishes first, so nothing is written after the driver's data is removed.
   */
  async close(): Promise<void> {
    this.closed = true;
    // The step in the lane finishes; the ones waiting behind it do nothing.
    await this.lane;
    // A delivery of fixes that was already being recorded finishes (or stops at its
    // next write) before the caller deletes anything.
    await this.captureTail;
    // From here the queue itself refuses writes, whoever still holds it.
    await this.queue?.close();
    this.listeners.clear();
  }

  // --- counts -----------------------------------------------------------------------

  private async refreshCounts(tripId: string): Promise<void> {
    const queue = this.queue;
    if (!queue) return;
    // Per fix and per upload: the totals come from memory, never from re-reading and
    // decrypting every receipt (a long trip holds thousands).
    const [meta, unsynced, totals] = await Promise.all([
      queue.meta(tripId),
      queue.unsyncedCount(tripId),
      queue.evidenceTotals(tripId),
    ]);
    this.patch({
      rejectedSampleCount: totals.rejected,
      quarantinedSampleCount: totals.quarantined,
      rejectionCodes: totals.rejectionCodes,
      syncedCount: Math.max(
        0,
        meta.pingsRecorded - unsynced - totals.deadLetterPings - totals.rejected - totals.quarantined,
      ),
      bufferedCount: unsynced,
      deadLetterCount: totals.deadLetters,
    });
  }

  // --- notices ----------------------------------------------------------------------

  private async pushNotice(notice: StoredNotice): Promise<void> {
    const queue = this.queue;
    if (this.state.notices.some((existing) => existing.id === notice.id)) return;
    this.patch({ notices: [...this.state.notices, notice] });
    await queue
      ?.updateDriverState((state) =>
        state.notices.some((existing) => existing.id === notice.id)
          ? state
          : { ...state, notices: [...state.notices, notice] },
      )
      .catch(() => undefined);
  }

  /** Called by the screen once the driver has seen a notice. */
  async dismissNotice(id: string): Promise<void> {
    this.patch({ notices: this.state.notices.filter((notice) => notice.id !== id) });
    await this.queue
      ?.updateDriverState((state) => ({
        ...state,
        notices: state.notices.filter((notice) => notice.id !== id),
      }))
      .catch(() => undefined);
  }

  private showAutoEndedNotice(tripId: string): Promise<void> {
    return this.pushNotice({
      id: `auto-ended:${tripId}`,
      kind: "auto_ended",
      text: copy.AUTO_ENDED_NOTICE,
    });
  }

  /** True when the server says it ended this trip on its own. */
  private async noticeIfAutoEnded(tripId: string): Promise<boolean> {
    const authority = await this.deps.api.getTripEvidenceAuthority(tripId).catch(() => undefined);
    if (authority?.sealReason !== "auto_ended") return false;
    await this.showAutoEndedNotice(tripId);
    return true;
  }

  // --- recorder ---------------------------------------------------------------------

  /**
   * Switches the recorder off. Called where recording stops being wanted (`wanted`):
   * the phone leaves the trip, the trip is not this phone's, End is asked for, the trip
   * is stopped here, or the phone can't save. And in one place where it is still
   * wanted: the phone itself says precise location is no longer allowed
   * (`checkCaptureHealth`). Never for a late fix or a failed start.
   *
   * The switch-off is asked for whatever the engine believes of the recorder, and
   * takes its turn behind any start still under way on the phone (`serialRecorder`).
   * So a start that ends late, after its caller was told it had failed, is undone when
   * recording is no longer wanted, and only then.
   */
  private async stopCapture(): Promise<void> {
    // A fix from before this no longer proves that the recorder is recording.
    this.asked = { atMs: this.now(), outcome: "stopped" };
    this.proofAtMs = null;
    this.patch({});
    await this.deps.capture.stop().catch(() => undefined);
  }

  private async persistActiveTrip(trip: { id: string; startedAt?: string } | null): Promise<void> {
    await this.queue?.updateDriverState((state) => ({
      ...state,
      activeTrip: trip,
      captureSinceMs: trip ? state.captureSinceMs : null,
    }));
  }

  /**
   * Takes a trip the phone is no longer on out of its saved record, so a new run of
   * the app does not come back on it. Throws when that can't be saved.
   */
  private async dropSavedTrip(): Promise<void> {
    await this.queue?.updateDriverState((state) =>
      state.activeTrip && state.activeTrip.id !== this.trip?.id
        ? { ...state, activeTrip: null, captureSinceMs: null }
        : state,
    );
  }

  private raise(kind: EngineAlert["kind"]): void {
    if (this.alerted.has(kind)) return;
    this.alerted.add(kind);
    this.deps.alert?.({ kind });
  }

  private async recordFault(tripId: string, fault: CaptureFault): Promise<void> {
    if (!this.state.faults.includes(fault)) this.patch({ faults: [...this.state.faults, fault] });
    if ((await this.queue?.meta(tripId).catch(() => undefined))?.app?.faults?.includes(fault)) return;
    await this.queue
      ?.updateTripFlags(tripId, (flags) => ({ ...flags, faults: [...(flags.faults ?? []), fault] }))
      .catch(() => {
        // The phone can't write right now; the fault is saved as soon as it can.
        this.unsavedFaults.add(fault);
      });
  }

  /**
   * After a failed write: once the phone can save again, storage is usable and the
   * loss is recorded on the trip, so it can no longer be declared complete.
   */
  private async retryStorage(): Promise<boolean> {
    const queue = this.queue;
    if (!queue) return false;
    try {
      // A trip left while the phone could not save (`releaseTrip`, `followOpenTrip`)
      // is left on disk now.
      await this.dropSavedTrip();
    } catch {
      return false;
    }
    this.storageBroken = false;
    this.canSave = true;
    this.patch({ storageReady: true, error: undefined });
    const trip = this.trip;
    if (trip) {
      for (const fault of [...this.unsavedFaults]) {
        this.unsavedFaults.delete(fault);
        await this.recordFault(trip.id, fault);
      }
      await this.restoreTripFlags(trip.id);
    }
    return true;
  }

  /**
   * Looks for a permission, GPS or notification loss during an open trip. A loss is
   * remembered on the trip (so it can no longer be declared complete), shown on
   * screen, and raised as an alert where one can still be shown.
   */
  private async checkCaptureHealth(): Promise<CaptureReadiness | null> {
    const trip = this.trip;
    if (
      !trip ||
      !this.ownedTrips.has(trip.id) ||
      this.endPhase !== "capturing" ||
      this.state.captureStop
    )
      return null;
    const readiness = await this.deps.capture.readiness().catch(() => null);
    if (!readiness || this.trip?.id !== trip.id) return null;
    if (!readiness.preciseLocation) {
      await this.recordFault(trip.id, "location_permission");
      this.patch({ gps: "denied" });
      this.raise("location_permission");
      // Only precise fixes are recorded, and the phone itself says they are no longer
      // allowed: the recorder goes off, and "Resume trip" says why until they are.
      await this.stopCapture();
    }
    if (!readiness.locationServices) {
      await this.recordFault(trip.id, "location_off");
      this.patch({ gps: "unavailable" });
      this.raise("location_off");
    }
    if (!readiness.notifications) await this.recordFault(trip.id, "notifications_off");
    return readiness;
  }

  /**
   * Switches the recorder on: one start, asked of the phone through the process's one
   * recorder (`serialRecorder`). Only reached from a visible Start or Resume.
   *
   * The start is made whether or not the phone already has the recorder registered,
   * and the phone is not asked which. It can have: an earlier run of the app registered
   * it, and Android kept the registration. That does not show it is recording (Android
   * restores a registration into a new run of the app without asking for fixes when
   * the phone's Location is off at that moment), and on a registered recorder a start
   * asks for fixes again and brings the tracking notice back, on the same registration
   * (expo-task-manager `registerTask`, expo-location `LocationTaskConsumer.setOptions`).
   *
   * Nothing is switched off when the start fails. Android refuses a start while the app
   * is off screen, before it touches the recorder, so a switch-off after a refusal
   * would end the recording of a trip that is under way. And a start that was not
   * answered in time may still end on the phone: for a trip that should be recorded,
   * that is what was asked for. Either way the app says it is recording only on a fix
   * the phone took after this moment (`proofAtMs`), and until then offers "Resume
   * trip" with the reason (`patch`). The recorder goes off when recording stops being
   * wanted (`stopCapture`), which is also asked here if that happened meanwhile.
   */
  private async beginCapture(tripId: string): Promise<boolean> {
    const queue = this.queue;
    if (!queue || !this.recordable(tripId)) return false;
    const started = await this.deps.capture.start().then(
      () => true,
      () => false,
    );
    // No longer wanted by the time the phone answered (a write failed meanwhile, so
    // nothing can be saved): whatever that start did, or still does, is switched off.
    if (!this.recordable(tripId)) {
      await this.stopCapture();
      return false;
    }
    this.asked = { atMs: this.now(), outcome: started ? "started" : "failed" };
    this.proofAtMs = null;
    if (!started) {
      log.warn("capture_start_failed");
      this.patch({});
      return false;
    }
    const since = this.asked.atMs;
    this.captureSinceMs = since;
    this.lastFlushAt = since;
    this.alerted.clear();
    this.patch({});
    await queue.updateDriverState((state) => ({ ...state, captureSinceMs: since }));
    return true;
  }

  /** Null when the phone would not say, or not in time: it is not taken to be ready. */
  private async blockersFor(): Promise<ReadinessRow[] | null> {
    const readiness = await this.deps.capture.readiness().catch(() => null);
    return readiness && readinessRows(readiness, this.usable(), true).filter((row) => !row.ok);
  }

  /**
   * The background task's entry: records fixes for the open trip. Works without a
   * session and without a connection; uploads are tried afterwards.
   *
   * Saving a fix does not take a turn in the lane. A step can hold the lane for as
   * long as the server takes to answer, several requests in a row, and a fix kept
   * only in memory for that long is lost if the phone closes the app. So each fix is
   * written to storage as it arrives, by its own writer (`captureTail`), in order.
   * That write cannot change who owns a trip or what is sent: it adds one point to
   * those waiting and moves the point counter, and touches no batch, batch number,
   * receipt, flag or End. A point becomes sendable only when an upload cuts it into a
   * batch, and that is a step in the lane.
   *
   * Whether a delivery may be saved is settled as it arrives, before it waits for its
   * turn to be written: it is for the trip the phone is on at that moment, and only if
   * that trip may be recorded here then (`recordable`). One that arrives for a trip
   * the phone does not own is dropped there. The same is asked again in the same step
   * as each write is handed to the queue, and the queue itself refuses a point behind
   * a frozen End or a stop.
   */
  async handleFixes(fixes: LocationFix[]): Promise<void> {
    const tripId = this.trip?.id;
    const admitted = tripId !== undefined && this.recordable(tripId) ? tripId : null;
    const recorded = this.captureTail.then(() => this.recordFixes(fixes, admitted));
    this.captureTail = recorded.then(
      () => undefined,
      () => undefined,
    );
    const saved = await recorded;
    if (saved) await this.afterRecording(saved);
  }

  /**
   * Whether a fix may be saved onto this trip right now: it is the trip the phone is
   * on, this phone owns it, and it is still being recorded here. A fix that arrives
   * for a trip the phone does not own (one started elsewhere, or one whose ownership
   * is still being read) is dropped, not held for later: the trip is not this phone's
   * to record, the recorder is off, and another device is taken to be recording those
   * same minutes.
   */
  private recordable(tripId: string): boolean {
    return (
      !this.closed &&
      this.trip?.id === tripId &&
      this.ownedTrips.has(tripId) &&
      this.endPhase === "capturing" &&
      !this.storageBroken &&
      !this.state.captureStop
    );
  }

  /**
   * Saves one delivery of fixes, for the trip it was admitted for (`handleFixes`).
   * Returns the trip when uploads and counts should follow.
   */
  private async recordFixes(fixes: LocationFix[], tripId: string | null): Promise<string | null> {
    if (this.closed) return null;
    const queue = this.queue;
    if (!queue || !this.trip) {
      // No open trip: nothing may be recorded, so the recorder is switched off. The
      // recorder takes its calls in order, and this one is not made if recording has
      // been asked for by the time its turn comes (`serialRecorder`).
      if (this.state.storageReady !== null) await this.deps.capture.stop().catch(() => undefined);
      return null;
    }
    if (tripId === null || !this.recordable(tripId)) return null;
    for (const fix of fixes) {
      if (isStaleFix(fix, this.captureSinceMs)) continue;
      const point = mapFixToPoint(fix);
      if (!point) continue;
      // Asked before every write, with nothing awaited between the answer and the
      // write being handed to the queue: the rest of a delivery is dropped once the
      // engine is closed, the phone has moved off the trip, or recording has stopped.
      if (!this.recordable(tripId)) return null;
      try {
        await queue.addPing(tripId, point);
      } catch (error) {
        const code = errorCode(error);
        if (code === CAPTURE_CLOSED_CODE || code === QUEUE_CLOSED_CODE) return null;
        await this.captureStorageFailed(tripId);
        return null;
      }
      // Acknowledge the capture only once the durable write has committed. The fix
      // proves the recorder is recording when the phone took it after the last thing
      // this run asked of the recorder: by the fix's own time, not the time it is saved.
      // A fix stamped ahead of the phone's clock counts as taken now, so it keeps the
      // trip showing as recording no longer than one taken now would.
      if (!this.asked || fix.timestamp > this.asked.atMs)
        this.proofAtMs = Math.max(this.proofAtMs ?? 0, Math.min(fix.timestamp, this.now()));
      const previous = this.previousPoint;
      this.previousPoint = { lat: point.lat, lon: point.lon };
      this.patch({
        gps: "granted",
        lastFixAccuracyM: point.accuracy_m,
        recordedMiles: previous
          ? (this.state.recordedMiles ?? 0) + milesBetween(previous, this.previousPoint)
          : (this.state.recordedMiles ?? 0),
      });
    }
    return tripId;
  }

  /**
   * After a delivery is saved: when it is time to upload, that upload takes its turn
   * in the lane; otherwise only the counts on screen are read again.
   */
  private async afterRecording(tripId: string): Promise<void> {
    const queue = this.queue;
    if (!queue || this.closed) return;
    try {
      const pending = await queue.pendingCount(tripId);
      if (pending >= FLUSH_AT_COUNT || this.now() - this.lastFlushAt >= FLUSH_INTERVAL_MS)
        await this.withUploads(
          this.once("upload", async () => {
            // For the trip the phone is on by the time the turn comes.
            const trip = this.trip;
            if (trip && this.endPhase === "capturing" && !this.state.startedElsewhere)
              await this.uploadAndSettle(trip.id);
          }),
        );
      else await this.refreshCounts(tripId);
    } catch (error) {
      if (this.closed || errorCode(error) === QUEUE_CLOSED_CODE) return;
      await this.captureStorageFailed(tripId);
    }
  }

  /**
   * A write failed: nothing is sent until the phone is seen to save again
   * (`retryStorage`). Called by the queue for every failed write, in the same step as
   * the failure. A caller that catches the error and carries on (a notice, a fault, a
   * stop, a trip that could not be deleted) therefore changes nothing about that; one
   * that knows more says so on screen afterwards.
   */
  private storageFailed(): void {
    this.storageBroken = true;
    if (this.state.storageReady === false) return;
    log.warn("storage_write_failed");
    this.patch({ storageReady: false, error: copy.STORAGE_UNAVAILABLE });
    // No fix can be saved either, so recording is no longer wanted.
    void this.stopCapture();
  }

  private async captureStorageFailed(tripId: string): Promise<void> {
    this.storageBroken = true;
    log.warn("capture_write_failed");
    await this.stopCapture();
    this.patch({ storageReady: false, error: copy.CAPTURE_STORAGE_FAILED });
    this.raise("storage");
    await this.recordFault(tripId, "storage");
  }

  /** The native side reported that location updates failed. Not a step: see `inLane`. */
  async handleLocationError(): Promise<void> {
    const trip = this.trip;
    if (!trip || this.endPhase !== "capturing") return;
    this.patch({ gps: "unavailable" });
    await this.checkCaptureHealth();
  }

  // --- uploads ----------------------------------------------------------------------

  /**
   * The rule for giving a batch a new number because of a conflict (an upload's or an
   * End repair's). The queue asks in the same step as it starts the write that moves
   * the batch, where it reads how often the trip has renumbered before: not before (a
   * second conflict means another device), and only on the trip the phone is on, owns
   * and has not stopped. Otherwise nothing is moved, and the caller stops the trip.
   */
  private renumberCheck(tripId: string): RenumberCheck {
    return (resyncs) =>
      resyncs === 0 &&
      this.trip?.id === tripId &&
      this.ownedTrips.has(tripId) &&
      !this.stoppedTrips.has(tripId);
  }

  /** An upload for one trip: a step for its first batch, then one for each batch after it. */
  flush(tripId: string): Promise<void> {
    return this.withUploads(this.step(() => this.uploadAndSettle(tripId)));
  }

  /**
   * Carries on an upload that stopped at one batch for its turn (`finishUploads`), on
   * the trip as it stands by the time this turn comes: the open trip as a location
   * update's upload would, an earlier trip as the recovery pass would.
   */
  private async uploadMore(tripId: string): Promise<void> {
    const queue = this.queue;
    if (!queue || this.storageBroken) return;
    if (this.trip?.id === tripId) {
      if (this.endPhase === "capturing" && !this.state.startedElsewhere)
        await this.uploadAndSettle(tripId);
    } else if (this.usable() && (await queue.tripsWithLeftovers()).includes(tripId))
      await this.drainLeftover(queue, tripId);
  }

  /** An upload for the trip being recorded, then the notice if the server had ended it. */
  private async uploadAndSettle(tripId: string): Promise<void> {
    if (await this.upload(tripId)) await this.settleServerEnded(tripId).catch(() => undefined);
  }

  /**
   * Sends what is queued for a trip, oldest first, exactly as the web does. Runs
   * inside a step. True when the server refused an update because it has already ended
   * the trip being recorded: the caller settles that once the upload is over.
   *
   * A step sends one batch, and none while something the driver tapped is waiting for
   * the lane (`uploadsGiveWay`). That is asked before a batch is prepared and again as its
   * request leaves the phone (`send`), so a tap made while the batch was being prepared
   * holds it back too. What is left is noted (`unfinished`) and sent in later turns
   * (`finishUploads`), so a long backlog never holds the lane for longer than one
   * request. `whole` is for End alone: it sends everything in its own step, because it
   * decides on what was delivered.
   */
  private async upload(tripId: string, whole = false): Promise<boolean> {
    const queue = this.queue;
    if (!queue || this.closed) return false;
    this.lastFlushAt = this.now();
    if (!this.usable()) {
      // Signed out mid-trip: points stay safe on the phone until the driver is back.
      await this.refreshCounts(tripId).catch(() => undefined);
      return false;
    }
    this.patch({ isSending: true });
    let endedByServer = false;
    try {
      if (!(await this.clearToSend(queue, tripId))) return false;
      let protocolVersion = this.protocolByTrip.get(tripId);
      // A trip this phone started is always a v2 trip: the app records nothing else.
      if (!protocolVersion) {
        protocolVersion = 2;
        this.protocolByTrip.set(tripId, protocolVersion);
      }
      let backlog = await queue.listBatches(tripId);
      for (;;) {
        const batch = backlog.shift() ?? (await queue.cutBatch(tripId, MAX_BATCH_PINGS));
        if (!batch) break;
        if (!whole && (this.turnSends >= 1 || this.uploadsGiveWay())) {
          this.unfinished.add(tripId);
          break;
        }
        this.turnSends += 1;
        await queue.recordAttempt(batch.key);
        const version = protocolVersion;
        const tapWaiting = () => !whole && this.uploadsGiveWay();
        const result = await this.send(
          tripId,
          (api) =>
            api.sendPingBatch({
              tripId: batch.tripId,
              idempotencyKey: batch.key,
              batchSequence: batch.cutSeq,
              evidenceProtocolVersion: version,
              pings: batch.pings,
            }),
          tapWaiting,
        ).catch(
          (): PingBatchResult => ({
            error: copy.SEND_FAILED,
            retryable: true,
            acknowledged: false,
            unreachable: true,
          }),
        );
        // Held back: a write failed while this batch was being prepared (a fix that
        // could not be saved, say), which blocks the rest of this upload. Or the driver
        // tapped something meanwhile: the batch stays queued and goes in a later turn,
        // behind that tap's step (a tap keeps waiting until this step has ended).
        if (!result) {
          if (tapWaiting()) this.unfinished.add(tripId);
          break;
        }
        this.noteReach(result);
        if (result.error) {
          if (result.tripEnded) {
            // The server already ended this trip on its own: stop recording. The
            // refused updates stay on this phone until the outcome is confirmed.
            this.serverEndedTrips.add(tripId);
            if (this.trip?.id === tripId) {
              await this.stopForTrip(tripId, "server_ended");
              endedByServer = this.endPhase === "capturing";
            }
            break;
          }
          if (result.sequenceTaken) {
            // Decided for the trip the refusal is about. A second conflict after a
            // renumbering means another device is writing that trip: stop rather than
            // fight over numbers. And a trip the phone is not on is over or another
            // device's, so its batches are never renumbered: it stops at its first
            // conflict.
            const resyncs = (await queue.meta(tripId)).app?.resyncs ?? 0;
            if (resyncs >= 1 || this.trip?.id !== tripId) {
              await this.stopForAnotherDevice(tripId);
              break;
            }
            // This phone lost its record of the trip: adopt the server's receipts and
            // resend. Only a batch that really got a new number is resent, and the
            // queue counts that renumbering in the commit that makes it, so the next
            // conflict is a second one. When nothing moved (End is frozen: only its
            // repair renumbers) nothing is counted or resent.
            const receipts = await this.deps.api.getTripEvidence(tripId).catch(() => undefined);
            const renumbered =
              receipts && (await queue.adoptServerEvidence(tripId, receipts, this.renumberCheck(tripId)));
            if (renumbered === null) {
              // The queue would not renumber (`renumberCheck`): the trip stops.
              await this.stopForAnotherDevice(tripId);
              break;
            }
            if (renumbered) {
              backlog = await queue.listBatches(tripId);
              continue;
            }
            this.setError(copy.SEQUENCE_UNMATCHED);
            break;
          }
          if (result.deferred) {
            // Refused only because the job was stopped. End commits its manifest and
            // the server then accepts this exact batch, so it stays queued. New
            // points need an active job, so recording stops — only for the trip
            // being tracked, never because an older trip is draining.
            if (this.trip?.id === tripId) await this.stopForTrip(tripId, "job_stopped");
            this.setError(copy.JOB_STOPPED);
            break;
          }
          if (result.retryable === false) {
            await queue.dropBatch(batch.key, {
              status: result.terminalStatus,
              code: result.terminalCode,
            });
            this.setError(copy.BATCH_NOT_ACCEPTED);
            continue;
          }
          this.setError(result.error);
          break;
        }
        if (!result.acknowledged) {
          this.setError(copy.ARRIVAL_UNCONFIRMED);
          break;
        }
        if (!result.receipt) {
          this.setError(copy.SAVE_UNCONFIRMED);
          break;
        }
        await queue.acknowledgeBatch(batch, result.receipt);
        this.setError(undefined);
      }
    } catch {
      this.storageBroken = true;
      log.warn("flush_failed");
      this.patch({ storageReady: false, error: copy.FLUSH_STORAGE_FAILED });
      await this.stopCapture();
    } finally {
      await this.refreshCounts(tripId).catch(() => undefined);
      this.patch({ isSending: false });
    }
    return endedByServer;
  }

  /** Stops recording a still-open trip for good on this phone, and remembers why. */
  private async stopForTrip(tripId: string, stop: CaptureStop): Promise<void> {
    // Not saved: the queue has already told the engine that the phone can't save.
    await this.queue?.updateTripFlags(tripId, (flags) => ({ ...flags, stop })).catch(() => undefined);
    if (this.trip?.id !== tripId) return;
    this.patch({ captureStop: stop });
    await this.stopCapture();
  }

  /**
   * Another device is writing this trip. That is remembered in memory first, and stays
   * there, so nothing more is sent for the trip whether or not the phone can save.
   * Then the stop is saved in one commit with deleting what this phone still holds, so
   * those points can never be sent, even late once the trip has sealed. Throws when
   * that commit fails; `saveStops` tries it again.
   */
  private async stopForAnotherDevice(tripId: string): Promise<void> {
    this.stoppedTrips.add(tripId);
    this.unsavedStops.add(tripId);
    if (this.trip?.id === tripId) this.patch({ captureStop: "another_device" });
    await this.queue?.withholdUnsent(tripId, (held) => ({ ...held, stop: "another_device" }));
    this.unsavedStops.delete(tripId);
    if (this.trip?.id !== tripId) return;
    await this.stopCapture();
    this.setError(copy.ANOTHER_DEVICE);
    this.raise("another_device");
    // The points it held are gone, whichever of an upload or End found the device.
    await this.refreshCounts(tripId).catch(() => undefined);
  }

  /** Tries again to save a stop the phone could not save. Uploads nothing. */
  private async saveStops(): Promise<void> {
    for (const tripId of [...this.unsavedStops]) {
      try {
        await this.stopForAnotherDevice(tripId);
      } catch {
        // Still can't save: nothing is sent for the trip, and the next tick tries again.
      }
    }
  }

  /**
   * Clears a trip for sending in this process; `send` refuses a trip that is not
   * cleared. False when nothing may be sent for it. A stop for another device is only
   * in memory until it is saved, so the app being closed in between loses it. A new
   * process therefore takes nothing on trust, and clears a trip only on what is saved
   * and on what the server says:
   *
   *   - The trip's saved record carries no stop for another device.
   *   - The trip's saved record says the trip is this phone's (`ownedHere`): started
   *     here. A trip started elsewhere is never cleared.
   *   - The phone can save. A phone that can read but not save would send, and keep
   *     no record that it had: so the first clearing in a process makes a real write.
   *   - A trip with a frozen End, or one this phone is no longer on, is still open or
   *     was closed by the server with this phone's own End (`sendStanding`). Otherwise
   *     it ended some other way, and neither that End nor anything held for the trip
   *     may go out. `standing` is that answer, when the caller has just read it.
   *   - On a trip that has renumbered, no other device holds a number this phone has
   *     given to a batch it still holds, sent before or not; to one the server refused
   *     for good, which it keeps to declare at End; or to one declared in its frozen
   *     End. The queue saves the count with the renumbered batch, so it is never
   *     missing; and a number taken again is the second conflict that stops a phone.
   *     So the server's receipts are read first, and the trip is stopped, with nothing
   *     uploaded, if they show one.
   *   - The trip this phone is on is one the server has named as the driver's open
   *     trip in this process (`reconciledTrip`). Until then it is only what the saved
   *     record says, and that record can be behind: the phone may have left the trip
   *     and been closed before it could save that. Nothing saved can prove it did not,
   *     so the trip's own state is asked instead, as for a trip the phone is no longer
   *     on. That is one read, and only when an upload comes before the open trip has
   *     been asked for.
   *
   * When the server can't be read for any of these answers, the trip is not cleared.
   * The trip this phone is on, named by the server, with no frozen End and no
   * renumbering behind it, needs no other answer: it uploads straight away.
   *
   * Runs inside a step, so the phone can't move off the trip, and the trip can't be
   * stopped or renumbered, between these answers and the clearing they lead to.
   */
  private async clearToSend(
    queue: PingQueue,
    tripId: string,
    standing?: SendStanding,
  ): Promise<boolean> {
    if (this.storageBroken || this.stoppedTrips.has(tripId)) return false;
    if (this.sendCleared.has(tripId)) return true;
    const onTrip = this.trip?.id === tripId;
    const meta = await queue.meta(tripId);
    if (meta.app?.stop === "another_device") {
      this.stoppedTrips.add(tripId);
      return false;
    }
    if (!meta.app?.ownedHere) return false;
    this.ownedTrips.add(tripId);
    if (!this.canSave) {
      try {
        await queue.updateDriverState((state) => state);
      } catch {
        return false;
      }
      this.canSave = true;
    }
    const frozen = meta.endManifest;
    if (
      (frozen || !onTrip) &&
      (standing ?? (await this.sendStanding(tripId))).standing !== "open"
    )
      return false;
    if ((meta.app.resyncs ?? 0) >= 1) {
      const held = new Map<number, string>();
      for (const entry of frozen?.entries ?? []) held.set(entry.batch_sequence, entry.idempotency_key);
      for (const refused of await queue.listDeadLetters(tripId)) held.set(refused.cutSeq, refused.key);
      for (const batch of await queue.listBatches(tripId)) held.set(batch.cutSeq, batch.key);
      const receipts =
        held.size > 0 ? await this.deps.api.getTripEvidence(tripId).catch(() => undefined) : [];
      if (!receipts) {
        this.setError(copy.SEQUENCE_UNMATCHED);
        return false;
      }
      const takenElsewhere = receipts.some((receipt) => {
        const key = held.get(receipt.batch_sequence);
        return (
          receipt.evidenceScope === "manifest" && key !== undefined && key !== receipt.idempotency_key
        );
      });
      if (takenElsewhere) {
        await this.stopForAnotherDevice(tripId);
        return false;
      }
    }
    if (
      onTrip &&
      !frozen &&
      this.reconciledTrip !== tripId &&
      (await this.sendStanding(tripId)).standing !== "open"
    )
      return false;
    this.sendCleared.add(tripId);
    return true;
  }

  // --- earlier trips ----------------------------------------------------------------

  /** Removes a trip from the phone once the server's outcome is final. */
  private async forgetFinalTrip(tripId: string): Promise<void> {
    this.terminalLeftovers.delete(tripId);
    this.serverEndedTrips.delete(tripId);
    this.protocolByTrip.delete(tripId);
    this.sendCleared.delete(tripId);
    // Before its rows go, so no fix is handed to the queue behind their deletion.
    this.ownedTrips.delete(tripId);
    await this.queue?.forgetTrip(tripId).then(
      () => {
        // Its points are gone with it, so there is no stop left to keep or save.
        this.stoppedTrips.delete(tripId);
        this.unsavedStops.delete(tripId);
      },
      () => {
        // Still on the phone: the next recovery pass confirms the outcome and retries.
      },
    );
  }

  private async noticeRejections(tripId: string): Promise<void> {
    const receipts = (await this.queue?.listReceipts(tripId).catch(() => undefined)) ?? [];
    if (!receipts.some((receipt) => receipt.rejectedCount > 0 || receipt.outcome === "quarantined"))
      return;
    const rejected = receipts
      .filter((receipt) => receipt.outcome !== "quarantined")
      .reduce((sum, receipt) => sum + receipt.rejectedCount, 0);
    const quarantined = receipts
      .filter((receipt) => receipt.outcome === "quarantined")
      .reduce((sum, receipt) => sum + receipt.submitted_count, 0);
    const reasons = [
      ...new Set(
        receipts.flatMap((receipt) =>
          (receipt.sampleResults ?? []).flatMap((result) =>
            result.rejection_code
              ? [copy.REJECTION_LABELS[result.rejection_code] ?? copy.REJECTION_FALLBACK]
              : [],
          ),
        ),
      ),
    ];
    await this.pushNotice({
      id: `rejections:${tripId}`,
      kind: "message",
      text: copy.earlierNeedChecking(rejected, quarantined, reasons),
    });
  }

  /**
   * Asks the server about one exact trip before anything held for it is sent. Late
   * points sent into a trip that was closed without them would be added to it as new
   * miles, so a closed trip takes only the batches its committed manifest declares,
   * and this phone knows that only when that manifest is the one it froze itself.
   */
  private async sendStanding(tripId: string): Promise<SendStanding> {
    const queue = this.queue;
    if (!queue) return { standing: "unknown" };
    const authority = await this.deps.api.lookupTrip(tripId).catch(() => undefined);
    if (!authority) return { standing: "unknown" };
    if (authority === "gone") return { standing: "closed" };
    if (authority.status === "active") return { standing: "open", authority };
    const frozen = (await queue.meta(tripId)).endManifest;
    return {
      standing: frozen && authority.manifestRoot === frozen.root_sha256 ? "open" : "closed",
      authority,
    };
  }


  private async drainLeftovers(currentTripId: string | null): Promise<void> {
    const queue = this.queue;
    if (!queue || !this.usable()) return;
    for (const leftoverTripId of await queue.tripsWithLeftovers())
      if (leftoverTripId !== currentTripId) await this.drainLeftover(queue, leftoverTripId);
  }

  /** Sends and settles what is left of one earlier trip, a batch a turn (`upload`). */
  private async drainLeftover(queue: PingQueue, leftoverTripId: string): Promise<void> {
    if (this.terminalLeftovers.has(leftoverTripId)) return;
    const elsewhere =
      this.stoppedTrips.has(leftoverTripId) ||
      (await queue.meta(leftoverTripId)).app?.stop === "another_device";
    // The trip's own state comes first: nothing is sent on the strength of what
    // this phone last knew about it.
    const { standing, authority } = await this.sendStanding(leftoverTripId);
    if (standing === "unknown") return;
    if (elsewhere) {
      // Another device owned this trip: nothing is sent or settled from here, and
      // no point of it is kept. Its record goes once the server no longer has it open.
      if (authority?.status !== "active") await this.forgetFinalTrip(leftoverTripId);
      return;
    }
    if (standing === "closed") {
      if (authority?.sealReason === "auto_ended") {
        // Ended by the server: unsent updates can't be added any more.
        await this.showAutoEndedNotice(leftoverTripId);
        await this.noticeRejections(leftoverTripId);
        await this.forgetFinalTrip(leftoverTripId);
        return;
      }
      // Closed by another device (or gone): what is still here was never declared,
      // so it is never sent and leaves the phone.
      await this.forgetFinalTrip(leftoverTripId);
      return;
    }
    await this.upload(leftoverTripId);
    if (this.serverEndedTrips.has(leftoverTripId)) {
      // Ended by the server: unsent updates can't be added any more.
      if (await this.noticeIfAutoEnded(leftoverTripId)) await this.forgetFinalTrip(leftoverTripId);
      else this.terminalLeftovers.add(leftoverTripId);
      return;
    }
    if ((await queue.deadLetterCount(leftoverTripId)) > 0) this.setError(copy.EARLIER_NOT_ACCEPTED);
    if ((await queue.unsyncedCount(leftoverTripId)) !== 0) return;
    const reconciled = await this.send(leftoverTripId, (api) =>
      api.reconcileTripEvidence(leftoverTripId),
    );
    // Held back: the upload above may have found that the phone can't save, with
    // nothing left queued to show for it.
    if (!reconciled) return;
    this.noteReach(reconciled);
    if (reconciled.outcome === "ended") {
      if (reconciled.adjudication) {
        await this.pushNotice({
          id: `incomplete:${leftoverTripId}`,
          kind: "message",
          text: copy.EARLIER_INCOMPLETE,
        });
      } else {
        if (authority?.sealReason === "auto_ended") await this.showAutoEndedNotice(leftoverTripId);
        await this.noticeRejections(leftoverTripId);
      }
      await this.forgetFinalTrip(leftoverTripId);
    } else if (reconciled.outcome === "failed") {
      // Retrying cannot help while the server still refuses to settle, so report
      // it once instead of every minute.
      this.terminalLeftovers.add(leftoverTripId);
      this.setError(copy.EARLIER_STILL_INCOMPLETE);
    }
  }

  private async recoverLeftovers(): Promise<void> {
    const queue = this.queue;
    if (!queue) return;
    const currentTripId = this.trip?.id ?? null;
    const leftovers = await queue.tripsWithLeftovers();
    if (!leftovers.some((tripId) => tripId !== currentTripId && !this.terminalLeftovers.has(tripId)))
      return;
    await this.drainLeftovers(currentTripId);
  }

  // --- the open trip ----------------------------------------------------------------

  private async ownsTrip(trip: TripRef): Promise<boolean> {
    const queue = this.queue;
    if (!queue) return false;
    if ((await queue.meta(trip.id)).app?.ownedHere) return true;
    const pending = (await queue.driverState()).pendingStart;
    // A Start from this phone whose reply never arrived is still this phone's trip.
    return Boolean(pending && trip.startRequestId && pending.requestId === trip.startRequestId);
  }

  private async adoptOwnTrip(trip: TripRef): Promise<void> {
    const queue = this.queue;
    if (!queue) return;
    await queue.updateTripFlags(trip.id, (flags) => ({ ...flags, ownedHere: true }));
    this.ownedTrips.add(trip.id);
    await queue.updateDriverState((state) => ({
      ...state,
      activeTrip: { id: trip.id, startedAt: trip.startedAt },
      pendingStart: null,
    }));
  }

  private setTrip(trip: { id: string; startedAt?: string } | null): void {
    if (this.trip?.id !== trip?.id) {
      // Off that trip: nothing more is sent for it until it is cleared again, as an
      // earlier trip.
      if (this.trip) this.sendCleared.delete(this.trip.id);
      this.previousPoint = null;
      this.patch({
        recordedMiles: null,
        lastFixAccuracyM: null,
        syncedCount: 0,
        bufferedCount: 0,
        deadLetterCount: 0,
        rejectedSampleCount: 0,
        quarantinedSampleCount: 0,
        rejectionCodes: [],
        faults: [],
        captureStop: null,
        // "Recorded on another device" was about the trip that is no longer tracked.
        error: this.state.error === copy.ANOTHER_DEVICE ? undefined : this.state.error,
      });
    }
    this.trip = trip;
    this.patch({ trip });
  }

  /**
   * Brings the engine in line with the server: the open trip, an unconfirmed End and
   * earlier trips. `visible` is true only when the driver has the app on screen: an
   * idle phone asks the server, and a phone that could not save tries again, only
   * then. The recorder is never switched on here, and never switched off for being
   * quiet: a recorder an earlier run of the app left registered is left as it is while
   * the trip should be recorded, and "Resume trip" is offered until a fix arrives.
   */
  refresh({ visible }: { visible: boolean }): Promise<void> {
    return this.withUploads(this.step(() => this.recover(visible)));
  }

  /** The recovery pass. Runs inside a step. */
  private async recover(visible: boolean): Promise<void> {
    if (!this.queue) return;
    this.lastRecoveryAt = this.now();
    await this.saveStops();
    // A failed write stops everything until the phone can save again.
    if (this.storageBroken && !(visible && (await this.retryStorage()))) return;
    try {
      await this.attach(visible);
    } catch {
      this.setError(copy.RECOVERY_FAULT);
    }
    this.showRecording();
  }

  private async attach(visible: boolean): Promise<void> {
    const queue = this.queue;
    if (!queue) return;
    const usable = this.usable();
    // A phone that sends nothing for the trip (it was stopped for another device, or
    // the trip was not started here) learns that the trip is over only by asking.
    const elsewhere = this.ownedElsewhere() || this.state.startedElsewhere;
    // An idle phone asks the server only when the driver opens the app.
    if (usable && (this.trip ? this.reconciledTrip !== this.trip.id || elsewhere : visible)) {
      const current = await this.deps.api.getCurrentTrip();
      this.noteReach(current);
      if (!current.trip) {
        this.patch({ serverTripVerified: false });
        if (current.outcome === "failed") {
          // The server has no open trip: whatever is left here is an earlier trip,
          // and a Start whose reply was lost did not open one (once it has had its time).
          if (this.trip) await this.releaseTrip();
          await this.settlePendingStart();
        } else if (this.trip && !elsewhere) {
          this.setError(copy.CURRENT_TRIP_UNCHECKED);
        }
      } else {
        await this.followOpenTrip(current.trip);
      }
    }
    const trip = this.trip;
    if (trip && !this.state.startedElsewhere) {
      await this.restoreTripFlags(trip.id);
      if (this.endPhase === "submitted") {
        // An unclear End comes before anything else.
        if (usable) await this.resolveUncertainEnd();
      } else {
        if (this.serverEndedTrips.has(trip.id) && usable) await this.settleServerEnded(trip.id);
        // The phone's settings are looked at. What the screen says of the recorder
        // needs nothing from here (`showRecording`), and nothing is switched off for
        // a recorder that is quiet.
        if (this.trip?.id === trip.id) await this.checkCaptureHealth();
      }
    }
    if (usable) {
      await this.recoverLeftovers();
      const open = this.trip;
      if (
        open &&
        this.endPhase === "capturing" &&
        !this.state.startedElsewhere &&
        this.state.serverTripVerified
      )
        await this.uploadAndSettle(open.id);
    }
  }

  /**
   * Lines the phone up with the trip the server says is open. When that is not the trip
   * the phone was on, it leaves that one: nothing more is sent for it until it has been
   * cleared again as an earlier trip (`clearToSend`), and the saved record stops naming
   * it as the open trip, so a new run of the app does not come back on it.
   *
   * Whether the trip is this phone's is read first, and the move is then made in one
   * go, before anything else is awaited: the trip, whether it was started elsewhere,
   * and the end of everything said about the trip before it. A
   * fix that arrives from then on is for the new trip, and is saved only if this
   * phone owns it (`recordable`).
   */
  private async followOpenTrip(open: TripRef): Promise<void> {
    const owned = await this.ownsTrip(open);
    const left = this.trip?.id === open.id ? null : this.trip;
    this.reconciledTrip = open.id;
    this.protocolByTrip.set(open.id, open.evidenceProtocolVersion);
    if (this.trip?.id !== open.id) {
      this.endPhase = "capturing";
      this.pendingEndComplete = null;
      this.setTrip({ id: open.id, startedAt: open.startedAt });
      this.patch({ authorityUncertain: false });
    }
    // Started somewhere else: never recorded here.
    this.patch({ serverTripVerified: true, startUncertain: false, startedElsewhere: !owned });
    if (left || !owned) await this.stopCapture();
    // Not saved: the queue has told the engine that the phone can't save, and
    // `retryStorage` saves it later. A new run of the app before then still clears
    // nothing on the saved record alone (`clearToSend`).
    if (left) await this.dropSavedTrip().catch(() => undefined);
    if (owned) await this.adoptOwnTrip(open);
  }

  /**
   * The server has no open trip, so a Start whose reply was lost is no longer pending.
   * Start's own refusal (`refused`) settles it at once. A look-up settles it only once
   * `START_SETTLE_MS` has passed since that Start was sent: before then the server may
   * still commit the trip, so the Start stays pending (and sign-out stays refused).
   * True when nothing is pending any more.
   */
  private async settlePendingStart(refused = false): Promise<boolean> {
    const queue = this.queue;
    const pending = (await queue?.driverState())?.pendingStart;
    if (!queue || !pending) return true;
    if (!refused && this.now() - pending.sentAtMs < START_SETTLE_MS) return false;
    await queue.updateDriverState((state) => ({ ...state, pendingStart: null }));
    this.patch({ startUncertain: false });
    return true;
  }

  /**
   * The trip is no longer open on the server; its data becomes an earlier trip. The
   * phone is off it before anything is awaited, as in `followOpenTrip`.
   */
  private async releaseTrip(): Promise<void> {
    this.endPhase = "capturing";
    this.reconciledTrip = null;
    this.pendingEndComplete = null;
    this.setTrip(null);
    this.patch({
      authorityUncertain: false,
      serverTripVerified: false,
      startedElsewhere: false,
      endConfirmation: null,
      gps: "idle",
    });
    await this.stopCapture();
    // Not saved: the trip is still the open one on disk, and nothing is sent or
    // settled from a phone that can't save (`retryStorage` saves it later).
    await this.persistActiveTrip(null).catch(() => undefined);
  }

  /** Start trip. Refused, with plain reasons, until the phone is ready to record. */
  start(assignmentId: string): Promise<void> {
    return this.action(async () => {
      const queue = this.queue;
      if (!queue || this.state.storageReady !== true || this.trip) return;
      this.patch({ error: undefined, blockers: [], busy: true });
      try {
        let result: StartTripResult;
        let startedHere = false;
        let refused = false;
        // Read from the phone's own record, so a Start sent before a restart counts:
        // while it is unanswered a tap only asks the server, and never sends Start again.
        if ((await queue.driverState()).pendingStart) {
          this.patch({ startUncertain: true });
          result = await this.deps.api.getCurrentTrip().catch(() => ({ outcome: "unknown" as const }));
        } else {
          const blockers = await this.blockersFor();
          if (!blockers) {
            this.setError(copy.CAPTURE_START_FAILED);
            return;
          }
          if (blockers.length > 0) {
            log.warn("tracking_start_blocked", { count: blockers.length });
            this.patch({ blockers, error: copy.START_BLOCKED });
            return;
          }
          // The reply can be lost after the server created the trip, so the request
          // is remembered first, with the time, and no later tap sends Start again.
          const requestId = this.deps.random.randomUUID();
          const sentAtMs = this.now();
          await queue.updateDriverState((state) => ({
            ...state,
            pendingStart: { requestId, assignmentId, sentAtMs },
          }));
          result = await this.deps.api
            .startTrip(assignmentId, requestId)
            .catch(() => ({ outcome: "unknown" as const }));
          startedHere = result.outcome === "started";
          refused = result.outcome === "failed";
          if (result.outcome === "unknown") {
            this.patch({ startUncertain: true });
            result = await this.deps.api
              .getCurrentTrip()
              .catch(() => ({ outcome: "unknown" as const }));
          }
        }
        this.noteReach(result);
        if (!result.trip) {
          this.setError(result.error ?? copy.START_UNCONFIRMED);
          // Still uncertain until the server has answered for that Start.
          const settled = result.outcome === "failed" && (await this.settlePendingStart(refused));
          this.patch({ startUncertain: !settled });
          return;
        }
        const trip = result.trip;
        // The trip and whether it is this phone's are made known together.
        const owned = startedHere || (await this.ownsTrip(trip));
        this.endPhase = "capturing";
        this.protocolByTrip.set(trip.id, trip.evidenceProtocolVersion);
        this.reconciledTrip = trip.id;
        this.setTrip({ id: trip.id, startedAt: trip.startedAt });
        this.patch({
          startUncertain: false,
          serverTripVerified: true,
          authorityUncertain: false,
          gps: "idle",
          startedElsewhere: !owned,
        });
        if (!owned) {
          // The open trip was started somewhere else: it is not recorded here.
          await queue.updateDriverState((state) => ({ ...state, pendingStart: null }));
          return;
        }
        await this.adoptOwnTrip(trip);
        // Readiness was checked just before a fresh Start; a recovered one checks now.
        if (startedHere) await this.beginCapture(trip.id);
        else await this.resumeCapture(trip.id);
      } catch {
        // Something could not be read or saved. Unless the trip is open here and to be
        // recorded all the same, whatever a start did before that is switched off.
        if (!this.wanted()) await this.stopCapture();
        this.setError(copy.STATUS_UNCONFIRMED);
      } finally {
        this.patch({ busy: false });
      }
    });
  }

  /**
   * "Resume trip": the visible flow that switches recording back on. Each one asks the
   * phone for one start, whatever the engine believes of the recorder: only a fix shows
   * that it is recording, and a start on a recorder that is already recording keeps it
   * so (`beginCapture`).
   *
   * One at a time. A tap made while a "Resume trip" is waiting for the lane or having
   * its step joins that one and asks the phone for nothing, however it ends. The next
   * tap after it has ended is a new one.
   */
  resume(): Promise<void> {
    this.resuming ??= this.action(async () => {
      const trip = this.trip;
      if (
        !trip ||
        this.state.storageReady !== true ||
        this.state.startedElsewhere ||
        this.state.captureStop ||
        this.endPhase !== "capturing"
      )
        return;
      this.patch({ error: undefined, blockers: [], busy: true });
      try {
        await this.resumeCapture(trip.id);
      } finally {
        this.patch({ busy: false });
      }
    }).finally(() => {
      this.resuming = null;
    });
    return this.resuming;
  }

  private async resumeCapture(tripId: string): Promise<boolean> {
    const readiness = await this.deps.capture.readiness().catch(() => null);
    if (!readiness) {
      // The phone would not say, or not in time: it is not taken to be ready, and no
      // start is asked for. That is a start that failed (`patch` says so on screen).
      this.asked = { atMs: this.now(), outcome: "failed" };
      this.proofAtMs = null;
      this.patch({});
      return false;
    }
    // Recording may resume while signed out or offline; the session row is for Start.
    const blockers = readinessRows(readiness, true).filter((row) => !row.ok);
    if (blockers.length > 0) {
      this.patch({ blockers, error: copy.START_BLOCKED });
      return false;
    }
    return this.beginCapture(tripId);
  }

  // --- End --------------------------------------------------------------------------

  private async finishTrip(tripId: string, outcome: FinalOutcome): Promise<void> {
    if (outcome === "sealed") await this.noticeRejections(tripId);
    if (outcome === "adjudicated")
      await this.pushNotice({
        id: `incomplete:${tripId}`,
        kind: "message",
        text: copy.EARLIER_INCOMPLETE,
      });
    // Sealed, finally adjudicated or ended by the server: the outcome cannot change,
    // so the trip's points leave the phone. A trip that is only "ended" never gets here.
    await this.forgetFinalTrip(tripId);
    // Whatever was being said about the trip is settled; notices carry what matters.
    this.setError(undefined);
    await this.releaseTrip();
  }

  /** The server ended the trip after 2 hours with no location: a notice, not an error. */
  private async settleServerEnded(tripId: string): Promise<boolean> {
    if (!(await this.noticeIfAutoEnded(tripId))) return false;
    if (this.trip?.id !== tripId) return true;
    this.setError(undefined);
    await this.finishTrip(tripId, "server_ended");
    return true;
  }

  /**
   * Sends the frozen End manifest. If the server refuses it before writing anything
   * because it doesn't match the evidence the server holds, the manifest is repaired
   * from the server's receipts and sent once more. The End stays frozen on the phone
   * throughout the repair, and the repaired manifest says for itself whether the trip
   * is still complete. A stored manifest is resent as frozen.
   *
   * The caller has cleared the trip (`clearToSend`). A repair that would renumber on a
   * trip that has renumbered before is refused by the queue (`renumberCheck`): that is
   * a second conflict, and it stops this phone as one met by an upload does. So is a
   * repaired End that the server refuses as a mismatch again. Each request goes
   * through `send`. Null when End was held back or the trip was stopped: the End stays
   * frozen on the phone and nothing was sent from that point.
   */
  private async submitEnd(
    queue: PingQueue,
    tripId: string,
    complete: boolean,
    stored?: EvidenceManifest,
  ): Promise<EndTripResult | null> {
    const post = (manifest: EvidenceManifest): Promise<EndTripResult | null> =>
      this.send(tripId, (api) => api.endTrip(tripId, manifest)).catch(
        (): EndTripResult => ({ outcome: "unknown", unreachable: true }),
      );
    // A loss can be noted while the queue is freezing the End. Saving it waits behind
    // that write, so the queue asks for what is noted here as it freezes.
    const result = await post(
      stored ??
        (await queue.freezeEnd(tripId, complete, () => this.state.faults.length === 0)),
    );
    if (!result) return null;
    this.noteReach(result);
    if (result.outcome !== "evidence_mismatch") return result;
    const receipts = await this.deps.api.getTripEvidence(tripId).catch(() => undefined);
    if (!receipts) return result;
    const repaired = await queue.repairEnd(tripId, receipts, this.renumberCheck(tripId));
    if (!repaired) {
      // A stop that can't be saved is kept in memory and saved later (`saveStops`).
      await this.stopForAnotherDevice(tripId).catch(() => undefined);
      return null;
    }
    const retried = await post(repaired);
    if (!retried) return null;
    this.noteReach(retried);
    if (retried.outcome === "evidence_mismatch") {
      // Refused again: the server's evidence changed after its receipts were read, so
      // another device is writing the trip. A second conflict, and it stops the trip
      // as a refused repair does; the End is not sent a third time.
      await this.stopForAnotherDevice(tripId).catch(() => undefined);
      return null;
    }
    return retried;
  }

  private async reconcileAfterEnd(complete: boolean | null): Promise<void> {
    const endingTripId = this.trip?.id;
    if (endingTripId && this.endPhase === "submitted") {
      // The frozen End may have lost to another device's End while this phone was
      // offline or closed, so the trip's own state is read before its backlog is sent.
      const { standing, authority } = await this.sendStanding(endingTripId);
      if (standing === "closed") {
        await this.closedWithoutThisEnd(endingTripId, authority);
        return;
      }
      if (standing === "unknown") {
        await this.endUnconfirmed(complete);
        return;
      }
      await this.upload(endingTripId, true);
    }
    // That upload found another device writing the trip, or the phone can't save:
    // nothing is settled from here.
    if (this.ownedElsewhere() || this.storageBroken) return;
    const current = await this.deps.api
      .getCurrentTrip()
      .catch((): StartTripResult => ({ outcome: "unknown", unreachable: true }));
    this.noteReach(current);
    if (current.trip && this.endPhase === "submitted") {
      await this.stopCapture();
      this.pendingEndComplete = complete;
      this.patch({
        authorityUncertain: true,
        serverTripVerified: true,
        error: copy.END_NOT_CONFIRMED_YET,
      });
      return;
    }
    if (current.trip && current.trip.id !== this.trip?.id) {
      // No End was ever declared, and a different trip is open now: the one this
      // phone was ending is over. It is left as any other trip is.
      this.setError(undefined);
      await this.followOpenTrip(current.trip);
      return;
    }
    if (current.trip) {
      // No End was ever declared and the trip is still open: it carries on. Recording
      // is switched back on only by the driver ("Resume trip"), never from here.
      this.endPhase = "capturing";
      this.reconciledTrip = current.trip.id;
      this.pendingEndComplete = null;
      this.setTrip({ id: current.trip.id, startedAt: current.trip.startedAt });
      this.patch({ authorityUncertain: false, serverTripVerified: true, error: undefined });
      return;
    }
    if (current.outcome === "failed") {
      const endedTripId = this.trip?.id;
      if (endedTripId && this.protocolByTrip.get(endedTripId) === 2) {
        const reconciled = await this.send(endedTripId, (api) =>
          api.reconcileTripEvidence(endedTripId),
        ).catch((): EndTripResult => ({ outcome: "unknown", unreachable: true }));
        // Held back: a write failed while the server was being asked.
        if (!reconciled) return;
        this.noteReach(reconciled);
        if (reconciled.outcome === "ended" && reconciled.adjudication) {
          await this.finishTrip(endedTripId, "adjudicated");
          return;
        }
        if (reconciled.outcome === "ended" && reconciled.status === "sealed") {
          if (!(await this.settleServerEnded(endedTripId))) await this.finishTrip(endedTripId, "sealed");
          return;
        }
      }
    }
    await this.endUnconfirmed(complete);
  }

  /** The End's fate is still unknown: recording stays off and it is tried again. */
  private async endUnconfirmed(complete: boolean | null): Promise<void> {
    await this.stopCapture();
    this.pendingEndComplete = complete;
    this.patch({
      authorityUncertain: true,
      serverTripVerified: false,
      error: copy.TRIP_STATUS_UNCONFIRMED,
    });
  }

  /**
   * The open trip was closed while this phone still held an unsent End: by the server
   * after 2 hours with no location, or by another device. Nothing held here is sent.
   */
  private async closedWithoutThisEnd(tripId: string, authority?: TripAuthority): Promise<void> {
    if (authority?.sealReason === "auto_ended") {
      await this.showAutoEndedNotice(tripId);
      await this.finishTrip(tripId, "server_ended");
      return;
    }
    // Deleted in the same durable step that stops every later send for the trip.
    this.stoppedTrips.add(tripId);
    await this.queue?.withholdUnsent(tripId, (flags) => ({ ...flags, stop: "another_device" }));
    if (authority)
      await this.pushNotice({
        id: `ended-elsewhere:${tripId}`,
        kind: "message",
        text: copy.ENDED_ELSEWHERE,
      });
    this.setError(undefined);
    // It becomes an earlier trip; its record goes at the next recovery pass.
    await this.releaseTrip();
  }

  /** Retries an End whose answer is unknown, resending the manifest exactly as frozen. */
  private async resolveUncertainEnd(): Promise<void> {
    const queue = this.queue;
    const trip = this.trip;
    if (!queue || !trip || this.storageBroken || this.ownedElsewhere()) return;
    const meta = await queue.meta(trip.id);
    // On a trip that has renumbered, a frozen End is cleared afresh every time it is
    // sent again, so the server's receipts are read first (`clearToSend`): another
    // device may have taken a number the End declares since it was last sent.
    if (meta.endManifest && (meta.app?.resyncs ?? 0) >= 1) this.sendCleared.delete(trip.id);
    // A frozen End this process has not cleared may come from an earlier one, which may
    // have learned that the trip ended some other way and been closed before it could
    // save that. So the trip's own state is read before that End is sent again.
    const standing =
      meta.endManifest && !this.sendCleared.has(trip.id)
        ? await this.sendStanding(trip.id)
        : undefined;
    if (standing?.standing === "closed") {
      await this.closedWithoutThisEnd(trip.id, standing.authority);
      return;
    }
    if (standing?.standing === "unknown") {
      await this.endUnconfirmed(this.pendingEndComplete);
      return;
    }
    // The frozen End declares the batches still held, so it is cleared as an upload of
    // them is. Not cleared: nothing is sent or settled from here.
    if (!(await this.clearToSend(queue, trip.id, standing))) return;
    if (!this.protocolByTrip.get(trip.id) && meta.app?.ownedHere) this.protocolByTrip.set(trip.id, 2);
    if (meta.endManifest) {
      this.endPhase = "submitted";
      const complete = meta.endManifest.complete;
      const result = await this.submitEnd(queue, trip.id, complete, meta.endManifest);
      // Held back or stopped: another device was found, or the phone can't save.
      // Nothing more is sent or settled from here.
      if (!result) return;
      if (result.outcome === "ended" && result.status === "sealed") {
        await this.finishTrip(trip.id, "sealed");
        return;
      }
    } else {
      // The End could never be frozen (the phone could not save it), so no End is
      // outstanding: the trip is judged by what the server says now.
      this.endPhase = "preparing";
    }
    await this.reconcileAfterEnd(this.pendingEndComplete);
  }

  /**
   * End trip, first half: stop recording, send what is saved and work out whether the
   * trip is complete. Leaves `endConfirmation` for the screen to ask the driver.
   */
  requestEnd(): Promise<void> {
    return this.action(async () => {
      const queue = this.queue;
      const trip = this.trip;
      if (
        !queue ||
        !trip ||
        (!this.state.serverTripVerified && !this.state.authorityUncertain) ||
        this.state.startedElsewhere ||
        this.ownedElsewhere() ||
        this.state.endConfirmation
      )
        return;
      if (!this.usable()) {
        this.setError(copy.SIGNED_OUT);
        return;
      }
      this.patch({ busy: true });
      const wasCapturing = this.endPhase === "capturing";
      if (wasCapturing) this.endPhase = "preparing";
      await this.stopCapture();
      try {
        if (this.state.authorityUncertain) {
          await this.resolveUncertainEnd();
          return;
        }
        await this.upload(trip.id, true);
        if (this.serverEndedTrips.has(trip.id) && (await this.settleServerEnded(trip.id))) return;
        if (this.ownedElsewhere()) {
          // The final upload found another device writing this trip: no End from here.
          await this.carryOn(trip.id);
          return;
        }
        if (this.storageBroken || !this.usable()) {
          this.setError(copy.END_NOT_POSSIBLE);
          await this.carryOn(trip.id);
          return;
        }
        const [unsynced, deadLetters, receipts, meta] = await Promise.all([
          queue.unsyncedCount(trip.id),
          queue.deadLetterCount(trip.id),
          queue.listReceipts(trip.id),
          queue.meta(trip.id),
        ]);
        const complete =
          !this.storageBroken &&
          unsynced === 0 &&
          deadLetters === 0 &&
          !meta.app?.withheld &&
          (meta.app?.faults?.length ?? 0) === 0 &&
          this.state.faults.length === 0 &&
          receipts.every(
            (receipt) => receipt.rejectedCount === 0 && receipt.outcome !== "quarantined",
          );
        this.patch({
          endConfirmation: {
            complete,
            message: complete ? copy.END_CONFIRM_COMPLETE : copy.END_CONFIRM_INCOMPLETE,
          },
        });
      } catch {
        await this.endStorageFailed();
      } finally {
        this.patch({ busy: false });
      }
    });
  }

  private async endStorageFailed(): Promise<void> {
    this.storageBroken = true;
    log.warn("end_write_failed");
    await this.stopCapture();
    this.patch({ storageReady: false, endConfirmation: null, error: copy.END_STORAGE_FAILED });
  }

  /** End was not sent: recording carries on straight away, online or not. */
  private async carryOn(tripId: string): Promise<void> {
    if (this.storageBroken || this.endPhase === "submitted" || this.trip?.id !== tripId) return;
    this.endPhase = "capturing";
    if (!this.state.captureStop) await this.resumeCapture(tripId);
  }

  /** The driver said no: the trip carries on. */
  cancelEnd(): Promise<void> {
    return this.action(async () => {
      const trip = this.trip;
      if (!this.state.endConfirmation || !trip) return;
      this.patch({ endConfirmation: null, busy: true });
      try {
        await this.carryOn(trip.id);
      } finally {
        this.patch({ busy: false });
      }
    });
  }

  /** The driver said yes: freeze the manifest and end the trip. */
  confirmEnd(): Promise<void> {
    return this.action(async () => {
      const queue = this.queue;
      const trip = this.trip;
      const confirmation = this.state.endConfirmation;
      if (!queue || !trip || !confirmation) return;
      // A loss noted since the driver was asked (`handleLocationError`) counts too. The
      // write that freezes the End checks the saved ones again, and asks for those only
      // noted here as it is made (`submitEnd`).
      const complete = confirmation.complete && this.state.faults.length === 0;
      this.patch({ endConfirmation: null, busy: true });
      try {
        // End declares the batches still held, so it is cleared as an upload of them
        // is (`clearToSend`).
        if (!(await this.clearToSend(queue, trip.id))) {
          // That check may itself have found the other device; the screen says so.
          if (!this.ownedElsewhere()) this.setError(copy.END_NOT_POSSIBLE);
          await this.carryOn(trip.id);
          return;
        }
        if (!this.protocolByTrip.get(trip.id)) {
          this.setError(copy.PROTOCOL_UNKNOWN);
          await this.carryOn(trip.id);
          return;
        }
        this.endPhase = "submitted";
        const result = await this.submitEnd(queue, trip.id, complete);
        if (!result) {
          // Held back, or stopped by its repair, after the driver's yes was saved: the
          // End stays frozen on the phone, exactly as it would be found after a restart.
          this.markEndFrozen(complete);
          return;
        }
        if (result.outcome !== "ended") {
          // A late End on a trip the server already ended: notice, not error.
          if (result.outcome === "failed" && (await this.settleServerEnded(trip.id))) return;
          this.pendingEndComplete = complete;
          this.patch({ authorityUncertain: true, error: result.error ?? copy.END_UNCONFIRMED });
          await this.reconcileAfterEnd(complete);
          return;
        }
        if (result.status === "sealed") await this.finishTrip(trip.id, "sealed");
        else {
          await this.upload(trip.id, true);
          await this.reconcileAfterEnd(complete);
        }
      } catch {
        await this.endStorageFailed();
      } finally {
        this.patch({ busy: false });
      }
    });
  }

  // --- clock ------------------------------------------------------------------------

  /**
   * Called every few seconds while the process is alive. First, without waiting for
   * the lane, what the screen says of the recorder is brought up to date
   * (`showRecording`). Then one step: it saves a stop that could not be saved, and
   * keeps the 15-second upload rhythm and the one-minute recovery pass.
   */
  tick(): Promise<void> {
    this.showRecording();
    return this.withUploads(
      this.once("tick", async () => {
        if (!this.queue) return;
        // A stop for another device that could not be saved is tried again.
        await this.saveStops();
        if (this.storageBroken) return;
        const now = this.now();
        const trip = this.trip;
        if (
          trip &&
          this.endPhase === "capturing" &&
          !this.state.startedElsewhere &&
          now - this.lastFlushAt >= FLUSH_INTERVAL_MS
        )
          await this.uploadAndSettle(trip.id);
        if (now - this.lastRecoveryAt >= RECOVERY_INTERVAL_MS) await this.recover(false);
      }),
    );
  }

  /** The session changed (signed in again, lapsed, password changed). */
  sessionChanged(): void {
    this.usable();
  }

  // --- sign-out and account switch --------------------------------------------------

  /**
   * Why sign-out is not allowed right now, if it is not. A trip another device owns
   * holds no unsent points here, so it does not hold the driver here.
   */
  async signOutBlock(): Promise<SignOutBlock | null> {
    const queue = this.queue;
    if (!queue) return null;
    const saved = await queue.driverState();
    if (this.trip || saved.activeTrip) return "trip";
    // A Start whose reply was lost may have opened a trip on the server, or may yet.
    if (saved.pendingStart) return "starting";
    for (const tripId of await queue.tripsWithLeftovers())
      if ((await queue.unsyncedCount(tripId)) > 0) return "unsent";
    return null;
  }

  /**
   * The driver has confirmed Sign out. Called in the same step as that tap, before the
   * sign-out waits for anything: the app's start-up, the credential lock, its turn in
   * the lane. From here no upload sends a batch (`uploadsGiveWay`); one whose request
   * has already left the phone is the only one the sign-out waits for. That lasts until
   * the sign-out has its step in the lane (`duringSignOut`), which holds uploads back
   * itself until it has ended.
   *
   * Returns what ends it for a sign-out that never gets that far (already signed out,
   * or it threw): to be called once the sign-out is over, however it ended. What was
   * held back is then sent. Calling it again, or after the sign-out has had its step,
   * does nothing.
   */
  signOutAsked(): () => void {
    const asked = {};
    this.signOutsAsked.add(asked);
    return () => {
      if (this.signOutsAsked.delete(asked)) void this.finishUploads();
    };
  }

  /**
   * Sign-out is a step in the lane, so it can never overlap Start: a Start already
   * on its way finishes first, and one tapped while the sign-out is with the server
   * waits, then finds the driver signed out. `signOut` is told why it is not allowed,
   * if it is not. It runs inside the step, so it must not wait for the engine itself
   * (another step, or `close`).
   *
   * No upload sends a batch for as long as the step runs (`uploadsGiveWay`). The look
   * at the server for an unanswered Start is a recovery pass, and would otherwise send
   * an earlier trip's batch before the sign-out has been decided on it: the driver is
   * refused while that batch is unsent, and it goes once the step has ended.
   */
  duringSignOut<T>(signOut: (block: SignOutBlock | null) => Promise<T>): Promise<T> {
    const step = this.inLane(async () => {
      this.signingOut = true;
      try {
        // An unanswered Start is put to the server first, so the driver is not held
        // here by a trip that never opened.
        if (!this.closed && !this.trip && (await this.queue?.driverState())?.pendingStart)
          await this.attach(true).catch(() => undefined);
        return await signOut(await this.signOutBlock());
      } finally {
        this.signingOut = false;
      }
    }, true);
    // The sign-out confirmed longest ago (`signOutAsked`) is this one: sign-outs come
    // one at a time, in the order they were confirmed. It is in the lane now: uploads
    // give way to it as to any tap that waits, and then for as long as its step runs.
    for (const asked of this.signOutsAsked) {
      this.signOutsAsked.delete(asked);
      break;
    }
    // What was held back for it, before its step or in it, is sent in later turns.
    const sendHeld = () => void this.finishUploads();
    step.then(sendHeld, sendHeld);
    return step;
  }
}
