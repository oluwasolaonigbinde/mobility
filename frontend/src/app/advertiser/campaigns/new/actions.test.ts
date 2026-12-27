import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  redirect: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: mocks.redirect,
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));

import { createCampaignAction } from "./actions";

const CAMPAIGN_ID = "00000000-0000-4000-8000-00000000000a";
const REQUEST_ID = "00000000-0000-4000-8000-00000000000b";

describe("createCampaignAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.post.mockResolvedValue({ data: { id: CAMPAIGN_ID } });
  });
  it("saves the draft for the Areas step without attaching designs or submitting review", async () => {
    const result = await createCampaignAction(
      {
        basics: {
          name: "Area first",
          description: "",
          start_at: "",
          end_at: "",
          budget_amount: "100000.00",
          daily_budget_amount: "",
        },
        creatives: [],
      },
      undefined,
      REQUEST_ID,
      true,
    );
    expect(result).toEqual({ createdCampaignId: CAMPAIGN_ID });
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post.mock.calls[0]![0]).toBe("/api/v1/advertiser/campaigns");
    expect(mocks.post.mock.calls[0]![1].body.status).toBe("draft");
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("always creates campaigns as drafts", async () => {
    await createCampaignAction(
      {
        basics: {
          name: "Draft-only campaign",
          description: "",
          start_at: "",
          end_at: "",
          budget_amount: "",
          daily_budget_amount: "",
        },
        creatives: [],
      },
      undefined,
      REQUEST_ID,
    );

    expect(mocks.post).toHaveBeenCalledWith("/api/v1/advertiser/campaigns", {
      body: {
        client_request_id: REQUEST_ID,
        name: "Draft-only campaign",
        description: null,
        status: "draft",
        start_at: null,
        end_at: null,
        budget_amount: null,
        daily_budget_amount: null,
      },
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/advertiser/campaigns");
    expect(mocks.redirect).toHaveBeenCalledWith(`/advertiser/campaigns/${CAMPAIGN_ID}`);
  });

  it("explains unavailable write access instead of offering an uncertain retry", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(403, {
        code: "ADVERTISER_MEMBERSHIP_WRITE_FORBIDDEN",
        message: "Advertiser organization membership does not allow this write",
      }),
    );

    const state = await createCampaignAction(
      {
        basics: {
          name: "Viewer attempt",
          description: "",
          start_at: "",
          end_at: "",
          budget_amount: "",
          daily_budget_amount: "",
        },
        creatives: [],
      },
      undefined,
      REQUEST_ID,
    );

    expect(state).toEqual({
      error: "Your advertiser access is unavailable. Ask Terrax Media to check your account.",
    });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("binds creatives by managed file id and never sends a browser URL", async () => {
    await createCampaignAction(
      {
        basics: {
          name: "Managed campaign",
          description: "",
          start_at: "",
          end_at: "",
          budget_amount: "",
          daily_budget_amount: "",
        },
        creatives: [
          {
            name: "Wrap",
            creative_type: "image",
            placement: "vehicle_exterior",
            stored_file_id: "00000000-0000-4000-8000-000000000001",
            original_filename: "wrap.png",
          },
        ],
      },
      undefined,
      REQUEST_ID,
    );

    expect(mocks.post).toHaveBeenNthCalledWith(
      2,
      "/api/v1/advertiser/campaigns/{campaign_id}/creatives",
      {
        params: { path: { campaign_id: CAMPAIGN_ID } },
        body: {
          name: "Wrap",
          creative_type: "image",
          placement: "vehicle_exterior",
          stored_file_id: "00000000-0000-4000-8000-000000000001",
          status: "draft",
        },
      },
    );
  });
});

it("retries attachments against the created campaign without creating another", async () => {
  mocks.post.mockReset();
  mocks.post
    .mockResolvedValueOnce({ data: { id: CAMPAIGN_ID } })
    .mockRejectedValueOnce(new Error("lost attachment response"));
  const input = {
    basics: {
      name: "Recover me",
      description: "",
      start_at: "",
      end_at: "",
      budget_amount: "",
      daily_budget_amount: "",
    },
    creatives: [
      {
        name: "Wrap",
        creative_type: "image" as const,
        placement: "vehicle_exterior" as const,
        stored_file_id: "00000000-0000-4000-8000-000000000001",
        original_filename: "wrap.png",
      },
    ],
  };
  const state = await createCampaignAction(input);
  expect(state.createdCampaignId).toBe(CAMPAIGN_ID);
  expect(state.error).toBe(
    `Your draft is saved, but we couldn't confirm that "Wrap" was added. Check the campaign before trying again.`,
  );
  mocks.post.mockResolvedValue({ data: { id: "creative" } });
  await createCampaignAction(input, state.createdCampaignId);
  expect(
    mocks.post.mock.calls.filter(([path]) => path === "/api/v1/advertiser/campaigns"),
  ).toHaveLength(1);
  expect(mocks.post.mock.calls.at(-1)?.[1].params.path.campaign_id).toBe(CAMPAIGN_ID);
});

it("retries an unknown campaign result with the same request authority", async () => {
  mocks.post.mockReset();
  mocks.post.mockRejectedValueOnce(new Error("response lost with internal host detail"));
  const input = {
    basics: {
      name: "Unknown outcome",
      description: "",
      start_at: "",
      end_at: "",
      budget_amount: "500000.19",
      daily_budget_amount: "25000.07",
    },
    creatives: [],
  };

  const unknown = await createCampaignAction(input, undefined, REQUEST_ID);
  expect(unknown.campaignRequestId).toBe(REQUEST_ID);
  expect(unknown.error).not.toContain("internal host detail");

  mocks.post.mockResolvedValueOnce({ data: { id: CAMPAIGN_ID } });
  await createCampaignAction(input, undefined, unknown.campaignRequestId);
  const createBodies = mocks.post.mock.calls.map((call) => call[1].body);
  expect(createBodies).toHaveLength(2);
  expect(createBodies[0].client_request_id).toBe(REQUEST_ID);
  expect(createBodies[1].client_request_id).toBe(REQUEST_ID);
  expect(createBodies[1].budget_amount).toBe("500000.19");
  expect(createBodies[1].daily_budget_amount).toBe("25000.07");
});

it("never exposes backend text for a campaign failure", async () => {
  mocks.post.mockReset();
  mocks.post.mockRejectedValueOnce(
    new ApiError(500, { code: "INTERNAL", message: "postgres host secret.internal" }),
  );
  const result = await createCampaignAction(
    {
      basics: {
        name: "Safe error",
        description: "",
        start_at: "",
        end_at: "",
        budget_amount: "",
        daily_budget_amount: "",
      },
      creatives: [],
    },
    undefined,
    REQUEST_ID,
  );
  expect(result.error).not.toContain("postgres");
  expect(result.error).not.toContain("secret.internal");
});

it("rejects an invalid recovery target before any API mutation", async () => {
  mocks.post.mockReset();
  const result = await createCampaignAction(
    {
      basics: {
        name: "Name",
        description: "",
        start_at: "",
        end_at: "",
        budget_amount: "",
        daily_budget_amount: "",
      },
      creatives: [],
    },
    "not-an-id",
  );
  expect(result.error).toBeTruthy();
  expect(mocks.post).not.toHaveBeenCalled();
});

it("returns a definite refusal without the request id so the wizard can be edited again", async () => {
  const basics = {
    name: "Refused",
    description: "",
    start_at: "",
    end_at: "",
    budget_amount: "100000",
    daily_budget_amount: "50000",
  };
  mocks.post.mockReset();
  mocks.post.mockRejectedValueOnce(
    new ApiError(400, { code: "INVALID_CAMPAIGN_BUDGET", message: "Daily budget too high" }),
  );
  expect(
    await createCampaignAction({ basics, creatives: [] }, undefined, REQUEST_ID, true),
  ).toEqual({ error: "The daily budget cannot exceed the total budget." });
  mocks.post.mockRejectedValueOnce(
    new ApiError(400, { code: "INVALID_CAMPAIGN_DATES", message: "Start after end" }),
  );
  expect(
    await createCampaignAction({ basics, creatives: [] }, undefined, REQUEST_ID, true),
  ).toEqual({ error: "The campaign start must be before its end." });
  mocks.post.mockRejectedValueOnce(
    new ApiError(422, { code: "VALIDATION_ERROR", message: "body.name" }),
  );
  const unprocessable = await createCampaignAction(
    { basics, creatives: [] },
    undefined,
    REQUEST_ID,
    true,
  );
  expect(unprocessable.campaignRequestId).toBeUndefined();
  expect(unprocessable.error).toBeTruthy();
});

it("keeps the request id after an idempotency conflict", async () => {
  mocks.post.mockReset();
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, {
      code: "CAMPAIGN_CREATE_IDEMPOTENCY_CONFLICT",
      message: "Request id reused with other details",
    }),
  );
  const state = await createCampaignAction(
    {
      basics: {
        name: "Conflict",
        description: "",
        start_at: "",
        end_at: "",
        budget_amount: "",
        daily_budget_amount: "",
      },
      creatives: [],
    },
    undefined,
    REQUEST_ID,
    true,
  );
  expect(state).toEqual({
    error: "This campaign could not be saved. Start a new campaign.",
    campaignRequestId: REQUEST_ID,
  });
});

