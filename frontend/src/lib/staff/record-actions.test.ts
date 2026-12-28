import { describe, expect, it } from "vitest";
import {
  campaignActions,
  companyActions,
  driverActions,
  moneyActions,
  type CampaignState,
  type DriverState,
  type MoneyState,
} from "./record-actions";

const base: DriverState = {
  onboardingStatus: "active",
  loginStatus: "active",
  personPending: false,
  onJob: false,
  carPending: false,
  bankUnchecked: false,
  setupLinkOpen: false,
  phoneCheckOpen: false,
  paintingDue: false,
  applied: false,
  canJoinFleet: false,
  workBlocked: false,
};

const holding =
  (...caps: string[]) =>
  (cap: string) =>
    caps.includes(cap);

describe("driverActions", () => {
  it("gives Compliance Review while a stage waits, and suspend in More", () => {
    expect(
      driverActions(holding("identity.decide", "drivers.status"), {
        ...base,
        personPending: true,
      }),
    ).toEqual({ primary: "review", more: ["suspend"] });
  });

  it("offers Add car except while an application is open: the applicant sends their own", () => {
    const ops = holding("drivers.manage");
    const applied = { ...base, applied: true };
    expect(driverActions(ops, base).more).toContain("add_car");
    expect(driverActions(ops, applied).more).toContain("add_car");
    expect(driverActions(ops, { ...applied, onboardingStatus: "pending" }).more).not.toContain(
      "add_car",
    );
  });

  it("offers Add to a fleet only while there is one to join, never to someone not approved", () => {
    const ops = holding("drivers.manage");
    const single = { ...base, canJoinFleet: true };
    expect(driverActions(ops, base).more).not.toContain("add_to_fleet");
    expect(driverActions(ops, single).more).toContain("add_to_fleet");
    expect(driverActions(holding("bank.manage"), single).more).toEqual([]);
    expect(driverActions(ops, { ...single, onboardingStatus: "rejected" }).more).toEqual([]);
  });

  it("does not offer Review to someone who cannot decide that stage", () => {
    expect(
      driverActions(holding("identity.decide"), { ...base, carPending: true }).primary,
    ).toBeUndefined();
  });

  it("gives Finance the bank check as the main action", () => {
    expect(
      driverActions(holding("bank.manage"), {
        ...base,
        onboardingStatus: "pending",
        loginStatus: "invited",
        bankUnchecked: true,
      }),
    ).toEqual({ primary: "check_bank", more: [] });
  });

  it("gives Operations Resend for an invited login and Offer once the login is active", () => {
    const ops = holding("drivers.manage", "assignments.manage", "drivers.status");
    expect(driverActions(ops, { ...base, loginStatus: "invited", setupLinkOpen: true })).toEqual({
      primary: "resend_link",
      more: ["edit", "add_car", "suspend"],
    });
    expect(driverActions(ops, base)).toEqual({
      primary: "offer_job",
      more: ["edit", "add_car", "suspend"],
    });
  });

  it("offers Painting done only once one is earned, to staff who manage drivers", () => {
    const due = { ...base, paintingDue: true };
    expect(driverActions(holding("drivers.manage"), due).more).toContain("painting_done");
    expect(driverActions(holding("drivers.manage"), base).more).not.toContain("painting_done");
    expect(driverActions(holding("drivers.status"), due).more).not.toContain("painting_done");
  });

  it("offers no job to a driver who needs renewal, but still the setup link and Suspend (D221)", () => {
    const ops = holding("drivers.manage", "assignments.manage", "drivers.status");
    expect(driverActions(ops, { ...base, workBlocked: true })).toEqual({
      primary: undefined,
      more: ["edit", "add_car", "suspend"],
    });
    // They must be able to sign in to renew.
    expect(
      driverActions(ops, {
        ...base,
        workBlocked: true,
        loginStatus: "invited",
        setupLinkOpen: true,
      }),
    ).toEqual({ primary: "resend_link", more: ["edit", "add_car", "suspend"] });
  });

  it("never offers a job to a driver whose login is not active", () => {
    expect(
      driverActions(holding("assignments.manage"), { ...base, loginStatus: "invited" }).primary,
    ).toBeUndefined();
  });

  it("makes Restore the main action, and only for a suspended driver", () => {
    expect(
      driverActions(holding("drivers.status"), { ...base, onboardingStatus: "suspended" }),
    ).toEqual({ primary: "restore", more: [] });
    expect(driverActions(holding("drivers.status"), base)).toEqual({
      primary: undefined,
      more: ["suspend"],
    });
  });

  it("lets staff turn down an application only while it is open", () => {
    const status = holding("drivers.status");
    const open = { ...base, applied: true, onboardingStatus: "pending" };
    expect(driverActions(status, open).more).toEqual(["turn_down"]);
    expect(driverActions(holding(), open).more).toEqual([]);
    expect(driverActions(status, { ...open, applied: false }).more).toEqual([]);
    expect(driverActions(status, { ...open, onboardingStatus: "rejected" }).more).toEqual([]);
  });

  it("offers the setup link only to an approved driver who has not set up their login", () => {
    const ops = holding("drivers.manage");
    const applicant = {
      ...base,
      onboardingStatus: "pending",
      loginStatus: "invited",
      setupLinkOpen: true,
    };
    expect(driverActions(ops, applicant).primary).toBeUndefined();
    expect(driverActions(ops, applicant).more).not.toContain("resend_link");
    expect(driverActions(ops, { ...applicant, onboardingStatus: "active" }).primary).toBe(
      "resend_link",
    );
    expect(
      driverActions(ops, { ...applicant, onboardingStatus: "active", loginStatus: "active" })
        .primary,
    ).toBeUndefined();
  });

  it("keeps another offer under More for a driver already on a job", () => {
    expect(driverActions(holding("assignments.manage"), { ...base, onJob: true })).toEqual({
      primary: undefined,
      more: ["offer_job"],
    });
  });

  it("gives a rejected applicant nothing to edit", () => {
    expect(
      driverActions(holding("drivers.manage", "drivers.status"), {
        ...base,
        onboardingStatus: "rejected",
      }),
    ).toEqual({ primary: undefined, more: [] });
  });

  it("gives Customer Service the phone check in More", () => {
    expect(
      driverActions(holding("driver_contact.manage"), { ...base, phoneCheckOpen: true }),
    ).toEqual({ primary: undefined, more: ["phone_check"] });
  });

  it("gives a login with two departments the union, first in order as main", () => {
    expect(
      driverActions(holding("identity.decide", "assignments.manage"), {
        ...base,
        personPending: true,
      }),
    ).toEqual({ primary: "review", more: ["offer_job"] });
  });
});

