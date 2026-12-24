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
  | "turn_down"
  | "restore"
  | "phone_check"
  | "painting_done";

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
  /** A free car painting is earned and not yet recorded as done. */
  paintingDue: boolean;
  /**
   * The driver came through an application: their cars become active only through the car
   * document review, so the server refuses an added or restored active car.
   */
  applied: boolean;
  /** The driver's documents or car are not currently approved (D221): no job can be offered. */
  workBlocked: boolean;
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
      !state.workBlocked &&
      state.loginStatus === "active" &&
      can("assignments.manage"),
    edit: !rejected && can("drivers.manage"),
    add_car: !rejected && !state.applied && can("drivers.manage"),
    suspend: state.onboardingStatus === "active" && can("drivers.status"),
    // Any open application can be turned down, also one the driver never finished.
    turn_down: state.applied && state.onboardingStatus === "pending" && can("drivers.status"),
    restore: state.onboardingStatus === "suspended" && can("drivers.status"),
    phone_check: state.phoneCheckOpen && can("driver_contact.manage"),
    painting_done: state.paintingDue && can("drivers.manage"),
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
  | "approve"
  | "start_production"
  | "find_cars"
  | "restart"
  | "ask_changes"
  | "cancel"
  | "keep_running";

export interface CampaignState {
  status: string;
  /** The server says starting production would succeed now. */
  productionReady: boolean;
  /** Pay terms are in effect (an ended campaign is already "finished", so not matched). */
  canMatch: boolean;
  /** A budget pause the server says can be lifted. */
  restartAllowed: boolean;
  cancellable: boolean;
  /** The page was opened from an advertiser's cancellation request Operations holds. */
  cancellationRequested?: boolean;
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
    keep_running:
      Boolean(state.cancellationRequested) && state.cancellable && can("campaigns.operate"),
  };
  // An advertiser asking to cancel is what waits: deciding it comes first.
  const main: CampaignAction[] = state.cancellationRequested
    ? ["cancel", "keep_running", ...CAMPAIGN_MAIN]
    : CAMPAIGN_MAIN;
  const primary = main.find((action) => applies[action]);
  const more = (Object.keys(applies) as CampaignAction[]).filter(
    (action) => applies[action] && action !== primary,
  );
  return { primary, more };
}

export type MoneyAction =
  | "write_quotation"
  | "revise_quotation"
  | "issue_invoice"
  | "record_payment"
  | "approve_funding"
  | "credit_settlement"
  | "record_refund";

export interface MoneyState {
  status: string;
  /** Where the quotation stands: asked for and unanswered, sent, or accepted. */
  quotation: "none" | "requested" | "sent" | "accepted";
  /** An issued invoice exists (drafts are never shown to staff). */
  invoiced: boolean;
  /** Terrax's invoice details are complete, so an invoice can be issued. */
  issuingAvailable: boolean;
  /** The issued invoice has money still owing and takes payments. */
  balanceDue: boolean;
  /** Finance's funding approval is what waits (none yet, new money, or a change). */
  fundingWaiting: boolean;
  /**
   * An approval could be recorded: company credit terms, or prepaid terms with a confirmed,
   * unreversed payment counted under them (the server refuses prepaid approval without one).
   */
  fundingUsable: boolean;
  /** A cancelled credit campaign whose settlement is not recorded yet. */
  creditSettlementDue: boolean;
  /** A cancelled campaign with a counted payment that still has refund due. */
  refundDue: boolean;
}

const MONEY_MAIN: MoneyAction[] = [
  "write_quotation",
  "issue_invoice",
  "record_payment",
  "approve_funding",
  "credit_settlement",
];

/**
 * The campaign Money tab's actions: each needs its capability and the state it acts on.
 * The main button is the first of the main ones that applies; funding counts as the
 * main step only while funding is what waits, but a top-up stays possible any time.
 */
export function moneyActions(can: Can, state: MoneyState) {
  const open = !["cancelled", "finished"].includes(state.status);
  const accepted = state.quotation === "accepted";
  const applies: Record<MoneyAction, boolean> = {
    write_quotation: state.quotation === "requested" && open && can("quotes.manage"),
    revise_quotation: state.quotation === "sent" && open && can("quotes.manage"),
    issue_invoice:
      accepted &&
      !state.invoiced &&
      state.status !== "cancelled" &&
      state.issuingAvailable &&
      can("invoices.manage"),
    // Never while money is owed back: a cancelled campaign then waits for its refund.
    record_payment:
      state.invoiced && state.balanceDue && !state.refundDue && can("receipts.manage"),
    approve_funding: accepted && open && state.fundingUsable && can("funding.approve"),
    credit_settlement: state.creditSettlementDue && can("settlements.record"),
    // One act: marks the payment as returned (receipts) and records the refund (settlements).
    record_refund: state.refundDue && can("receipts.manage") && can("settlements.record"),
  };
  // A refund due is what a cancelled campaign waits for, ahead of anything still owing.
  const primary = applies.record_refund
    ? "record_refund"
    : MONEY_MAIN.find(
        (action) => applies[action] && (action !== "approve_funding" || state.fundingWaiting),
      );
  return { primary, applies };
}

export type CompanyAction =
  | "send_invite"
  | "edit_details"
  | "edit_billing"
  | "suspend"
  | "restore"
  | "suspend_login"
  | "restore_login";

export interface CompanyState {
  status: string;
  login: "none" | "invited" | "expired" | "active" | "suspended";
}

const COMPANY_MAIN: CompanyAction[] = ["send_invite", "restore"];

/**
 * A company's actions. An invite can be sent only while the company has no login and no
 * invite it can still use (none sent, or expired); Customer Service edits the details,
 * Finance only the billing ones.
 */
export function companyActions(can: Can, state: CompanyState) {
  const active = state.status === "active";
  const applies: Record<CompanyAction, boolean> = {
    send_invite: active && ["none", "expired"].includes(state.login) && can("advertisers.manage"),
    edit_details: can("advertisers.manage"),
    edit_billing: can("advertisers.billing_details") && !can("advertisers.manage"),
    suspend: active && can("staff.manage"),
    restore: state.status === "suspended" && can("staff.manage"),
    suspend_login: state.login === "active" && can("staff.manage"),
    restore_login: state.login === "suspended" && can("staff.manage"),
  };
  const primary = COMPANY_MAIN.find((action) => applies[action]);
  const more = (Object.keys(applies) as CompanyAction[]).filter(
    (action) => applies[action] && action !== primary,
  );
  return { primary, more };
}
