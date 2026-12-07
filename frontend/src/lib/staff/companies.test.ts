import { describe, expect, it } from "vitest";
import { companyStatus, companyStatusText, inviteEnds, type CompanyLogin } from "./companies";

const login = (company_status: CompanyLogin["company_status"], extra: Partial<CompanyLogin> = {}) =>
  ({
    status: company_status === "disabled" ? "active" : company_status,
    company_status,
    email: "a@b.ng",
    invite_expires_at: null,
    ...extra,
  }) as CompanyLogin;

describe("company status words (REQ-359 V)", () => {
  it.each([
    ["none", "Invite needed"],
    ["invited", "Invite sent"],
    ["expired", "Invite expired"],
    ["active", "Active"],
    ["suspended", "Suspended"],
    ["disabled", "Disabled"],
  ] as const)("names %s as %s", (status, words) => {
    expect(companyStatus(login(status)).label).toBe(words);
  });

  it("says the day a sent invite ends, and only for a sent invite", () => {
    const sent = login("invited", { invite_expires_at: "2026-12-05T10:00:00Z" });
    expect(inviteEnds(sent)).toBe("Until Sat 5 Dec");
    expect(companyStatusText(sent)).toBe("Invite sent until Sat 5 Dec");
    expect(inviteEnds(login("invited"))).toBeUndefined();
    expect(companyStatusText(login("invited"))).toBe("Invite sent");
    expect(
      inviteEnds(login("expired", { invite_expires_at: "2026-12-01T10:00:00Z" })),
    ).toBeUndefined();
  });

  it("puts the company's own state before its login's", () => {
    // A suspended company with a working login reads Suspended: the server says so.
    expect(companyStatus({ ...login("suspended"), status: "active" }).label).toBe("Suspended");
  });
});
