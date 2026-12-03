import { describe, expect, it } from "vitest";
import {
  campaignActions,
  driverActions,
  type CampaignState,
  type DriverState,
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

  it("gives Finance Restart on a budget pause the server allows", () => {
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
