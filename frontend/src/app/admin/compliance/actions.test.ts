import { ApiError } from "@/lib/api/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ post: vi.fn(), revalidatePath: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));

import {
  decideArtworkAction,
  decideCarAction,
  decideInstallationAction,
  decidePersonAction,
  decideTripAction,
  recordSpotCheckAction,
  revealEvidence,
} from "./actions";

const DRIVER = "00000000-0000-4000-8000-000000000001";
const SUBMISSION = "00000000-0000-4000-8000-000000000002";
const REQUEST = "00000000-0000-4000-8000-000000000003";
const VEHICLE = "00000000-0000-4000-8000-000000000004";
const FLAG = "00000000-0000-4000-8000-000000000005";

function form(values: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values))
    for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
  return data;
}

const person = (extra: Record<string, string | string[]>) =>
  form({
    driver_id: DRIVER,
    submission_id: SUBMISSION,
    client_request_id: REQUEST,
    kinds: "driver_license,driver_photo",
    name: "Ada Obi",
    bank: "sent",
    ...extra,
  });

const car = (extra: Record<string, string | string[]>) =>
  form({
    driver_id: DRIVER,
    vehicle_id: VEHICLE,
    submission_id: SUBMISSION,
    client_request_id: REQUEST,
    kinds: "registration,insurance",
    plate: "ABC-123",
    ...extra,
  });

const PERSON_PATH = "/api/v1/admin/drivers/{driver_profile_id}/documents/person-payee-decision";
const CAR_PATH =
  "/api/v1/admin/drivers/{driver_profile_id}/vehicles/{vehicle_id}/submissions/{submission_id}/decision";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.post.mockResolvedValue({ data: {} });
});