it.each([
  [
    "CREATIVE_FILE_ALREADY_BOUND",
    "This file is already used on a campaign. Upload a different one.",
  ],
  ["CREATIVE_FILE_NOT_CLEARED", "Your file isn't ready yet. Choose it again."],
  ["CREATIVE_TYPE_MISMATCH", "The file type changed. Choose the file again."],
  [
    "CAMPAIGN_ARTWORK_LOCKED",
    "This campaign's artwork is locked. Use Change the design on its page.",
  ],
])("says why artwork wasn't added: %s", async (code, reason) => {
  mocks.post.mockReset();
  mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "internal words" }));
  const state = await createCampaignAction(
    {
      basics: {
        name: "Saved",
        description: "",
        start_at: "",
        end_at: "",
        budget_amount: "",
        daily_budget_amount: "",
      },
      creatives: [
        {
          name: "Wrap",
          creative_type: "image",
          placement: "vehicle_exterior",
          stored_file_id: "00000000-0000-4000-8000-000000000001",
          original_filename: "wrap.png",
        },
      ],
    },
    CAMPAIGN_ID,
  );
  expect(state).toEqual({
    error: `Your draft is saved, but "Wrap" wasn't added. ${reason}`,
    createdCampaignId: CAMPAIGN_ID,
  });
});
