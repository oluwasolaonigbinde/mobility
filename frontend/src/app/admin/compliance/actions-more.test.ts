import { ApiError } from "@/lib/api/errors";
import { bankDisplayName } from "@/lib/driver/bank-name";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ post: vi.fn(), revalidatePath: vi.fn() }));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));

import {
  artworkFileAction,
  decideArtworkAction,
  decideCarAction,
  decideInstallationAction,
  decidePersonAction,
  decideTripAction,
  recordSpotCheckAction,
  revealEvidence,
} from "./actions";

const ID = "00000000-0000-4000-8000-000000000001";
const SUBMISSION = "00000000-0000-4000-8000-000000000002";
const REQUEST = "00000000-0000-4000-8000-000000000003";
const BANK = "00000000-0000-4000-8000-000000000004";
const FILE = "00000000-0000-4000-8000-000000000005";
const STALE = "This changed since you opened it. Reload the page.";
const UNREACHABLE = "Couldn't reach the server. Try again.";
const UNCONFIRMED =
  "We couldn't confirm this was saved. Refresh the page to check before trying again.";

function form(values: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values))
    for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
  return data;
}

const refuse = (code: string) =>
  mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "Internal detail" }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.post.mockResolvedValue({ data: {} });
});

describe("Show", () => {
  const person = {
    purpose: "person_payee_approval" as const,
    submissionId: SUBMISSION,
    bankVersionId: BANK,
    withNin: true,
    files: [{ kind: "driver_license", fileId: FILE }],
  };

  it("reads the NIN, the bank account and each file, each for this approval", async () => {
    mocks.post.mockImplementation(async (path: string) => {
      if (path.endsWith("/nin/reveal")) return { data: { nin: "12345678901" } };
      if (path.endsWith("/reveal"))
        return {
          data: { account_name: "Ada Obi", bank_code: "058", account_number: "0123456789" },
        };
      return { data: { url: "https://files/1" } };
    });
    expect(await revealEvidence(person)).toEqual({
      nin: { value: "12345678901" },
      bank: { name: "Ada Obi", bank: bankDisplayName("058"), number: "0123456789" },
      files: { driver_license: { url: "https://files/1" } },
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/files/{file_id}/download", {
      params: { path: { file_id: FILE } },
      body: { purpose: "kyc_review", reason: `person_payee_approval:${SUBMISSION}` },
    });
  });

  it("words each failed read on its own line and keeps the rest", async () => {
    mocks.post.mockImplementation(async (path: string) => {
      if (path.endsWith("/nin/reveal"))
        throw new ApiError(409, { code: "KYC_DECRYPTION_FAILED", message: "x" });
      if (path.endsWith("/reveal")) throw new Error("offline");
      return { data: {} };
    });
    expect(await revealEvidence(person)).toEqual({
      nin: { error: "These details can't be read. Ask for new ones." },
      bank: { error: UNREACHABLE },
      files: { driver_license: { error: "Couldn't load" } },
    });
  });

  it("says Couldn't load when a read answers with nothing", async () => {
    mocks.post.mockResolvedValue({ data: undefined });
    expect(await revealEvidence(person)).toEqual({
      nin: { error: "Couldn't load" },
      bank: { error: "Couldn't load" },
      files: { driver_license: { error: "Couldn't load" } },
    });
  });

  it("reads nothing for a request it cannot trust", async () => {
    expect(await revealEvidence({ ...person, submissionId: "nope" })).toEqual({
      files: {},
      error: STALE,
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

it.each([
  ["person", () => decidePersonAction(form({ intent: "approve" }))],
  ["car", () => decideCarAction(form({ intent: "approve" }))],
  ["trip", () => decideTripAction(form({ flag_id: "nope", intent: "clear", note: "x" }))],
  ["artwork", () => decideArtworkAction(form({ id: "nope", intent: "approve", name: "x" }))],
])("refuses a %s decision built from a stale form without writing", async (_, act) => {
  // Never the form checker's own wording ("Invalid UUID").
  expect(await act()).toEqual({ error: STALE });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("says the server could not be reached when a person decision fails in transit", async () => {
  mocks.post.mockRejectedValueOnce(new Error("offline"));
  expect(
    await decidePersonAction(
      form({
        driver_id: ID,
        submission_id: SUBMISSION,
        client_request_id: REQUEST,
        intent: "approve",
        kinds: "",
        name: "Ada Obi",
        bank: "sent",
      }),
    ),
  ).toEqual({ error: UNCONFIRMED });
});

it("asks for changes to the chosen car documents with the chosen reason", async () => {
  expect(
    await decideCarAction(
      form({
        driver_id: ID,
        vehicle_id: BANK,
        submission_id: SUBMISSION,
        client_request_id: REQUEST,
        intent: "changes",
        kinds: "registration,insurance",
        plate: "ABC-123",
        item: "insurance",
        reason: "owner_mismatch",
      }),
    ),
  ).toEqual({ done: "Changes asked for ABC-123" });
  expect(mocks.post.mock.calls[0]![1].body).toMatchObject({
    decision: "rejected",
    reason_code: "owner_mismatch",
    owner_match_confirmed: false,
    document_reviews: {
      registration: { status: "accepted" },
      insurance: { status: "rejected", reason_code: "owner_mismatch" },
    },
  });
  expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/cars");
});

describe("artwork", () => {
  it("approves artwork by name", async () => {
    expect(await decideArtworkAction(form({ id: ID, intent: "approve", name: "Poster" }))).toEqual({
      done: "Poster approved",
    });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/creatives/{creative_id}/approve", {
      params: { path: { creative_id: ID } },
    });
  });

  it("sends what needs to change, and needs it said", async () => {
    expect(
      await decideArtworkAction(
        form({ id: ID, intent: "changes", name: "Poster", reason: " Logo too small " }),
      ),
    ).toEqual({ done: "Changes asked for Poster" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/creatives/{creative_id}/reject", {
      params: { path: { creative_id: ID } },
      body: { reason: "Logo too small" },
    });
    mocks.post.mockClear();
    expect(
      await decideArtworkAction(form({ id: ID, intent: "changes", name: "Poster", reason: " " })),
    ).toEqual({ error: "Say what needs to change." });
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe("installation photos", () => {
  it("asks the driver for new photos with the reason", async () => {
    expect(
      await decideInstallationAction(
        form({ id: ID, intent: "changes", name: "Ada Obi", reason: "Blurry" }),
      ),
    ).toEqual({ done: "Changes asked of Ada Obi" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/installation-evidence/{submission_id}/reject",
      { params: { path: { submission_id: ID } }, body: { reason: "Blurry" } },
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/operations");
  });

  it.each([
    ["INSTALLATION_EVIDENCE_REJECTION_REASON_REQUIRED", "Say what needs to change."],
    ["INSTALLATION_EVIDENCE_FILE_INVALID", "A photo can't be used. Ask for new photos."],
    ["INSTALLATION_EVIDENCE_ALREADY_REVIEWED", STALE],
  ])("words %s", async (code, error) => {
    refuse(code);
    expect(
      await decideInstallationAction(
        form({ id: ID, intent: "changes", name: "Ada Obi", reason: "Blurry" }),
      ),
    ).toEqual({ error });
  });

  it("refuses a stale form and needs a reason", async () => {
    expect((await decideInstallationAction(form({ id: "nope", intent: "approve" }))).error).toBe(
      STALE,
    );
    expect(
      await decideInstallationAction(form({ id: ID, intent: "changes", name: "x", reason: "" })),
    ).toEqual({ error: "Say what needs to change." });
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

it("words a failed trip decision and a passed in-person check", async () => {
  refuse("SOMETHING_NEW");
  const trip = await decideTripAction(form({ flag_id: ID, intent: "confirm", note: "Seen" }));
  expect(trip.error).toBeTruthy();
  expect(trip.error).not.toContain("Internal detail");
  expect(
    await recordSpotCheckAction(
      form({
        assignment_id: ID,
        trip_session_id: SUBMISSION,
        client_request_id: REQUEST,
        outcome: "passed",
        note: "Fitted",
      }),
    ),
  ).toEqual({ done: "Check passed" });
});

describe("in-person check refusals", () => {
  const check = (extra: Record<string, string> = {}) =>
    form({
      assignment_id: ID,
      trip_session_id: SUBMISSION,
      client_request_id: REQUEST,
      outcome: "passed",
      note: "Fitted",
      ...extra,
    });

  it("needs a note and a result", async () => {
    expect(await recordSpotCheckAction(check({ note: " " }))).toEqual({
      error: "Write what was seen.",
    });
    expect(await recordSpotCheckAction(check({ outcome: "" }))).toEqual({ error: STALE });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("says the server could not be reached", async () => {
    mocks.post.mockRejectedValueOnce(new Error("offline"));
    expect(await recordSpotCheckAction(check())).toEqual({ error: UNCONFIRMED });
  });
});

describe("artwork files", () => {
  it.each([
    ["artwork", "Artwork review"],
    ["installation", "Installation review"],
  ] as const)("signs a %s file for this review only", async (use, reason) => {
    mocks.post.mockResolvedValueOnce({ data: { url: "https://files/a" } });
    expect(await artworkFileAction({ fileId: FILE, use })).toEqual({ url: "https://files/a" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/files/{file_id}/download", {
      params: { path: { file_id: FILE } },
      body: { purpose: "creative_review", reason },
    });
  });

  it("says Couldn't load for a bad id or an answer without an address", async () => {
    expect(await artworkFileAction({ fileId: "nope", use: "artwork" })).toEqual({
      error: "Couldn't load",
    });
    expect(await artworkFileAction({ fileId: FILE, use: "artwork" })).toEqual({
      error: "Couldn't load",
    });
  });

  it("words a file that has not passed its safety check", async () => {
    refuse("CREATIVE_FILE_NOT_CLEARED");
    expect(await artworkFileAction({ fileId: FILE, use: "artwork" })).toEqual({
      error: "This file hasn't passed its safety check.",
    });
  });
});
