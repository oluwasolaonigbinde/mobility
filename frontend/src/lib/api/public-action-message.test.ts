import { afterEach, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";
import { ApiError } from "./errors";
import { publicActionMessage } from "./public-action-message";

afterEach(() => vi.restoreAllMocks());

it("maps a known code to approved copy and everything else to the fallback", () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const messages = { STALE: "Refresh this record before trying again." };
  const error = (code: string) =>
    new ApiError(409, { code, message: "secret detail", details: { token: "private" } });

  expect(publicActionMessage(error("STALE"), messages, "Retry.")).toBe(messages.STALE);
  expect(publicActionMessage(error("TRY_AGAIN_SOON"), messages, "Retry.")).toBe(
    "This page is busy. Try again in a moment.",
  );
  expect(publicActionMessage(error("OTHER"), messages, "Retry.")).toBe("Retry.");
  expect(publicActionMessage(error("constructor"), messages)).toBe(
    "That didn't work. Please try again.",
  );
  expect(publicActionMessage(new TypeError("private transport URL"))).toBe(
    "That didn't work. Please try again.",
  );
  expect(log.mock.calls).toEqual([
    ...Array.from({ length: 4 }, () => ["Cardvert action failed", { status: 409 }]),
    ["Cardvert action failed", { status: "unavailable" }],
  ]);
});

it("leaves framework navigation signals to the website's wrapper", () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  let signal: unknown;
  try {
    redirect("/login");
  } catch (error) {
    signal = error;
  }
  // The shared mapper knows nothing about Next: a signal is just "not an API error".
  expect(publicActionMessage(signal, {}, "Retry.")).toBe("Retry.");
});
