import { expect, it } from "vitest";
import { earlierNeedChecking, updatesNeedAttention } from "./tracker-messages";

it("counts earlier updates that need checking, with their reasons", () => {
  expect(
    earlierNeedChecking(2, 1, ["The recorded speed was too high", "Location update not accepted"]),
  ).toBe(
    "Earlier location updates need checking: 2 not accepted, 1 waiting for review. The recorded speed was too high; Location update not accepted.",
  );
  expect(earlierNeedChecking(0, 1, [])).toBe(
    "Earlier location updates need checking: 1 waiting for review.",
  );
});

it("says once what happened to this trip's updates", () => {
  expect(updatesNeedAttention(1, ["INVALID_SPEED"])).toBe(
    "Some trip updates weren't accepted: the recorded speed was too high.",
  );
  expect(updatesNeedAttention(1, ["SOMETHING_NEW"])).toBe("Some trip updates weren't accepted.");
  expect(updatesNeedAttention(0, [])).toBe("Some trip updates are waiting for review.");
});