describe("campaignActions", () => {
  const campaign: CampaignState = {
    status: "approved",
    productionReady: false,
    canMatch: true,
    restartAllowed: false,
    cancellable: true,
  };
  const ops = holding(
    "campaigns.review",
    "campaigns.operate",
    "assignments.manage",
    "campaigns.cancel",
  );

  it("makes Cancel the main action, with Keep running, when opened from a cancellation request", () => {
    expect(campaignActions(ops, { ...campaign, cancellationRequested: true })).toEqual({
      primary: "cancel",
      more: ["find_cars", "keep_running"],
    });
    // Without the right to cancel, Keep running is what is left to decide.
    expect(
      campaignActions(holding("campaigns.operate"), { ...campaign, cancellationRequested: true }),
    ).toEqual({ primary: "keep_running", more: [] });
    // Once it can't be cancelled, the request is Customer Service's.
    expect(
      campaignActions(ops, {
        ...campaign,
        status: "finished",
        cancellable: false,
        cancellationRequested: true,
      }),
    ).toEqual({ primary: undefined, more: [] });
  });

  it("gives Operations Approve and Ask for changes on a campaign in review", () => {
    expect(campaignActions(ops, { ...campaign, status: "pending_review" })).toEqual({
      primary: "approve",
      more: ["ask_changes", "cancel"],
    });
  });

  it("makes production start Operations' main action once it is ready", () => {
    expect(campaignActions(ops, { ...campaign, productionReady: true })).toEqual({
      primary: "start_production",
      more: ["find_cars", "cancel"],
    });
  });

  it("never shows production start without campaigns.operate", () => {
    expect(
      campaignActions(holding("budget.resume", "campaigns.review"), {
        ...campaign,
        productionReady: true,
      }).primary,
    ).toBeUndefined();
  });

  it("offers Find cars only while pay terms allow matching", () => {
    expect(campaignActions(ops, campaign).primary).toBe("find_cars");
    expect(campaignActions(ops, { ...campaign, canMatch: false }).primary).toBeUndefined();
  });

  it("gives Finance Resume on a budget pause the server allows", () => {
    expect(
      campaignActions(holding("budget.resume"), {
        ...campaign,
        status: "paused",
        restartAllowed: true,
      }),
    ).toEqual({ primary: "restart", more: [] });
  });

  it("gives a reader without capabilities nothing", () => {
    expect(campaignActions(holding(), { ...campaign, productionReady: true })).toEqual({
      primary: undefined,
      more: [],
    });
  });
});

