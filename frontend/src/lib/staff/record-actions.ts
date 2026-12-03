/**
 * Which actions a record page offers. A page shows one main action (the first that
 * applies, in the order below) and puts the rest in More. The server stays the gate.
 */

type Can = (capability: string) => boolean;

export type DriverAction =
  | "review"
  | "check_bank"
  | "resend_link"
  | "offer_job"
  | "edit"
  | "add_car"
  | "suspend"
  | "restore"
  | "phone_check";

export interface DriverState {
  onboardingStatus: string;
  loginStatus: string;
  /** The person (with a checked bank account) waits for Compliance. */
  personPending: boolean;
  /** Already on a job: another offer is possible, but not the main thing to do. */
  onJob: boolean;
  /** A car waits for Compliance. */
  carPending: boolean;
  /** A bank account version that Finance has not checked yet. */
  bankUnchecked: boolean;
  /** An approved application whose login is not set up: the link can be sent again. */
  setupLinkOpen: boolean;
  /** A phone check is waiting to be recorded. */
  phoneCheckOpen: boolean;
}

const MAIN: DriverAction[] = ["review", "check_bank", "resend_link", "offer_job", "restore"];

export function driverActions(can: Can, state: DriverState) {
  const rejected = state.onboardingStatus === "rejected";
  const applies: Record<DriverAction, boolean> = {
    review:
      (state.personPending && can("identity.decide")) ||
      (state.carPending && can("vehicle_documents.decide")),
    check_bank: state.bankUnchecked && can("bank.manage"),
    // Only an approved driver who has not set up their login: the server refuses the rest.
    resend_link:
      state.setupLinkOpen &&
      state.onboardingStatus === "active" &&
      state.loginStatus === "invited" &&
      can("drivers.manage"),
    offer_job:
      state.onboardingStatus === "active" &&
      state.loginStatus === "active" &&
      can("assignments.manage"),
    edit: !rejected && can("drivers.manage"),
    add_car: !rejected && can("drivers.manage"),
    suspend: state.onboardingStatus === "active" && can("drivers.status"),
    restore: state.onboardingStatus === "suspended" && can("drivers.status"),
    phone_check: state.phoneCheckOpen && can("driver_contact.manage"),
  };
  const primary = MAIN.find(
    (action) => applies[action] && !(action === "offer_job" && state.onJob),
  );
  const more = (Object.keys(applies) as DriverAction[]).filter(
    (action) => applies[action] && action !== primary,
  );
  return { primary, more };
}

export type CampaignAction =
  "approve" | "start_production" | "find_cars" | "restart" | "ask_changes" | "cancel";

export interface CampaignState {
  status: string;
  /** The server says starting production would succeed now. */
  productionReady: boolean;
  /** Pay terms are in effect and the end date has not passed. */
  canMatch: boolean;
  /** A budget pause the server says can be lifted. */
  restartAllowed: boolean;
  cancellable: boolean;
}

const CAMPAIGN_MAIN: CampaignAction[] = ["approve", "start_production", "find_cars", "restart"];

export function campaignActions(can: Can, state: CampaignState) {
  const running = ["approved", "active", "paused"].includes(state.status);
  const applies: Record<CampaignAction, boolean> = {
    approve: state.status === "pending_review" && can("campaigns.review"),
    start_production: running && state.productionReady && can("campaigns.operate"),
    find_cars:
      ["approved", "active"].includes(state.status) && state.canMatch && can("assignments.manage"),
    restart: state.status === "paused" && state.restartAllowed && can("budget.resume"),
    ask_changes: state.status === "pending_review" && can("campaigns.review"),
    cancel: state.cancellable && can("campaigns.cancel"),
  };
  const primary = CAMPAIGN_MAIN.find((action) => applies[action]);
  const more = (Object.keys(applies) as CampaignAction[]).filter(
    (action) => applies[action] && action !== primary,
  );
  return { primary, more };
}
