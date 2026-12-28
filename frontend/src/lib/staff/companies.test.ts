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
    ["none", "No invite sent"],
    ["invited", "Invite sent"],
    ["expired", "Invite expired"],
    ["active", "Active"],
    ["suspended", "Suspended"],
    ["disabled", "Disabled"],
  ] as const)("names %s as %s", (status, words) => {
    expect(companyStatus(login(status)).label).toBe(words);
  });

  it("says the day an invite ends or ended, and only for an invite", () => {
    const sent = login("invited", { invite_expires_at: "2026-12-05T10:00:00Z" });
    expect(inviteEnds(sent)).toBe("Valid until Sat 5 Dec");
    expect(companyStatusText(sent)).toBe("Invite sent until Sat 5 Dec");
    expect(inviteEnds(login("invited"))).toBeUndefined();
    expect(companyStatusText(login("invited"))).toBe("Invite sent");
    const expired = login("expired", { invite_expires_at: "2026-12-01T10:00:00Z" });
    expect(inviteEnds(expired)).toBe("Expired Tue 1 Dec");
    expect(companyStatusText(expired)).toBe("Invite expired Tue 1 Dec");
    expect(companyStatusText(login("expired"))).toBe("Invite expired");
    expect(inviteEnds(login("none"))).toBeUndefined();
  });

  it("puts the company's own state before its login's", () => {
    // A suspended company with a working login reads Suspended: the server says so.
    expect(companyStatus({ ...login("suspended"), status: "active" }).label).toBe("Suspended");
  });
});