describe("moneyActions", () => {
  const FINANCE = [
    "quotes.manage",
    "invoices.manage",
    "receipts.manage",
    "funding.approve",
    "settlements.record",
  ];
  const state = (over: Partial<MoneyState> = {}): MoneyState => ({
    status: "approved",
    quotation: "accepted",
    invoiced: true,
    issuingAvailable: true,
    balanceDue: false,
    fundingWaiting: false,
    paidInFull: true,
    refundDue: false,
    ...over,
  });
  const main = (over: Partial<MoneyState>, caps = FINANCE) =>
    moneyActions(holding(...caps), state(over)).primary;

  it("puts the next step first, in order", () => {
    expect(main({ quotation: "requested", invoiced: false })).toBe("write_quotation");
    expect(main({ invoiced: false })).toBe("issue_invoice");
    expect(main({ balanceDue: true, fundingWaiting: true })).toBe("record_payment");
    expect(main({ fundingWaiting: true })).toBe("approve_funding");
    expect(main({ status: "cancelled", refundDue: true })).toBe("record_refund");
    expect(main({})).toBeUndefined();
  });

  it("records a refund only with both the payments and the settlements capability", () => {
    const refund = { status: "cancelled", refundDue: true };
    expect(main(refund, ["receipts.manage", "settlements.record"])).toBe("record_refund");
    expect(main(refund, ["settlements.record"])).toBeUndefined();
    expect(main(refund, ["receipts.manage"])).toBeUndefined();
    // A refund due comes first, and no payment is taken while money is owed back.
    expect(main({ ...refund, balanceDue: true })).toBe("record_refund");
    expect(
      moneyActions(holding(...FINANCE), state({ ...refund, balanceDue: true })).applies
        .record_payment,
    ).toBe(false);
  });

  it("offers Approve funding only when there is funding the approval can use", () => {
    expect(main({ fundingWaiting: true, paidInFull: true })).toBe("approve_funding");
    const { primary, applies } = moneyActions(
      holding(...FINANCE),
      state({ fundingWaiting: true, paidInFull: false }),
    );
    expect(applies.approve_funding).toBe(false);
    expect(primary).toBeUndefined();
  });

  it("keeps a funding top-up possible when funding is not what waits", () => {
    const { primary, applies } = moneyActions(holding(...FINANCE), state());
    expect(primary).toBeUndefined();
    expect(applies.approve_funding).toBe(true);
  });

  it("offers nothing to a login without the capability", () => {
    const { primary, applies } = moneyActions(
      holding("campaigns.operate"),
      state({ quotation: "requested", invoiced: false, fundingWaiting: true }),
    );
    expect(primary).toBeUndefined();
    expect(Object.values(applies).some(Boolean)).toBe(false);
    expect(main({ invoiced: false }, ["quotes.manage"])).toBeUndefined();
  });

  it("revises a sent quotation only from the section, never as the main step", () => {
    const { primary, applies } = moneyActions(
      holding(...FINANCE),
      state({ quotation: "sent", invoiced: false }),
    );
    expect(applies.revise_quotation).toBe(true);
    expect(primary).toBeUndefined();
  });

  it("does not issue without Terrax's details, or on a cancelled campaign", () => {
    expect(main({ invoiced: false, issuingAvailable: false })).toBeUndefined();
    expect(main({ invoiced: false, status: "cancelled" })).toBeUndefined();
  });

  it("closes quotation and funding on ended or cancelled campaigns, but still takes what is owed", () => {
    for (const status of ["finished", "cancelled"]) {
      const { applies } = moneyActions(
        holding(...FINANCE),
        state({ status, quotation: "requested", fundingWaiting: true }),
      );
      expect(applies.write_quotation).toBe(false);
      expect(applies.approve_funding).toBe(false);
    }
    expect(main({ status: "finished", balanceDue: true })).toBe("record_payment");
  });
});

describe("companyActions", () => {
  const cs = holding("advertisers.manage");
  const finance = holding("advertisers.billing_details");
  const superAdmin = holding("advertisers.manage", "advertisers.billing_details", "staff.manage");

  it.each(["none", "expired"] as const)(
    "makes the invite Customer Service's main action while the login is %s",
    (login) => {
      expect(companyActions(cs, { status: "active", login })).toEqual({
        primary: "send_invite",
        more: ["edit_details"],
      });
    },
  );

  it("offers no invite at all while a sent invite can still be used", () => {
    expect(companyActions(cs, { status: "active", login: "invited" })).toEqual({
      primary: undefined,
      more: ["edit_details"],
    });
  });

  it("offers no invite once the login works, or on a suspended company", () => {
    expect(companyActions(cs, { status: "active", login: "active" })).toEqual({
      primary: undefined,
      more: ["edit_details"],
    });
    expect(companyActions(cs, { status: "suspended", login: "none" }).primary).toBeUndefined();
  });

  it("gives Finance only the billing details", () => {
    expect(companyActions(finance, { status: "active", login: "none" })).toEqual({
      primary: undefined,
      more: ["edit_billing"],
    });
  });

  it("gives Super Admin suspend for the company and its login, and restore for each", () => {
    expect(companyActions(superAdmin, { status: "active", login: "active" })).toEqual({
      primary: undefined,
      more: ["edit_details", "suspend", "suspend_login"],
    });
    expect(companyActions(superAdmin, { status: "suspended", login: "suspended" })).toEqual({
      primary: "restore",
      more: ["edit_details", "restore_login"],
    });
  });

  it("gives a reader without capabilities nothing", () => {
    expect(companyActions(holding(), { status: "active", login: "none" })).toEqual({
      primary: undefined,
      more: [],
    });
  });
});
