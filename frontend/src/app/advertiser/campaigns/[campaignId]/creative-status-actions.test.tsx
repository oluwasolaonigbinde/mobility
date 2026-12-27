import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  submit: vi.fn(),
  upload: vi.fn(),
}));

vi.mock("./actions", () => ({
  replaceCreativeAndSubmitAction: mocks.replace,
  submitCreativeForReviewAction: mocks.submit,
}));
vi.mock("@/lib/files/creative-upload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/creative-upload")>()),
  uploadCreativeFile: mocks.upload,
}));

import { CreativeUploadError } from "@/lib/files/creative-upload";
import { CreativeStatusActions } from "./creative-status-actions";

const CAMPAIGN_ID = "00000000-0000-4000-8000-00000000000a";
const CREATIVE_ID = "00000000-0000-4000-8000-00000000000b";
const STORED_FILE_ID = "00000000-0000-4000-8000-00000000000c";
const FIRST_UPLOAD_ID = "00000000-0000-4000-8000-000000000001";
const SECOND_UPLOAD_ID = "00000000-0000-4000-8000-000000000002";

function renderActions(status: string) {
  return render(
    <CreativeStatusActions campaignId={CAMPAIGN_ID} creativeId={CREATIVE_ID} status={status} />,
  );
}

function wrap(name = "wrap.png", content = "artwork") {
  return new File([content], name, { type: "image/png", lastModified: 1 });
}

function chooseReplacement(file: File | undefined) {
  fireEvent.change(
    screen.getByLabelText("Replace this artwork (PNG, JPEG, WebP or PDF, up to 25 MB)"),
    {
      target: { files: file ? [file] : [] },
    },
  );
}

