import { describe, expect, it } from "vitest";
import { z } from "zod";
import { formProblem, STALE } from "./form-problem";

const schema = z.object({
  id: z.string().uuid(),
  kind: z.enum(["a", "b"]),
  reason: z.string().trim().min(3, "Enter a reason.").max(10, "Keep the reason short."),
});

function problem(input: unknown) {
  const parsed = schema.safeParse(input);
  if (parsed.success) throw new Error("expected a failure");
  return formProblem(parsed.error, ["reason"]);
}

describe("formProblem", () => {
  it("gives a typed field its own words", () => {
    expect(problem({ id: crypto.randomUUID(), kind: "a", reason: "" })).toBe("Enter a reason.");
    expect(problem({ id: crypto.randomUUID(), kind: "a", reason: "x".repeat(20) })).toBe(
      "Keep the reason short.",
    );
  });

  it("calls a broken hidden id or fixed choice a stale page", () => {
    expect(problem({ id: "nope", kind: "a", reason: "fine" })).toBe(STALE);
    expect(problem({ id: crypto.randomUUID(), kind: "c", reason: "fine" })).toBe(STALE);
  });

  it("is stale when there is no issue to name", () => {
    expect(formProblem(new z.ZodError([]), ["reason"])).toBe(STALE);
  });
});
