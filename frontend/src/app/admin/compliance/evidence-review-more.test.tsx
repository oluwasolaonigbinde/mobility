import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reveal: vi.fn(),
  load: vi.fn(),
  person: vi.fn(),
  car: vi.fn(),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("./actions", () => ({
  revealEvidence: mocks.reveal,
  decidePersonAction: mocks.person,
  decideCarAction: mocks.car,
}));
vi.mock("@/lib/staff/private-file", () => ({ loadPrivateFile: mocks.load }));

import { EvidenceReview, type EvidenceReviewProps } from "./evidence-review";

const common = {
  driverId: "d1",
  submissionId: "s1",
  requestIds: { approve: "r1", changes: "r2" },
  after: "/admin/compliance",
  canDecide: true,
};
const person: EvidenceReviewProps = {
  ...common,
  mode: "person",
  name: "Ada Obi",
  person: [],
  bankVersionId: "b1",
  bankChecked: true,
  agreementRecorded: true,
  documents: [
    { kind: "driver_license", fileId: "f1" },
    { kind: "driver_photo", fileId: "f2" },
  ],
};
const car: EvidenceReviewProps = {
  ...common,
  mode: "car",
  vehicleId: "v1",
  plate: "KJA-123",
  facts: [],
  documents: [
    { kind: "registration", fileId: "f1" },
    { kind: "insurance", fileId: "f2" },
  ],
};
const button = (name: string) => screen.getByRole("button", { name });

