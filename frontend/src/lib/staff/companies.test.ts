import { describe, expect, it } from "vitest";
import { loginWords } from "./companies";

describe("loginWords", () => {
  it.each([
    [{ status: "active", email: "a@b.ng", invite_expires_at: null }, "Active"],
    [
      { status: "invited", email: "a@b.ng", invite_expires_at: "2026-12-05T10:00:00Z" },
      "Invited until Sat 5 Dec",
    ],
    [{ status: "invited", email: "a@b.ng", invite_expires_at: null }, "Invited"],
    [{ status: "expired", email: null, invite_expires_at: null }, "Invite expired"],
    [{ status: "suspended", email: "a@b.ng", invite_expires_at: null }, "Suspended"],
    [{ status: "none", email: null, invite_expires_at: null }, "None"],
  ] as const)("puts %o in staff words", (login, words) => {
    expect(loginWords(login)).toBe(words);
  });
});
