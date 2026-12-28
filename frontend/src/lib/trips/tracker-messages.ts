// What the Track screen tells a driver when a trip step fails or needs checking.
// No framework imports, so the website tracker and the driver app share the
// exact wording.
import { REJECTION_LABELS } from "./tracking-presentation";

export const START_UNCONFIRMED =
  "Cardvert couldn't confirm whether your trip started. Check its status before trying again.";
export const STATUS_UNCONFIRMED =
  "Cardvert couldn't confirm your trip status. Check again before continuing.";
export const PROTOCOL_UNKNOWN =
  "Cardvert couldn't check how this trip's locations should be saved. Try again.";
export const SEND_FAILED =
  "Cardvert couldn't receive these updates. They are saved on this phone and will be tried again.";
export const SEQUENCE_UNMATCHED =
  "Cardvert couldn't match this trip's saved locations. They are kept on this phone and will be tried again.";
export const JOB_STOPPED =
  "This job has stopped. Your saved trip updates will be sent when you end the trip.";
export const BATCH_NOT_ACCEPTED =
  "Some location updates were not accepted. They remain on this phone for Terrax Media to check.";
export const ARRIVAL_UNCONFIRMED =
  "Cardvert could not confirm these location updates arrived. Keep the app open while it checks.";
export const SAVE_UNCONFIRMED =
  "Cardvert could not confirm these location updates were saved. Keep the app open while it checks.";
export const FLUSH_STORAGE_FAILED =
  "This phone could not save new location updates, so tracking stopped. Earlier saved updates remain on the phone.";
export const CAPTURE_STORAGE_FAILED =
  "This phone could not save location updates, so tracking stopped. Free up storage and ask Terrax Media for help.";
export const EARLIER_NOT_ACCEPTED =
  "Some earlier location updates were not accepted. Contact Terrax Media before clearing app data.";
export const EARLIER_INCOMPLETE =
  "Some earlier location updates could not be sent. That trip's record is incomplete.";
export const EARLIER_STILL_INCOMPLETE =
  "Some earlier location updates could not be sent. This trip's record is still incomplete.";
export const RECOVERY_FAULT =
  "Cardvert couldn't restore saved details from earlier trips. Try again.";
export const UNREADABLE_EVIDENCE =
  "Earlier saved trip updates on this phone cannot be read or sent. Contact Terrax Media for help.";
export const STORAGE_UNAVAILABLE =
  "Your phone couldn't save trip details securely for use offline.";
export const END_NOT_POSSIBLE =
  "Cardvert couldn't confirm all saved locations, so the trip couldn't be ended.";
/** Asked in both messages below; a question with a title of its own says it only there. */
export const END_QUESTION = "End this trip?";
export const END_CONFIRM_COMPLETE = `${END_QUESTION} Tracking stops and your trip is sent to Cardvert.`;
export const END_CONFIRM_INCOMPLETE = `Some trip updates have not reached Cardvert or need checking. ${END_QUESTION} Some of your time may not count.`;
export const END_UNCONFIRMED = "Cardvert could not confirm whether the trip ended.";
export const END_NOT_CONFIRMED_YET =
  "Cardvert hasn't confirmed the trip ended. Try End again; location recording is stopped.";
export const SIGNED_OUT = "You've been signed out. Sign in again to carry on.";
export const REJECTION_FALLBACK = "Location update not accepted";

/** Earlier updates the server refused or holds for review, with the reasons given. */
export function earlierNeedChecking(
  rejected: number,
  quarantined: number,
  reasons: string[],
): string {
  const counts = [
    rejected ? `${rejected} not accepted` : "",
    quarantined ? `${quarantined} waiting for review` : "",
  ].filter(Boolean);
  return `Earlier location updates need checking: ${counts.join(", ")}.${reasons.length ? ` ${reasons.join("; ")}.` : ""}`;
}

/** This trip's updates the server refused, with its reasons, or only holds for review. */
export function updatesNeedAttention(refused: number, codes: string[]): string {
  if (!refused) return "Some trip updates are waiting for review.";
  const reasons = codes.flatMap((code) => {
    const words = REJECTION_LABELS[code];
    return words ? [words[0]!.toLowerCase() + words.slice(1)] : [];
  });
  return `Some trip updates weren't accepted${reasons.length ? `: ${reasons.join("; ")}` : ""}.`;
}