async function show(props: EvidenceReviewProps) {
  render(<EvidenceReview {...props} />);
  // Nothing can be decided before the documents are asked for.
  expect(screen.queryByRole("button", { name: "Ask for changes" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  fireEvent.click(button("Show documents"));
  await screen.findByRole("button", { name: "Hide" });
  await waitFor(() => expect(button("Ask for changes")).toBeEnabled());
}
beforeEach(() => {
  URL.revokeObjectURL = vi.fn();
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.load.mockImplementation(async (url: string) => ({ url: `blob:${url}`, isPdf: false }));
  mocks.person.mockResolvedValue({ done: "Changes asked" });
  mocks.car.mockResolvedValue({ done: "Changes asked" });
  mocks.reveal.mockImplementation(async (input: { files: { kind: string }[] }) => ({
    nin: { value: "12345678901" },
    bank: { name: "Ada Obi", bank: "GTBank", number: "0123456789" },
    files: Object.fromEntries(input.files.map((file) => [file.kind, { url: file.kind }])),
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("shows the masked NIN until revealed, then the NIN and bank details", async () => {
  render(<EvidenceReview {...person} maskedNin="•••••••8901" />);
  expect(screen.getByText("•••••••8901")).toBeVisible();
  expect(screen.getAllByText("Hidden")).toHaveLength(3);
  fireEvent.click(button("Show documents"));
  await screen.findByRole("button", { name: "Hide" });
  expect(screen.getByText("12345678901")).toBeVisible();
  expect(screen.getByText("GTBank")).toBeVisible();
  expect(screen.getByText("0123456789")).toBeVisible();
  expect(mocks.reveal).toHaveBeenCalledWith(
    expect.objectContaining({
      purpose: "person_payee_approval",
      submissionId: "s1",
      withNin: true,
      bankVersionId: "b1",
    }),
  );
});

it("hides everything again after a minute", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  render(<EvidenceReview {...person} />);
  await act(async () => {
    fireEvent.click(button("Show documents"));
  });
  expect(button("Hide")).toBeVisible();
  expect(screen.getByText("12345678901")).toBeVisible();
  act(() => vi.advanceTimersByTime(59_000));
  expect(button("Hide")).toBeVisible();
  act(() => vi.advanceTimersByTime(1_000));
  expect(button("Show")).toBeVisible();
  expect(screen.queryByText("12345678901")).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:driver_license");
});

it("hides everything when the page is left or put in the background, not when it returns", async () => {
  await show(person);
  const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(button("Hide")).toBeVisible();
  state.mockReturnValue("hidden");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(button("Show")).toBeVisible();

  fireEvent.click(button("Show"));
  await screen.findByRole("button", { name: "Hide" });
  act(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(button("Show")).toBeVisible();
  expect(screen.queryByText("0123456789")).toBeNull();
});

it.each([
  ["refused", async () => ({ files: {}, error: "You can't see these." }), "You can't see these."],
  [
    "unreachable",
    async () => {
      throw new Error("offline");
    },
    "Couldn't reach the server. Try again.",
  ],
])("says why nothing was shown when the reveal is %s", async (_name, reveal, words) => {
  mocks.reveal.mockImplementation(reveal);
  render(<EvidenceReview {...person} />);
  fireEvent.click(button("Show documents"));
  expect(await screen.findByText(words)).toBeVisible();
  expect(button("Show")).toBeVisible();
  expect(button("Approve")).toBeDisabled();
  expect(mocks.load).not.toHaveBeenCalled();
});

it("shows an unreadable bank account in its place and asks to try again", async () => {
  mocks.reveal.mockImplementation(async (input: { files: { kind: string }[] }) => ({
    nin: { value: "12345678901" },
    bank: { error: "These details can't be read." },
    files: Object.fromEntries(input.files.map((file) => [file.kind, { url: file.kind }])),
  }));
  await show(person);
  expect(screen.getByText("Account")).toBeVisible();
  expect(screen.getByText("These details can't be read.")).toBeVisible();
  expect(screen.getByText("Some details didn't load. Try again.")).toBeVisible();
  expect(button("Approve")).toBeDisabled();
});

it("retries one file without asking for the NIN or bank again", async () => {
  mocks.reveal.mockImplementationOnce(async () => ({
    nin: { value: "12345678901" },
    bank: { name: "Ada Obi", bank: "GTBank", number: "0123456789" },
    files: { driver_license: { url: "driver_license" }, driver_photo: { error: "Expired link" } },
  }));
  await show(person);
  expect(screen.getByText("Some details didn't load. Try again.")).toBeVisible();
  fireEvent.click(button("Try again"));
  await waitFor(() => expect(button("Approve")).toBeEnabled());
  expect(mocks.reveal).toHaveBeenLastCalledWith(
    expect.objectContaining({
      withNin: false,
      bankVersionId: undefined,
      files: [{ kind: "driver_photo", fileId: "f2" }],
    }),
  );
  // The NIN shown first stays shown.
  expect(screen.getByText("12345678901")).toBeVisible();
});

it("asks for a car's files under its own purpose and treats a missing link as not loaded", async () => {
  mocks.reveal.mockImplementation(async () => ({
    files: { registration: { url: "registration" } },
  }));
  await show(car);
  expect(mocks.reveal).toHaveBeenCalledWith(
    expect.objectContaining({
      purpose: "vehicle_approval",
      withNin: false,
      bankVersionId: undefined,
    }),
  );
  expect(screen.getAllByText(/Couldn.t load/)).toHaveLength(1);
  expect(screen.getByText("Some details didn't load. Try again.")).toBeVisible();
});

it("waits for the driver agreement before approval, and offers More actions", async () => {
  await show({
    ...person,
    agreementRecorded: false,
    more: [{ kind: "link", label: "Open driver", href: "/admin/drivers/d1" }],
  });
  expect(screen.getByText("Driver agreement not recorded.")).toBeVisible();
  expect(button("Approve")).toBeDisabled();
  expect(button("More actions")).toBeVisible();
});

it("starts a decision with Show documents, beside the other actions", () => {
  render(
    <EvidenceReview
      {...person}
      more={[{ kind: "link", label: "Open driver", href: "/admin/drivers/d1" }]}
    />,
  );
  expect(button("Show documents")).toBeVisible();
  expect(button("More actions")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Show" })).toBeNull();
});

it("asks for the documents again when they were hidden before they had all been seen", async () => {
  mocks.reveal.mockImplementation(async (input: { files: { kind: string }[] }) => ({
    nin: { value: "12345678901" },
    bank: { name: "Ada Obi", bank: "GTBank", number: "0123456789" },
    files: { [input.files[0]!.kind]: { url: "one" }, driver_photo: { error: "Couldn't load" } },
  }));
  await show(person);
  fireEvent.click(button("Hide"));
  expect(screen.getByText("Show the documents to approve.")).toBeVisible();
  expect(button("Approve")).toBeDisabled();
});

it("lets a viewer see the documents but offers no decision", async () => {
  render(<EvidenceReview {...person} canDecide={false} />);
  expect(screen.queryByRole("button", { name: "Show documents" })).toBeNull();
  fireEvent.click(button("Show"));
  await screen.findByRole("button", { name: "Hide" });
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Ask for changes" })).toBeNull();
});