describe("person review", () => {
  it("approves the person with every document accepted and its expiry", async () => {
    expect(
      await decidePersonAction(person({ intent: "approve", expires_driver_license: "2029-03-14" })),
    ).toEqual({ done: "Ada Obi approved" });
    expect(mocks.post).toHaveBeenCalledWith(PERSON_PATH, {
      params: { path: { driver_profile_id: DRIVER } },
      body: {
        client_request_id: REQUEST,
        submission_id: SUBMISSION,
        decision: "approved",
        reason_code: "complete_current_evidence",
        identity_match_confirmed: true,
        bank_account_match_confirmed: true,
        documents_readable_confirmed: true,
        document_reviews: {
          driver_license: { status: "accepted", expires_on: "2029-03-14" },
          driver_photo: { status: "accepted", expires_on: null },
        },
      },
    });
  });

  it("asks for a new NIN with identity_mismatch and every document accepted", async () => {
    await decidePersonAction(person({ intent: "changes", item: "nin" }));
    expect(mocks.post.mock.calls[0]![1].body).toMatchObject({
      decision: "rejected",
      reason_code: "identity_mismatch",
      identity_match_confirmed: false,
      document_reviews: {
        driver_license: { status: "accepted" },
        driver_photo: { status: "accepted" },
      },
    });
  });

  it("asks for new bank details with bank_account_mismatch", async () => {
    await decidePersonAction(person({ intent: "changes", item: "bank" }));
    expect(mocks.post.mock.calls[0]![1].body.reason_code).toBe("bank_account_mismatch");
  });

  it("sends no bank match for a driver whose fleet is paid", async () => {
    for (const intent of ["approve", "changes"])
      await decidePersonAction(person({ intent, bank: "none", item: "nin" }));
    for (const [, { body }] of mocks.post.mock.calls)
      expect(body.bank_account_match_confirmed).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(2);
  });

  it("marks only the chosen documents with the chosen reason", async () => {
    await decidePersonAction(
      person({ intent: "changes", item: "driver_photo", reason: "unreadable_evidence" }),
    );
    expect(mocks.post.mock.calls[0]![1].body).toMatchObject({
      reason_code: "unreadable_evidence",
      document_reviews: {
        driver_license: { status: "accepted" },
        driver_photo: { status: "rejected", reason_code: "unreadable_evidence" },
      },
    });
  });

  it.each([
    [{ intent: "changes" }, "Choose what needs changing."],
    [
      { intent: "changes", item: ["nin", "bank"] },
      "Ask for a new NIN or new bank details, one at a time.",
    ],
    [{ intent: "changes", item: "driver_photo" }, "Choose a reason."],
  ])("refuses an incomplete request without writing (%o)", async (values, error) => {
    expect(await decidePersonAction(person(values))).toEqual({ error });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("says plainly when Finance has not checked the bank yet", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(409, { code: "PERSON_PAYEE_BANK_ACCOUNT_UNVERIFIED", message: "x" }),
    );
    expect(await decidePersonAction(person({ intent: "approve" }))).toEqual({
      error: "Waiting for Finance's bank check.",
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("car review", () => {
  it("approves one car with document expiries and no validity period", async () => {
    expect(
      await decideCarAction(
        car({
          intent: "approve",
          expires_registration: "2027-01-31",
          expires_insurance: "2026-12-31",
        }),
      ),
    ).toEqual({ done: "ABC-123 approved" });
    const [path, init] = mocks.post.mock.calls[0]!;
    expect(path).toBe(CAR_PATH);
    expect(init.params.path).toEqual({
      driver_profile_id: DRIVER,
      vehicle_id: VEHICLE,
      submission_id: SUBMISSION,
    });
    expect(init.body).not.toHaveProperty("valid_until");
    expect(init.body.document_reviews).toEqual({
      registration: { status: "accepted", expires_on: "2027-01-31" },
      insurance: { status: "accepted", expires_on: "2026-12-31" },
    });
  });

  it("needs a reason to ask for changes", async () => {
    expect(await decideCarAction(car({ intent: "changes", item: "insurance" }))).toEqual({
      error: "Choose a reason.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("refuses a second decision on the same car as stale", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(409, { code: "VEHICLE_ALREADY_DECIDED", message: "x" }),
    );
    expect(await decideCarAction(car({ intent: "approve" }))).toEqual({
      error: "This changed since you opened it. Reload the page.",
    });
  });
});

describe("installation review", () => {
  const install = form({ id: SUBMISSION, intent: "approve", name: "Ada Obi" });

  it("says the job started only when the server started it", async () => {
    mocks.post.mockResolvedValueOnce({
      data: { activation: { ready: true, message: "", assignment_id: DRIVER } },
    });
    expect(await decideInstallationAction(install)).toEqual({
      done: "Installation approved · job started",
    });
  });

  it("shows the blocker when the job did not start", async () => {
    mocks.post.mockResolvedValueOnce({
      data: {
        activation: {
          ready: false,
          blocker_code: "ASSIGNMENT_FUNDING_REQUIRED",
          message: "",
          assignment_id: DRIVER,
        },
      },
    });
    expect(await decideInstallationAction(install)).toEqual({
      done: "Installation approved · job not started. Driver pay limit too low. Finance raises it on the Money tab",
    });
  });

  it("never shows the server's technical wording for a job that cannot start", async () => {
    mocks.post.mockResolvedValueOnce({
      data: {
        activation: {
          ready: false,
          blocker_code: "INVALID_ASSIGNMENT_TRANSITION",
          message: "Only accepted or active assignments can be activated",
          assignment_id: DRIVER,
        },
      },
    });
    expect(await decideInstallationAction(install)).toEqual({
      done: "Installation approved · job not started. Job no longer accepted",
    });
  });
});

it.each([
  ["JOB_NOT_OPEN", "This job is no longer open, so these photos need no decision."],
  ["CAMPAIGN_CANCELLED", "This campaign was cancelled."],
  ["CAMPAIGN_FINISHED", "This campaign has ended."],
])("refuses a photo decision with %s in plain words", async (code, error) => {
  mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "raw" }));
  expect(
    await decideInstallationAction(form({ id: SUBMISSION, intent: "approve", name: "Ada Obi" })),
  ).toEqual({ error });
});

describe("trip review", () => {
  it.each([
    ["clear", "dismissed", "Trip cleared"],
    ["confirm", "confirmed", "Problem confirmed"],
  ])("%s sends the trimmed decision note", async (intent, outcome, done) => {
    expect(
      await decideTripAction(form({ flag_id: FLAG, intent, note: "  Checked the route.  " })),
    ).toEqual({ done });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/fraud-flags/{flag_id}/review/resolve", {
      params: { path: { flag_id: FLAG } },
      body: { outcome, note: "Checked the route." },
    });
  });

  it("needs a decision note", async () => {
    expect(await decideTripAction(form({ flag_id: FLAG, intent: "clear", note: "  " }))).toEqual({
      error: "Write the decision note.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("records an in-person check with its stable request id", async () => {
    expect(
      await recordSpotCheckAction(
        form({
          assignment_id: DRIVER,
          trip_session_id: SUBMISSION,
          client_request_id: REQUEST,
          outcome: "failed",
          note: " Wrap torn. ",
        }),
      ),
    ).toEqual({ done: "Check failed" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/evidence-verifications/physical-spot-checks",
      {
        body: {
          assignment_id: DRIVER,
          trip_session_id: SUBMISSION,
          client_request_id: REQUEST,
          outcome: "failed",
          note: "Wrap torn.",
        },
      },
    );
  });
});

describe("refusals", () => {
  const refuse = (code: string) =>
    mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "Internal detail" }));
  const stale = "This changed since you opened it. Reload the page.";

  it.each([
    ["DOCUMENT_REVIEW_INCOMPLETE", stale],
    ["KYC_DOCUMENT_NOT_CLEARED", "A document hasn't passed its safety check. Ask for a new copy."],
  ])("words %s on a person", async (code, error) => {
    refuse(code);
    expect(await decidePersonAction(person({ intent: "approve" }))).toEqual({ error });
  });

  it.each([
    ["VEHICLE_DOCUMENT_EXPIRY_REQUIRED", "Enter an expiry date that has not passed."],
    ["VEHICLE_APPROVAL_FACTS_REQUIRED", "Enter an expiry date that has not passed."],
    ["VEHICLE_YEAR_NOT_ACCEPTED", "Cardvert accepts cars from 2010 or newer."],
  ])("words %s on a car", async (code, error) => {
    refuse(code);
    expect(await decideCarAction(car({ intent: "approve" }))).toEqual({ error });
  });

  it.each([
    ["CAMPAIGN_CANCELLED", "This campaign was cancelled."],
    ["CAMPAIGN_FINISHED", "This campaign has ended."],
    ["CREATIVE_REVIEW_STATE_CONFLICT", stale],
  ])("words %s on artwork", async (code, error) => {
    refuse(code);
    expect(
      await decideArtworkAction(form({ id: SUBMISSION, intent: "approve", name: "Poster" })),
    ).toEqual({ error });
  });

  it("words a document that can't be opened on that document alone", async () => {
    refuse("FILE_ACCESS_PURPOSE_FORBIDDEN");
    mocks.post.mockResolvedValueOnce({ data: { url: "https://files/2" } });
    const read = await revealEvidence({
      purpose: "vehicle_approval",
      submissionId: SUBMISSION,
      withNin: false,
      files: [
        { kind: "registration", fileId: FLAG },
        { kind: "insurance", fileId: VEHICLE },
      ],
    });
    expect(read.files).toEqual({
      registration: { error: "This file can't be opened here. Ask for a new copy." },
      insurance: { url: "https://files/2" },
    });
  });
});
