import { describe, expect, it } from "vitest";
import { validContinuation } from "./continuation";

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
    answer({ step: "review", changes_reason: "Unexpected" }),
    answer({ expires_at: "bad" }),
    answer({ expires_at: new Date(Date.now() - 1000).toISOString() }),
  ])("rejects an inconsistent or expired answer %j", (value) => {
    expect(validContinuation(value)).toBeNull();
  });
});
