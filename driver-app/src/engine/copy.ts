/**
 * Every line the tracking engine can show a driver.
 *
 * WEB lines are the website tracker's own wording, imported from the shared modules.
 * ADAPTED lines are the web wording with only a browser word swapped ("this page",
 * "this tab", "reload"). APP lines have no web counterpart because the situation
 * cannot happen in a browser tab (permissions, another device, removing a trip).
 */

// --- WEB: unchanged -----------------------------------------------------------------
// Shared with the website, imported rather than repeated.
export {
  AUTO_ENDED_NOTICE,
  REJECTION_LABELS,
  START_BLOCKED,
} from "@web/lib/trips/tracking-presentation";

// The web tracker's wording for states the tracker sets itself, shared the same way.
export {
  ARRIVAL_UNCONFIRMED,
  BATCH_NOT_ACCEPTED,
  CAPTURE_STORAGE_FAILED,
  EARLIER_INCOMPLETE,
  EARLIER_NOT_ACCEPTED,
  EARLIER_STILL_INCOMPLETE,
  END_CONFIRM_COMPLETE,
  END_CONFIRM_INCOMPLETE,
  END_NOT_CONFIRMED_YET,
  END_NOT_POSSIBLE,
  END_UNCONFIRMED,
  FLUSH_STORAGE_FAILED,
  JOB_STOPPED,
  PROTOCOL_UNKNOWN,
  RECOVERY_FAULT,
  REJECTION_FALLBACK,
  SAVE_UNCONFIRMED,
  SEND_FAILED,
  SEQUENCE_UNMATCHED,
  SIGNED_OUT,
  START_UNCONFIRMED,
  STATUS_UNCONFIRMED,
  STORAGE_UNAVAILABLE,
  UNREADABLE_EVIDENCE,
  /** The web appends "They remain on this phone…"; the app removes a trip's data once its outcome is final. */
  earlierNeedChecking,
} from "@web/lib/trips/tracker-messages";

// --- ADAPTED: a browser word swapped ------------------------------------------------
/** Web: "…Close this tab to carry on." */
export const CURRENT_TRIP_UNCHECKED = "Cardvert couldn't check your current trip. Try again.";
/** Web: "…Keep this page open and try again." */
export const TRIP_STATUS_UNCONFIRMED =
  "Cardvert could not confirm your trip status. Keep the app open and try again.";
/** Web: "…then reload Cardvert to try again." */
export const END_STORAGE_FAILED =
  "This phone could not save your request to end the trip. Saved updates remain here. Free up storage, then reopen Cardvert to try again.";

// --- APP: no web counterpart --------------------------------------------------------
export const ANOTHER_DEVICE = "This trip is being recorded on another device.";
/** A trip this phone had an unsent End for was ended from another device first. */
export const ENDED_ELSEWHERE =
  "This trip was ended on another device. Location updates still on this phone were not sent.";
export const RESUME_ACTION = "Resume trip";
export const TRACKING_NOTICE_TITLE = "Tracking your trip";
export const TRACKING_NOTICE_BODY = "Cardvert is recording your trip. Open the app to end it.";
export const LAPSE_ALERT_TITLE = "Sign in to keep sending your trip";
export const LAPSE_ALERT_BODY = "Your trip is still being recorded on this phone.";
export const CAPTURE_START_FAILED =
  "Cardvert couldn't start tracking on this phone. Check your phone settings and try again.";

/** Start is refused: the phone would not list its notification categories, so one may be off. */
export const NOTIFICATIONS_UNCHECKED =
  "Cardvert couldn't check your notification settings. Restart your phone and try again.";

export interface ReadinessLine {
  label: string;
  fix: string;
}
/** Start and Resume refusals, in the web's "label: not yet / how to fix" shape. */
export const READINESS: Readonly<
  Record<"preciseLocation" | "notifications" | "locationServices" | "session", ReadinessLine>
> = {
  preciseLocation: {
    label: "Precise location is allowed",
    fix: "Allow precise location for Cardvert in your phone settings, then check again.",
  },
  notifications: {
    label: "Notifications are allowed",
    fix: "Allow all notifications for Cardvert in your phone settings, so the tracking notice can show.",
  },
  locationServices: {
    label: "Location is turned on",
    fix: "Turn on location in your phone settings, then try again.",
  },
  session: {
    // WEB: readiness-rows.ts "You're signed in".
    label: "You're signed in",
    fix: "Check your internet connection, then sign in again.",
  },
};

/** Alerting notifications for a problem that stops recording mid-trip. */
export const FAULT_ALERTS: Readonly<Record<string, { title: string; body: string }>> = {
  location_permission: {
    title: "Location is off for Cardvert",
    body: "Open Cardvert and allow precise location to keep tracking your trip.",
  },
  location_off: {
    title: "Your phone's location is turned off",
    body: "Turn it on to keep tracking your trip.",
  },
  another_device: {
    title: ANOTHER_DEVICE,
    body: "Open Cardvert to check your trip.",
  },
  storage: {
    title: "Trip tracking stopped",
    body: "This phone could not save location updates. Open Cardvert for details.",
  },
};
