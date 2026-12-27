import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ POST: mocks.post, PATCH: mocks.patch }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));

import { recordContactAction, replyAction, setConversationStatusAction } from "./actions";

const STALE = "This changed since you opened it. Reload the page.";
const ID = "11111111-1111-4111-8111-111111111111";
const REQUEST = "22222222-2222-4222-8222-222222222222";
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

describe("reply", () => {
  const reply = (over: Record<string, string> = {}) =>
    replyAction(
      form({ complaint_id: ID, client_request_id: REQUEST, message: " Done. ", ...over }),
    );

  it("sends a reply without resolving and refreshes everywhere the conversation shows", async () => {
    expect(await reply()).toEqual({ done: "Reply sent" });
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/complaints/{complaint_id}/messages", {
      params: { path: { complaint_id: ID } },
      body: { message: "Done.", resolve: false, client_request_id: REQUEST },
    });
    expect(mocks.revalidate).toHaveBeenCalledWith("/admin/customer-service");
    expect(mocks.revalidate).toHaveBeenCalledWith("/admin/companies", "layout");
    expect(mocks.revalidate).toHaveBeenCalledWith("/admin/operations");
  });

  it("resolves too, and opens the next conversation", async () => {
    expect(
      await reply({ resolve: "true", next: `/admin/customer-service?open=${REQUEST}` }),
    ).toEqual({
      done: "Reply sent and resolved",
      next: `/admin/customer-service?open=${REQUEST}`,
    });
    expect(mocks.post.mock.calls[0]![1].body.resolve).toBe(true);
  });

  it("never follows a next address outside the Inbox", async () => {
    expect(await reply({ resolve: "true", next: "https://example.com" })).toEqual({ error: STALE });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("asks for a reply in plain words", async () => {
    expect(await reply({ message: "   " })).toEqual({ error: "Write a reply." });
    expect(await replyAction(form({ complaint_id: ID, client_request_id: REQUEST }))).toEqual({
      error: "Write a reply.",
    });
    expect(await reply({ message: "x".repeat(2001) })).toEqual({
      error: "Keep the reply under 2,000 characters.",
    });
    expect(await reply({ complaint_id: "nope" })).toEqual({ error: STALE });
  });

  it.each([
    [
      "COMPLAINT_WITH_OPERATIONS",
      "Operations decides this cancellation request. You can reply, but not resolve it.",
    ],
    ["COMPLAINT_MESSAGE_LIMIT", "This conversation is full. Resolve it instead."],
    [
      "COMPLAINT_MESSAGE_REPLAY_CONFLICT",
      "This reply was already sent. Reload the page to see it.",
    ],
  ])("explains %s and reloads the conversation", async (code, words) => {
    mocks.post.mockRejectedValueOnce(refused(409, code));
    expect(await reply({ resolve: "true" })).toEqual({ error: words, refresh: true });
    expect(mocks.revalidate).not.toHaveBeenCalled();
  });

  it("says a conversation is gone, and when the answer was lost", async () => {
    mocks.post.mockRejectedValueOnce(refused(404, "COMPLAINT_NOT_FOUND"));
    expect((await reply()).error).toBe("This conversation no longer exists.");
    mocks.post.mockRejectedValueOnce(refused(500, "SOMETHING"));
    expect((await reply()).error).toBe(
      "We couldn't confirm this was sent. Refresh the page to check before sending it again.",
    );
    mocks.post.mockRejectedValueOnce(new Error("offline"));
    expect((await reply()).error).toBe(
      "We couldn't confirm this was sent. Refresh the page to check before sending it again.",
    );
  });

  it("names the department that owns a refused reply", async () => {
    mocks.post.mockRejectedValueOnce(
      new ApiError(403, {
        code: "FORBIDDEN_DEPARTMENT",
        message: "raw",
        details: { departments: ["customer_service"] },
      }),
    );
    expect((await reply()).error).toBe("This belongs to Customer Service.");
  });
});

describe("resolve and reopen", () => {
  it("resolves without a reply, and reopens", async () => {
    expect(
      await setConversationStatusAction(form({ complaint_id: ID, status: "resolved" })),
    ).toEqual({
      done: "Resolved",
    });
    expect(mocks.patch).toHaveBeenCalledWith("/api/v1/admin/complaints/{complaint_id}", {
      params: { path: { complaint_id: ID } },
      body: { status: "resolved" },
    });
    expect(await setConversationStatusAction(form({ complaint_id: ID, status: "open" }))).toEqual({
      done: "Reopened",
    });
  });

  it("refuses an unknown state and explains a request Operations holds", async () => {
    expect(await setConversationStatusAction(form({ complaint_id: ID, status: "closed" }))).toEqual(
      {
        error: STALE,
      },
    );
    mocks.patch.mockRejectedValueOnce(refused(409, "COMPLAINT_WITH_OPERATIONS"));
    expect(
      await setConversationStatusAction(form({ complaint_id: ID, status: "resolved" })),
    ).toEqual({
      error: "Operations decides this cancellation request. You can reply, but not resolve it.",
      refresh: true,
    });
  });
});

describe("driver contact", () => {
  const record = (over: Record<string, string> = {}) =>
    recordContactAction(form({ task_id: ID, outcome: "attempted", note: " Rang twice ", ...over }));

  it("saves what happened with the note", async () => {
    expect(await record()).toEqual({ done: "Outcome saved" });
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/v1/admin/manual-driver-contact-tasks/{task_id}/complete",
      { params: { path: { task_id: ID } }, body: { outcome: "attempted", note: "Rang twice" } },
    );
    expect(mocks.revalidate).toHaveBeenCalledWith("/admin/customer-service");
  });

  it("asks for an outcome and a note in plain words", async () => {
    expect(await recordContactAction(form({ task_id: ID, note: "x" }))).toEqual({
      error: "Choose what happened.",
    });
    expect(await record({ note: " " })).toEqual({ error: "Write a note." });
    expect(await recordContactAction(form({ task_id: ID, outcome: "reached" }))).toEqual({
      error: "Write a note.",
    });
  });

  it.each([
    [
      "CONTACT_TASK_AUTHORITY_INACTIVE",
      "This driver can no longer be contacted on that number, so there is nothing to record.",
    ],
    ["CONTACT_TASK_COMPLETION_CONFLICT", "Someone already recorded this contact."],
    ["CONTACT_TASK_NOT_FOUND", "This contact task no longer exists."],
    ["INVALID_CONTACT_COMPLETION", "Choose what happened and write a note."],
    ["SOMETHING_NEW", "That didn't work. Try again."],
  ])("explains %s", async (code, words) => {
    mocks.post.mockRejectedValueOnce(refused(409, code));
    expect(await record()).toEqual({ error: words });
  });

  it("says when the server can't be reached", async () => {
    mocks.post.mockRejectedValueOnce(new Error("offline"));
    expect(await record()).toEqual({
      error: "We couldn't confirm this was saved. Refresh the page to check before trying again.",
    });
  });
});
