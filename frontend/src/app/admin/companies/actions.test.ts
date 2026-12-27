import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ POST: mocks.post, PATCH: mocks.patch }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));

import {
  addCompanyAction,
  addFromEnquiryAction,
  closeEnquiryAction,
  companyStatusAction,
  editCompanyAction,
  loginStatusAction,
  sendInviteAction,
} from "./actions";

const STALE = "This changed since you opened it. Reload the page.";
const ORG = "11111111-1111-4111-8111-111111111111";
const ENQ = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}
const refused = (status: number, code: string) => new ApiError(status, { code, message: "raw" });

beforeEach(() => {
  mocks.post.mockReset().mockResolvedValue({ data: {} });
  mocks.patch.mockReset().mockResolvedValue({ data: {} });
  mocks.revalidate.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("add company", () => {
  it("adds the company, says the invite went, and links to it", async () => {
    mocks.post.mockResolvedValueOnce({
      data: { organization: { id: ORG }, login_invite_sent: true },
    });
    expect(
      await addCompanyAction(form({ name: " Lagoon Fitness ", email: "Ada@Lagoon.ng " })),
    ).toEqual({
      done: "Lagoon Fitness added · invite sent",
      link: { href: `/admin/companies/${ORG}`, label: "Open company" },
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/advertiser-organizations", {
      body: { name: "Lagoon Fitness", email: "ada@lagoon.ng" },
    });
    expect(mocks.revalidate).toHaveBeenCalledWith("/admin/companies", "layout");
  });

  it("says plainly when email isn't connected", async () => {
    mocks.post.mockResolvedValueOnce({
      data: { organization: { id: ORG }, login_invite_sent: false },
    });
    expect((await addCompanyAction(form({ name: "Lagoon", email: "a@b.ng" }))).done).toBe(
      "Lagoon added. Email isn't connected, so the invite wasn't sent.",
    );
  });

  it("asks for a name and a valid email", async () => {
    expect(await addCompanyAction(form({ email: "a@b.ng" }))).toEqual({
      error: "Enter the company name.",
    });
    expect(await addCompanyAction(form({ name: "X", email: "" }))).toEqual({
      error: "Enter the login email.",
    });
    expect(await addCompanyAction(form({ name: "X", email: "not-an-email" }))).toEqual({
      error: "Enter a valid email.",
    });
  });

  it.each([
    ["ADVERTISER_LOGIN_EXISTS", "That email already has a login. Use another email."],
    ["DUPLICATE_EMAIL", "That email already has a login. Use another email."],
    ["INVALID_EMAIL", "Enter a valid email."],
    ["SOMETHING_NEW", "That didn't work. Try again."],
  ])("explains %s", async (code, words) => {
    mocks.post.mockRejectedValueOnce(refused(409, code));
    expect(await addCompanyAction(form({ name: "X", email: "a@b.ng" }))).toEqual({ error: words });
  });

  it("says when nothing came back, or the server was out of reach", async () => {
    mocks.post.mockResolvedValueOnce({ data: undefined });
    expect((await addCompanyAction(form({ name: "X", email: "a@b.ng" }))).error).toBe(
      "We couldn't confirm this was saved. Refresh the page to check before trying again.",
    );
    mocks.post.mockRejectedValueOnce(new Error("offline"));
    expect((await addCompanyAction(form({ name: "X", email: "a@b.ng" }))).error).toBe(
      "We couldn't confirm this was saved. Refresh the page to check before trying again.",
    );
  });
});

describe("enquiries", () => {
  it("adds the enquiry's company in one call, with the email as corrected", async () => {
    mocks.post.mockResolvedValueOnce({ data: { organization_id: ORG, status: "converted" } });
    expect(
      await addFromEnquiryAction(
        form({ enquiry_id: ENQ, company: "Lagoon Fitness", email: "ops@lagoon.ng" }),
      ),
    ).toEqual({
      done: "Lagoon Fitness added",
      link: { href: `/admin/companies/${ORG}`, label: "Open company" },
    });
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/campaign-enquiries/{enquiry_id}/create-advertiser",
      { params: { path: { enquiry_id: ENQ } }, body: { email: "ops@lagoon.ng" } },
    );
  });

  it("says whether the invite went, when the server says", async () => {
    const add = () =>
      addFromEnquiryAction(form({ enquiry_id: ENQ, company: "Lagoon", email: "ops@lagoon.ng" }));
    mocks.post.mockResolvedValueOnce({
      data: { organization_id: ORG, status: "converted", login_invite_sent: true },
    });
    expect((await add()).done).toBe("Lagoon added · invite sent");
    mocks.post.mockResolvedValueOnce({
      data: { organization_id: ORG, status: "converted", login_invite_sent: false },
    });
    expect((await add()).done).toBe(
      "Lagoon added. Email isn't connected, so the invite wasn't sent.",
    );
  });

  it("keeps the form open with plain words when the email already has a login", async () => {
    mocks.post.mockRejectedValueOnce(refused(409, "ADVERTISER_LOGIN_EXISTS"));
    expect(
      await addFromEnquiryAction(form({ enquiry_id: ENQ, company: "L", email: "a@b.ng" })),
    ).toEqual({ error: "That email already has a login. Use another email." });
    mocks.post.mockRejectedValueOnce(refused(409, "CAMPAIGN_ENQUIRY_CLOSED"));
    expect(
      (await addFromEnquiryAction(form({ enquiry_id: ENQ, company: "L", email: "a@b.ng" }))).error,
    ).toBe("This enquiry was closed.");
  });

  it("refuses a missing email and a page out of date, and an unconfirmed result", async () => {
    expect(await addFromEnquiryAction(form({ enquiry_id: ENQ, company: "L" }))).toEqual({
      error: "Enter the login email.",
    });
    expect(
      await addFromEnquiryAction(form({ enquiry_id: "x", company: "L", email: "a@b.ng" })),
    ).toEqual({
      error: STALE,
    });
    mocks.post.mockResolvedValueOnce({ data: { organization_id: "nope" } });
    expect(
      (await addFromEnquiryAction(form({ enquiry_id: ENQ, company: "L", email: "a@b.ng" }))).error,
    ).toBe("We couldn't confirm this was saved. Refresh the page to check before trying again.");
  });

  it("closes an enquiry with a reason", async () => {
    expect(await closeEnquiryAction(form({ enquiry_id: ENQ, reason: " Spam " }))).toEqual({
      done: "Enquiry closed",
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/campaign-enquiries/{enquiry_id}/close", {
      params: { path: { enquiry_id: ENQ } },
      body: { reason: "Spam" },
    });
    expect(await closeEnquiryAction(form({ enquiry_id: ENQ, reason: "x" }))).toEqual({
      error: "Give a reason of 3 to 500 characters.",
    });
    expect(await closeEnquiryAction(form({ enquiry_id: ENQ }))).toEqual({
      error: "Give a reason of 3 to 500 characters.",
    });
    mocks.post.mockRejectedValueOnce(refused(409, "CAMPAIGN_ENQUIRY_CONVERTED"));
    expect((await closeEnquiryAction(form({ enquiry_id: ENQ, reason: "Spam" }))).error).toBe(
      "This enquiry was already added as a company.",
    );
  });
});

describe("company record", () => {
  it("sends the login invite", async () => {
    expect(await sendInviteAction(form({ organization_id: ORG, email: "a@b.ng" }))).toEqual({
      done: "Invite sent",
    });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/advertiser-organizations/{organization_id}/login-invite",
      { params: { path: { organization_id: ORG } }, body: { email: "a@b.ng" } },
    );
    expect(await sendInviteAction(form({ organization_id: ORG, email: "x" }))).toEqual({
      error: "Enter a valid email.",
    });
  });

  it.each([
    ["COMPANY_LOGIN_UNAVAILABLE", "This company already has a login."],
    ["EMAIL_NOT_CONFIGURED", "Email isn't connected, so the invite wasn't sent."],
  ])("explains an invite refused with %s", async (code, words) => {
    mocks.post.mockRejectedValueOnce(refused(409, code));
    expect((await sendInviteAction(form({ organization_id: ORG, email: "a@b.ng" }))).error).toBe(
      words,
    );
  });

  it("saves only the fields the dialog showed", async () => {
    expect(
      await editCompanyAction(
        form({
          organization_id: ORG,
          billing_email: " pay@lagoon.ng ",
          billing_contact_name: "",
          address_country_code: "ng",
        }),
      ),
    ).toEqual({ done: "Details saved" });
    expect(mocks.patch).toHaveBeenCalledWith(
      "/api/v1/admin/advertiser-organizations/{organization_id}/company",
      {
        params: { path: { organization_id: ORG } },
        body: {
          billing_email: "pay@lagoon.ng",
          billing_contact_name: null,
          address_country_code: "NG",
        },
      },
    );
  });

  it("checks the fields in plain words", async () => {
    expect(await editCompanyAction(form({ organization_id: ORG, name: " " }))).toEqual({
      error: "Enter the company name.",
    });
    expect(await editCompanyAction(form({ organization_id: ORG, billing_email: "nope" }))).toEqual({
      error: "Enter a valid billing email.",
    });
    expect(
      await editCompanyAction(form({ organization_id: ORG, address_country_code: "NGA" })),
    ).toEqual({
      error: "Keep the country code under 2 characters.",
    });
    expect(await editCompanyAction(form({ organization_id: "x", name: "A" }))).toEqual({
      error: STALE,
    });
    expect(await editCompanyAction(form({ organization_id: ORG }))).toEqual({ error: STALE });
  });

  it("names the department that owns a refused field", async () => {
    mocks.patch.mockRejectedValueOnce(
      new ApiError(403, {
        code: "FORBIDDEN_DEPARTMENT",
        message: "raw",
        details: { departments: ["customer_service"] },
      }),
    );
    expect((await editCompanyAction(form({ organization_id: ORG, name: "A" }))).error).toBe(
      "This belongs to Customer Service.",
    );
  });

  it("suspends and restores the company and its login", async () => {
    expect(await companyStatusAction(form({ organization_id: ORG, status: "suspended" }))).toEqual({
      done: "Company suspended",
    });
    expect(mocks.patch).toHaveBeenCalledWith(
      "/api/v1/admin/advertiser-organizations/{organization_id}/company",
      { params: { path: { organization_id: ORG } }, body: { status: "suspended" } },
    );
    expect(await companyStatusAction(form({ organization_id: ORG, status: "active" }))).toEqual({
      done: "Company restored",
    });
    expect(await companyStatusAction(form({ organization_id: ORG, status: "gone" }))).toEqual({
      error: STALE,
    });
    expect(
      await loginStatusAction(form({ organization_id: ORG, user_id: USER, status: "suspended" })),
    ).toEqual({ done: "Login suspended" });
    expect(mocks.patch).toHaveBeenLastCalledWith("/api/v1/admin/users/{user_id}", {
      params: { path: { user_id: USER } },
      body: { status: "suspended" },
    });
    expect(
      await loginStatusAction(form({ organization_id: ORG, user_id: USER, status: "active" })),
    ).toEqual({ done: "Login restored" });
    expect(await loginStatusAction(form({ organization_id: ORG, status: "active" }))).toEqual({
      error: STALE,
    });
    mocks.patch.mockRejectedValueOnce(new Error("offline"));
    expect(
      (await companyStatusAction(form({ organization_id: ORG, status: "active" }))).error,
    ).toBe("We couldn't confirm this was saved. Refresh the page to check before trying again.");
    mocks.patch.mockRejectedValueOnce(new Error("offline"));
    expect(
      (await loginStatusAction(form({ organization_id: ORG, user_id: USER, status: "active" })))
        .error,
    ).toBe("We couldn't confirm this was saved. Refresh the page to check before trying again.");
  });

  it("says when an invite, a close or an edit couldn't reach the server", async () => {
    mocks.post.mockRejectedValue(new Error("offline"));
    mocks.patch.mockRejectedValue(new Error("offline"));
    const offline =
      "We couldn't confirm this was saved. Refresh the page to check before trying again.";
    expect((await sendInviteAction(form({ organization_id: ORG, email: "a@b.ng" }))).error).toBe(
      offline,
    );
    expect((await closeEnquiryAction(form({ enquiry_id: ENQ, reason: "Spam" }))).error).toBe(
      offline,
    );
    expect((await editCompanyAction(form({ organization_id: ORG, name: "A" }))).error).toBe(
      offline,
    );
    expect(
      (await addFromEnquiryAction(form({ enquiry_id: ENQ, company: "L", email: "a@b.ng" }))).error,
    ).toBe(offline);
  });
});
