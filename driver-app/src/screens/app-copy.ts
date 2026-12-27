/**
 * Screen wording that has no web counterpart, because the situation cannot happen in
 * a browser tab (permissions, the screen off, a pasted link, another device). Every
 * other line on the screens is the website's own wording, kept inline beside the
 * layout it belongs to, as on the web.
 */

import type { CaptureFault } from "../engine/ping-queue";

export const APP_COPY = {
  // Sign in: another driver's unsent trip is on this phone (SESSION_COPY.removeOtherTrip).
  removeAndSignIn: "Remove it and sign in",
  keepOtherTrip: "Cancel",

  // Reset password: the link is pasted, not opened.
  linkAccepted: "Link added. Choose your new password.",

  // Lapsed mid-trip.
  lapsedHomeDetail: "Your trip is still being recorded on this phone.",

  // Sign-out warning (contract P4): the website session ends too.
  signOutWarning:
    "Signing out here also signs you out of the Cardvert website on every phone and computer.",
  signOutConfirm: "Sign out",
  signOutCancel: "Cancel",


  // Track.
  startHint: "You can lock your phone while tracking. Open Cardvert to end the trip.",
  setUpTracking: "Set up tracking",
  endCancel: "Keep tracking",
  noticeDismiss: "Got it",
  /** Replaces the shared "Tracking" detail, which says the app must stay open on screen. */
  trackingDetail: "Cardvert is recording this trip, even with the screen off.",
  /** Replaces the shared "Sent" detail, which says tracking continues on screen. */
  sentDetail: "Everything saved for this trip has reached Cardvert. Tracking continues.",

  // Tracking setup.
  setupTitle: "Set up tracking",
  setupIntro:
    "Cardvert needs your location and notifications to record trips with the screen off. Location is only used between Start and End.",
  setupAllow: "Allow location and notifications",
  setupAllowAgain: "Check again",
  setupLocationHint: "When your phone asks, choose “While using the app” and keep “Precise” on.",
  setupSettings: "Open phone settings",
  setupBatteryTitle: "Battery saving",
  setupBatteryDetail:
    "Many phones, including Tecno, Infinix and itel, stop apps in the background to save battery. Set Cardvert’s battery use to “Unrestricted” so your trip keeps recording.",
  setupBattery: "Open battery settings",
  setupDone: "This phone is ready to track trips.",

  // Phone check: the native counterparts of the website's browser checks (contract P1).
  phoneCheckIntro:
    "Checks that this phone can record your trips with the screen off. Nothing is asked for until you set up tracking.",
  batteryLabel: "Battery use is unrestricted",
  batteryFix:
    "Set Cardvert’s battery use to “Unrestricted” in your phone settings, so trips keep recording with the screen off.",
  batteryUnknown: "Can't check on this phone",
  batterySaverLabel: "Battery Saver is off",
  batterySaverFix:
    "Turn off Battery Saver in your phone’s battery settings. It can pause location updates while the screen is off.",
  evidenceLabel: "Trip records can be checked on this phone",
  evidenceFix: "Update Cardvert, then check again. If it still says No, contact Terrax Media.",

  // Home, and the "Phone settings check" row in Help: the website's "Add Cardvert to your Home Screen" line, for the app.
  phonePrompt: "Set up this phone so Cardvert can record your trips with the screen off.",

  // Jobs: a phone offers the gallery beside the camera; a browser's file input does both.
  chooseFromGallery: "Choose photo",
  cameraDenied: "Allow Cardvert to use the camera, or choose a photo you already took.",
  photoPickFailed: "That photo couldn't be opened. Try again.",
  // Jobs: a PDF advert opens in the phone's own viewer.
  documentOpenFailed: "This advert couldn't be opened on this phone.",

  // Profile documents: a phone offers the camera beside its files; a browser's file input does both.
  takeDocumentPhoto: "Take photo",
  chooseDocumentFile: "Choose file",
  documentCameraDenied: "Allow Cardvert to use the camera, or choose a file from your phone.",
  documentPickFailed: "That file couldn't be opened. Try again.",

  // The full driver agreement opens over the form it came from (the website opens a new tab).
  agreementBack: "Back",
} as const;

/** A problem that broke recording during the open trip; each one makes it not complete. */
export const FAULT_LINES: Readonly<Record<CaptureFault, string>> = {
  location_permission:
    "Location was switched off for Cardvert during this trip. Some of your time may not count.",
  location_off: "Your phone’s location was turned off during this trip. Some of your time may not count.",
  notifications_off:
    "Notifications were turned off for Cardvert during this trip. Some of your time may not count.",
  location_error: "The phone stopped giving locations during this trip. Some of your time may not count.",
  storage: "This phone couldn’t save some locations during this trip. Some of your time may not count.",
};