describe("CreativeStatusActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("crypto", {
      randomUUID: vi.fn().mockReturnValueOnce(FIRST_UPLOAD_ID).mockReturnValue(SECOND_UPLOAD_ID),
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each(["pending_review", "approved", "archived"])(
    "offers no mutation for %s artwork",
    (status) => {
      const { container } = renderActions(status);
      expect(container).toBeEmptyDOMElement();
    },
  );

  it("submits the exact draft creative and shows the confirmed result", async () => {
    const user = userEvent.setup();
    mocks.submit.mockResolvedValue({ done: "Artwork sent to Terrax Media for review." });
    renderActions("draft");

    await user.click(screen.getByRole("button", { name: "Send artwork for review" }));

    expect(await screen.findByText("Artwork sent to Terrax Media for review.")).toBeInTheDocument();
    const form = mocks.submit.mock.calls[0]?.[1] as FormData;
    expect(form.get("campaign_id")).toBe(CAMPAIGN_ID);
    expect(form.get("creative_id")).toBe(CREATIVE_ID);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("still confirms the sending once the artwork is in review", async () => {
    const user = userEvent.setup();
    mocks.submit.mockResolvedValue({ done: "Artwork sent to Terrax Media for review." });
    const { rerender } = renderActions("draft");
    await user.click(screen.getByRole("button", { name: "Send artwork for review" }));
    await screen.findByRole("status");
    rerender(
      <CreativeStatusActions
        campaignId={CAMPAIGN_ID}
        creativeId={CREATIVE_ID}
        status="pending_review"
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Artwork sent to Terrax Media for review.",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("disables resubmission while pending and keeps a failed resubmission visible", async () => {
    const user = userEvent.setup();
    let finish!: (state: { error: string }) => void;
    mocks.submit.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderActions("rejected");

    await user.click(screen.getByRole("button", { name: "Send artwork again" }));
    expect(await screen.findByRole("button", { name: "Sending…" })).toBeDisabled();

    finish({ error: "This artwork has changed. Refresh the page and try again." });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This artwork has changed. Refresh the page and try again.",
    );
    expect(screen.getByRole("button", { name: "Send artwork again" })).toBeEnabled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not start an upload when the file picker is dismissed", () => {
    renderActions("rejected");
    chooseReplacement(undefined);
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Send new artwork" })).not.toBeInTheDocument();
  });

  it("clears the earlier upload and its button when the next choice is empty", async () => {
    mocks.upload.mockResolvedValue({ storedFileId: STORED_FILE_ID, creativeType: "image" });
    renderActions("rejected");
    chooseReplacement(wrap());
    expect(await screen.findByRole("button", { name: "Send new artwork" })).toBeInTheDocument();

    chooseReplacement(undefined);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Send new artwork" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByText("Uploaded")).not.toBeInTheDocument();
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });

  it("offers replacement submission only after the upload passes its scan", async () => {
    const user = userEvent.setup();
    let release!: (value: { storedFileId: string; creativeType: "image" }) => void;
    mocks.upload.mockImplementation(
      (_file: File, onPhase: (phase: string) => void) =>
        new Promise((resolve) => {
          onPhase("scanning");
          release = resolve;
        }),
    );
    mocks.replace.mockResolvedValue({
      done: "Replacement artwork sent to Terrax Media for review.",
    });
    renderActions("rejected");
    const file = wrap();

    chooseReplacement(file);

    expect(await screen.findByText("Checking file…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send new artwork" })).not.toBeInTheDocument();
    expect(mocks.upload).toHaveBeenCalledWith(file, expect.any(Function), {
      clientRequestId: FIRST_UPLOAD_ID,
    });

    release({ storedFileId: STORED_FILE_ID, creativeType: "image" });
    expect(await screen.findByText("Uploaded")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send new artwork" }));

    expect(
      await screen.findByText("Replacement artwork sent to Terrax Media for review."),
    ).toBeInTheDocument();
    const form = mocks.replace.mock.calls[0]?.[1] as FormData;
    expect(Object.fromEntries(form.entries())).toEqual({
      campaign_id: CAMPAIGN_ID,
      creative_id: CREATIVE_ID,
      stored_file_id: STORED_FILE_ID,
      creative_type: "image",
    });
  });

  it("keeps a failed replacement submission retryable without hiding the cleared file", async () => {
    const user = userEvent.setup();
    let finish!: (state: { error: string }) => void;
    mocks.upload.mockResolvedValue({ storedFileId: STORED_FILE_ID, creativeType: "pdf" });
    mocks.replace.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderActions("draft");

    chooseReplacement(new File(["%PDF"], "wrap.pdf", { type: "application/pdf" }));
    await user.click(await screen.findByRole("button", { name: "Send new artwork" }));
    expect(await screen.findByRole("button", { name: "Sending…" })).toBeDisabled();

    finish({ error: "The artwork result is not yet confirmed." });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The artwork result is not yet confirmed.",
    );
    expect(screen.getByRole("button", { name: "Send new artwork" })).toBeEnabled();
    expect((mocks.replace.mock.calls[0]?.[1] as FormData).get("creative_type")).toBe("pdf");
  });

  it("reuses the upload identity when the same file is retried after a failure", async () => {
    mocks.upload
      .mockRejectedValueOnce(
        new CreativeUploadError("We couldn't check this file. Select it again to retry."),
      )
      .mockResolvedValueOnce({ storedFileId: STORED_FILE_ID, creativeType: "image" });
    renderActions("rejected");

    chooseReplacement(wrap());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't check this file. Select it again to retry.",
    );
    expect(screen.queryByRole("button", { name: "Send new artwork" })).not.toBeInTheDocument();

    chooseReplacement(wrap());
    expect(await screen.findByText("Uploaded")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mocks.upload.mock.calls.map((call) => call[2])).toEqual([
      { clientRequestId: FIRST_UPLOAD_ID },
      { clientRequestId: FIRST_UPLOAD_ID },
    ]);
  });

  it("keeps the last selected replacement when an earlier upload finishes later", async () => {
    const SECOND_STORED_FILE_ID = "00000000-0000-4000-8000-00000000000d";
    const releases: Array<(value: { storedFileId: string; creativeType: "image" }) => void> = [];
    mocks.upload.mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(resolve);
        }),
    );
    renderActions("rejected");

    chooseReplacement(wrap("first.png", "first artwork"));
    chooseReplacement(wrap("second.png", "second artwork"));
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(2));

    releases[1]?.({ storedFileId: SECOND_STORED_FILE_ID, creativeType: "image" });
    expect(await screen.findByText("Uploaded")).toBeInTheDocument();
    await act(async () => {
      releases[0]?.({ storedFileId: STORED_FILE_ID, creativeType: "image" });
    });

    const storedFileInput = document.querySelector<HTMLInputElement>(
      'input[name="stored_file_id"]',
    );
    expect(storedFileInput?.value).toBe(SECOND_STORED_FILE_ID);
  });

  it("binds a different file to a new upload identity and hides non-error failure details", async () => {
    mocks.upload.mockRejectedValueOnce("storage host secret.internal").mockResolvedValueOnce({
      storedFileId: STORED_FILE_ID,
      creativeType: "image",
    });
    renderActions("rejected");

    chooseReplacement(wrap("first.png"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The upload couldn't be finished. Select the file again to retry.",
    );
    expect(screen.queryByText(/secret\.internal/)).not.toBeInTheDocument();

    chooseReplacement(wrap("second.png", "different artwork"));
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(2));
    expect(mocks.upload.mock.calls.map((call) => call[2])).toEqual([
      { clientRequestId: FIRST_UPLOAD_ID },
      { clientRequestId: SECOND_UPLOAD_ID },
    ]);
  });
});
