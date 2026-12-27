import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  get: vi.fn(),
  createLoginClient: vi.fn(() => ({ POST: vi.fn() })),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "x-client-ip": "203.0.113.4" })),
}));
vi.mock("@/lib/env", () => ({
  env: () => ({ LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER: true }),
}));

vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ POST: mocks.post, GET: mocks.get }),
  createLoginApiClient: mocks.createLoginClient,
}));

import { requestDriverOnboardingAccessAction, submitDriverApplicationAction } from "./actions";

describe("driver application actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createLoginClient.mockReturnValue({ POST: mocks.post });
  });

  it("sends the joining code, and says when the link has stopped working", async () => {
    const form = new FormData();
    for (const [name, value] of Object.entries({
      email: "driver@example.com",
      full_name: "Driver Name",
      phone: "",
      usual_areas: "jabi",
      country_code: "NG",
      fleet_code: "c0de",
    }))
      form.set(name, value);
    mocks.post.mockResolvedValueOnce({ data: { status: "pending" } });
    await expect(submitDriverApplicationAction({}, form)).resolves.toMatchObject({
      sentTo: "driver@example.com",
    });
    expect(mocks.post.mock.calls[0]![1].body.fleet_code).toBe("c0de");
    mocks.post.mockRejectedValueOnce(
      new ApiError(404, { code: "FLEET_LINK_INVALID", message: "raw" }),
    );
    const state = await submitDriverApplicationAction({}, form);
    expect(state.error).toMatch(/^This joining link doesn't work\. Check it with the fleet,/);
  });

  it("submits allowlisted fields without returning the private application reference", async () => {
    mocks.post.mockResolvedValue({
      data: {
        status: "pending",
        message: "Application received for review.",
        application_reference: "reference-secret",
      },
    });
    const form = new FormData();
    form.set("email", " Driver@Example.com ");
    form.set("full_name", " Driver Name ");
    form.set("phone", "+2348000000000");
    form.append("usual_areas", "wuse_ii");
    form.append("usual_areas", "jabi");
    form.set("country_code", "ng");

    await expect(submitDriverApplicationAction({}, form)).resolves.toEqual({
      sentTo: "driver@example.com",
      // For sending again when only the address was wrong.
      values: {
        full_name: " Driver Name ",
        email: "",
        phone: "+2348000000000",
        usual_areas: ["wuse_ii", "jabi"],
      },
    });
    // The edge's visitor address is passed on, so the sign-up limit is per visitor.
    expect(mocks.createLoginClient).toHaveBeenCalledWith("203.0.113.4");
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/auth/register-driver", {
      body: {
        email: "driver@example.com",
        full_name: "Driver Name",
        phone: "+2348000000000",
        usual_areas: ["wuse_ii", "jabi"],
        country_code: "NG",
      },
    });
  });

  it("keeps refused responses generic", async () => {
    mocks.post.mockRejectedValue(new ApiError(429, { code: "RATE_LIMITED", message: "hidden" }));
    const form = new FormData();
    form.set("email", "driver@example.com");
    form.set("full_name", "Driver Name");
    form.set("usual_areas", "jabi");

    await expect(submitDriverApplicationAction({}, form)).resolves.toEqual({
      error: "We couldn't send your application right now. Try again later.",
      values: {
        email: "driver@example.com",
        full_name: "Driver Name",
        phone: "",
        usual_areas: ["jabi"],
      },
    });
  });

  it("keeps typed contact details after a validation error and never echoes ID or bank values", async () => {
    const form = new FormData();
    form.set("email", "not-an-email");
    form.set("full_name", "Ada Driver");
    form.set("phone", "+2348000000000");
    form.set("usual_areas", "garki_ii");
    form.set("nin", "12345678901");
    form.set("account_number", "0123456789");
    const result = await submitDriverApplicationAction({}, form);
    expect(result.fieldErrors?.email).toBeTruthy();
    expect(result.values).toEqual({
      email: "not-an-email",
      full_name: "Ada Driver",
      phone: "+2348000000000",
      usual_areas: ["garki_ii"],
    });
    expect(JSON.stringify(result)).not.toContain("12345678901");
    expect(JSON.stringify(result)).not.toContain("0123456789");
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each([null, "", "Wuse II", "lagos"])(
    "refuses no area or an unknown one before calling the API: %s",
    async (area) => {
      const form = new FormData();
      form.set("email", "driver@example.com");
      form.set("full_name", "Driver Name");
      if (area !== null) form.set("usual_areas", area);
      const result = await submitDriverApplicationAction({}, form);
      expect(result.fieldErrors?.usual_areas).toBeTruthy();
      expect(result.values?.usual_areas).toEqual([]);
      expect(mocks.post).not.toHaveBeenCalled();
    },
  );

  it("requests renewed onboarding access without confirming an application exists", async () => {
    mocks.post.mockResolvedValue({ data: { message: "private provider detail" } });
    const form = new FormData();
    form.set("email", " Driver@Example.com ");

    await expect(requestDriverOnboardingAccessAction({}, form)).resolves.toEqual({
      done: "If your application is still open, we've emailed you a link to continue.",
      email: "driver@example.com",
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/auth/driver-onboarding-access/request", {
      body: { email: "driver@example.com" },
    });
    expect(mocks.createLoginClient).toHaveBeenCalledWith("203.0.113.4");
  });

  it("does not expose renewal rate-limit, recipient, or provider details", async () => {
    mocks.post.mockRejectedValue(
      new ApiError(429, {
        code: "DRIVER_ONBOARDING_ACCESS_RATE_LIMITED",
        message: "recipient mailbox and provider detail",
      }),
    );
    const form = new FormData();
    form.set("email", "driver@example.com");

    const result = await requestDriverOnboardingAccessAction({}, form);

    expect(result).toEqual({
      error: "We couldn't send a new link right now. Try again in a few minutes.",
      email: "driver@example.com",
    });
    expect(JSON.stringify(result)).not.toContain("mailbox");
    expect(JSON.stringify(result)).not.toContain("provider");
  });

  it("puts a mistyped address for a new link under its field, and sends nothing", async () => {
    const form = new FormData();
    form.set("email", "not-an-email");
    await expect(requestDriverOnboardingAccessAction({}, form)).resolves.toEqual({
      emailError: "Enter a valid email address.",
      email: "not-an-email",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each([
    { code: "INVALID_PHONE_NUMBER", message: "raw" },
    {
      code: "VALIDATION_ERROR",
      message: "raw",
      details: { errors: [{ loc: ["body", "phone"], msg: "raw" }] },
    },
  ])("says a refused phone number under the phone: $code", async (refusal) => {
    mocks.post.mockRejectedValue(new ApiError(422, refusal));
    const form = new FormData();
    form.set("email", "driver@example.com");
    form.set("full_name", "Driver Name");
    form.set("phone", "080");
    form.set("usual_areas", "jabi");
    const state = await submitDriverApplicationAction({}, form);
    expect(state.fieldErrors).toEqual({
      phone: "Enter your number with the country code, for example +234 803 456 7890.",
    });
    expect(state.error).toBeUndefined();
    expect(state.values?.phone).toBe("080");
  });

  it("keeps another refused field a general problem", async () => {
    mocks.post.mockRejectedValue(
      new ApiError(422, {
        code: "VALIDATION_ERROR",
        message: "raw",
        details: { errors: [{ loc: ["body", "full_name"], msg: "raw" }] },
      }),
    );
    const form = new FormData();
    form.set("email", "driver@example.com");
    form.set("full_name", "Driver Name");
    form.set("usual_areas", "jabi");
    const state = await submitDriverApplicationAction({}, form);
    expect(state.fieldErrors).toBeUndefined();
    expect(state.error).toBe("We couldn't send your application right now. Try again later.");
  });
});

it("refuses both application entry points with fixed text when email is off", async () => {
  mocks.createLoginClient.mockReturnValue({ POST: mocks.post });
  mocks.post.mockRejectedValue(
    new ApiError(503, { code: "EMAIL_NOT_CONFIGURED", message: "untrusted" }),
  );
  const form = new FormData();
  form.set("email", "driver@example.test");
  form.set("full_name", "Driver");
  form.set("usual_areas", "garki_ii");
  expect((await submitDriverApplicationAction({}, form)).error).toBe(
    "Driver applications aren't available right now. Contact Terrax Media.",
  );
  expect((await requestDriverOnboardingAccessAction({}, form)).error).toBe(
    "Application links aren't available right now. Contact Terrax Media.",
  );
});
