import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sign: vi.fn(), load: vi.fn(), decide: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("./actions", () => ({ artworkFileAction: mocks.sign }));
vi.mock("@/lib/staff/private-file", () => ({ loadPrivateFile: mocks.load }));

import { ArtworkImage, AutoReview, type AutoFile } from "./auto-evidence";

const artwork: AutoFile = { key: "a", label: "Door panel", fileId: "a", kind: "artwork" };
const photo: AutoFile = { key: "p", label: "Front", fileId: "p", kind: "installation" };
const review = (files: AutoFile[], blocked?: string) =>
  render(
    <AutoReview
      title="Photos"
      size="large"
      files={files}
      facts={null}
      decide={{
        action: mocks.decide,
        id: "s1",
        name: "Ada Obi",
        approveTitle: "Approve these photos?",
        sendLabel: "Send to driver",
        next: "/admin/compliance",
        blocked,
      }}
    />,
  );
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  URL.revokeObjectURL = vi.fn();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.sign.mockImplementation(async ({ fileId }: { fileId: string }) => ({ url: fileId }));
  mocks.load.mockImplementation(async (url: string) => ({ url: `blob:${url}` }));
  mocks.decide.mockResolvedValue({ done: "Photos approved" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ url: "p" })),
  );
});

it("unlocks Approve once every photo has been shown", async () => {
  mocks.load.mockResolvedValueOnce({ error: "Couldn't load" });
  review([photo]);
  expect(button("Approve")).toBeDisabled();
  expect(await screen.findByText("The image didn't load. Try again.")).toBeVisible();
  expect(button("Approve")).toBeDisabled();
  // Changes can be asked for whatever loaded.
  expect(button("Ask for changes")).toBeEnabled();

  fireEvent.click(button("Try again"));
  await waitFor(() => expect(button("Approve")).toBeEnabled());
  fireEvent.click(button("Approve"));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Approve these photos?" })).getByRole("button", {
      name: "Approve",
    }),
  );
  await waitFor(() => expect(mocks.decide).toHaveBeenCalledOnce());
  expect(Object.fromEntries(mocks.decide.mock.calls[0]![0])).toMatchObject({
    id: "s1",
    intent: "approve",
  });
});

it("does not hold photos back for the artwork they are compared with", async () => {
  mocks.sign.mockResolvedValue({ error: "Couldn't load" });
  review([photo, { ...artwork, reference: true }]);
  await waitFor(() => expect(button("Approve")).toBeEnabled());
});

it("locks Approve again when the browser can't draw the image", async () => {
  review([artwork]);
  await waitFor(() => expect(button("Approve")).toBeEnabled());
  fireEvent.error(document.querySelector("img")!);
  expect(button("Approve")).toBeDisabled();
});

it("never approves a file that is missing or failed its safety check", async () => {
  review([]);
  expect(screen.getByText("No file to show.")).toBeVisible();
  expect(button("Approve")).toBeDisabled();
  document.body.innerHTML = "";
  review([artwork], "This file hasn't passed its safety check.");
  await screen.findByRole("button", { name: "Open Door panel" });
  expect(button("Approve")).toBeDisabled();
});

it("shows a campaign's artwork itself, without repeating its name", async () => {
  render(<ArtworkImage fileId="a" name="Door panel" />);
  expect(await screen.findByRole("button", { name: "Open Door panel" })).toBeVisible();
  expect(screen.queryByText("Door panel")).toBeNull();
});
