import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn(), client: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-client-ip": "203.0.113.4" }),
}));
vi.mock("@/lib/env", () => ({
  env: () => ({ LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER: true }),
}));
vi.mock("@/lib/api/client", () => ({ createLoginApiClient: mocks.client }));

import { registerCompanyAction } from "./actions";

const typed = {
  company_name: " Sunrise Foods ",
  contact_name: "Ada Obi",
  email: " Ada@Sunrise.example ",
  phone: "+2348012345678",
};
function form(change: Partial<typeof typed> = {}) {
  const data = new FormData();
  for (const [name, value] of Object.entries({ ...typed, ...change })) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.post.mockReset();
  mocks.client.mockReset().mockReturnValue({ POST: mocks.post });
});

it("sends the four details with the visitor's address and gives one fixed answer", async () => {
  mocks.post.mockResolvedValue({ data: { message: "server words" } });
  expect(await registerCompanyAction("advertiser", {}, form())).toEqual({
    sentTo: "ada@sunrise.example",
    values: { ...typed, email: "" },
  });
  expect(mocks.client).toHaveBeenCalledWith("203.0.113.4");
  expect(mocks.post).toHaveBeenCalledWith("/api/v1/auth/register-advertiser", {
    body: { ...typed, company_name: "Sunrise Foods", email: "ada@sunrise.example" },
  });
});

it("sends a fleet to its own route, with the same answer", async () => {
  mocks.post.mockResolvedValue({ data: { message: "server words" } });
  expect(await registerCompanyAction("fleet", {}, form())).toEqual({
    sentTo: "ada@sunrise.example",
    values: { ...typed, email: "" },
  });
  expect(mocks.post.mock.calls[0]![0]).toBe("/api/v1/auth/register-fleet");
});

it("asks for every missing detail and keeps what was typed", async () => {
  const state = await registerCompanyAction(
    "advertiser",
    {},
    form({ company_name: " ", contact_name: "", email: "nope", phone: "" }),
  );
  expect(state.fieldErrors).toEqual({
    company_name: "Enter your company name.",
    contact_name: "Enter your name.",
    email: "Enter a valid email address.",
    phone: "Enter a phone number we can call.",
  });
  expect(state.values?.email).toBe("nope");
  expect(mocks.post).not.toHaveBeenCalled();
});

it.each(["12", "call me", "0803", "+234 803 call"])("refuses the phone %s", async (phone) => {
  const state = await registerCompanyAction("advertiser", {}, form({ phone }));
  expect(state.fieldErrors?.phone).toBe("Enter a phone number we can call.");
  expect(mocks.post).not.toHaveBeenCalled();
});

it.each(["0803 123 4567", "+234 (0)803-123-4567"])("accepts the phone %s", async (phone) => {
  mocks.post.mockResolvedValue({ data: {} });
  expect(await registerCompanyAction("advertiser", {}, form({ phone }))).toHaveProperty("sentTo");
});

it.each([
  ["EMAIL_NOT_CONFIGURED", 503, "Registration isn't available right now. Contact Terrax Media."],
  ["RATE_LIMITED", 429, "Too many attempts. Try again in an hour."],
  ["RATE_LIMIT_UNAVAILABLE", 503, "We couldn't send your registration. Try again later."],
])("explains %s in plain words and keeps the form", async (code, status, words) => {
  mocks.post.mockRejectedValue(new ApiError(status, { code, message: "internal" }));
  const state = await registerCompanyAction("advertiser", {}, form());
  expect(state.error).toBe(words);
  expect(state.values?.phone).toBe(typed.phone);
});

it("refuses a request that holds none of the form's fields", async () => {
  const state = await registerCompanyAction("advertiser", {}, new FormData());
  expect(Object.keys(state.fieldErrors ?? {})).toEqual([
    "company_name",
    "contact_name",
    "email",
    "phone",
  ]);
  expect(mocks.post).not.toHaveBeenCalled();
});
