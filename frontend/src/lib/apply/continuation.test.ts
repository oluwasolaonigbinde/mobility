import { describe, expect, it } from "vitest";
import { detailsStep, validContinuation } from "./continuation";

const later = new Date(Date.now() + 3600_000).toISOString();
const answer = (extra: Record<string, unknown> = {}) => ({
  step: "details",
  changes_reason: null,
  expires_at: later,
  ...extra,
});

describe("application continuation (REQ-195)", () => {
  it.each(["details", "car", "review"])("keeps the %s step with no reason", (step) => {
    expect(validContinuation(answer({ step }))).toEqual({
      step,
      changes_reason: null,
      expires_at: later,
      fleet_name: null,
      can_leave_fleet: false,
      details_to_send: null,
    });
  });
  const photo = { documents: ["driver_photo"], nin: false, bank: false, agreement: false } as const;
  it("keeps the parts asked for again and nothing else beside them", () => {
    const value = answer({ changes_reason: "Fix it.", details_to_send: { ...photo, extra: "x" } });
    expect(validContinuation(value)?.details_to_send).toEqual(photo);
  });
  it("asks for everything the first time, and no bank details of a fleet's driver", () => {
    const all = { documents: ["driver_license", "driver_photo"], nin: true, agreement: true };
    expect(detailsStep(null, null)).toMatchObject({
      asked: { ...all, bank: true },
      intro: "We keep your details private.",
    });
    expect(detailsStep("Eko Cabs", null)).toMatchObject({
      asked: { ...all, bank: false },
      intro: "We don't need your bank details. We keep your details private.",
    });
  });
  it("says the rest is kept only when something is", () => {
    const kept = "Send only what we ask for here. We keep the rest as you sent it.";
    expect(detailsStep("Eko Cabs", { ...photo, documents: ["driver_photo"] }).intro).toBe(kept);
    const everything = detailsStep(null, null).asked;
    expect(detailsStep(null, { ...everything, bank: false }).intro).toBe(kept);
    expect(detailsStep(null, { ...everything, agreement: false }).intro).not.toBe(kept);
  });
  it("keeps the fleet, and leaving it only while there is one", () => {
    const fleet = { fleet_name: "Eko Cabs", can_leave_fleet: true };
    expect(validContinuation(answer(fleet))).toMatchObject(fleet);
    expect(validContinuation(answer({ ...fleet, fleet_name: null }))).toMatchObject({
      fleet_name: null,
      can_leave_fleet: false,
    });
  });
  it.each(["details", "car"])("keeps the %s step's reason exactly as given", (step) => {
    const reason = "Your ID details do not match. Please check them.";
    expect(validContinuation(answer({ step, changes_reason: reason }))?.changes_reason).toBe(
      reason,
    );
  });
  it("drops fields it does not know", () => {
    expect(validContinuation({ ...answer(), token: "secret" })).not.toHaveProperty("token");
  });
  it.each([
    null,
    "details",
    answer({ step: "apply" }),
    answer({ step: "toString" }),
    answer({ changes_reason: " " }),
    answer({ changes_reason: 7 }),
    answer({ fleet_name: " " }),
    answer({ step: "review", changes_reason: "Unexpected" }),
    answer({ details_to_send: { ...detailsStep(null, null).asked, documents: ["passport"] } }),
    answer({ details_to_send: { documents: [], nin: "yes", bank: false, agreement: false } }),
    answer({ expires_at: "bad" }),
    answer({ expires_at: new Date(Date.now() - 1000).toISOString() }),
  ])("rejects an inconsistent or expired answer %j", (value) => {
    expect(validContinuation(value)).toBeNull();
  });
});
