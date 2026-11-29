import { expect, it } from "vitest";
import { earlierNeedChecking } from "./tracker-messages";

it("counts earlier updates that need checking, with their reasons", () => {
  expect(
    earlierNeedChecking(2, 1, ["The recorded speed was too high", "Location update not accepted"]),
  ).toBe(
    "Earlier location updates need checking: 2 not accepted, 1 waiting for review. The recorded speed was too high; Location update not accepted.",
  );
});
