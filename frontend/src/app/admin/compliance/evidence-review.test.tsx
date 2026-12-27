import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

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
/** A car's expiry dates are read off its documents, so they sit under them. */
function addDates() {
  for (const [label, value] of [
    ["Registration expires", "2027-01-31"],
    ["Insurance expires", "2026-12-31"],
  ])
    fireEvent.change(screen.getByLabelText(label!), { target: { value } });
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

it.each([
  ["person", person],
  ["car", car],
])("allows both decisions on a %s once everything has loaded", async (_, props) => {
  await show(props);
  if (props.mode === "car") addDates();
  expect(button("Approve")).toBeEnabled();
  // The decision outlasts the view: hiding again doesn't undo what was seen.
  fireEvent.click(button("Hide"));
  expect(button("Approve")).toBeEnabled();
});

it.each([
  ["person", person, "Driver photo", mocks.person],
  ["car", car, "Insurance", mocks.car],
])(
  "lets a missing %s document be replaced but never left accepted",
  async (_, props, label, action) => {
    const kind = props.documents[1]!.kind;
    mocks.reveal.mockImplementation(async (input: { files: { kind: string }[] }) => ({
      nin: { value: "12345678901" },
      bank: { name: "Ada Obi", bank: "GTBank", number: "0123456789" },
      files: Object.fromEntries(
        input.files.map((file) => [
          file.kind,
          file.kind === kind ? { error: "Couldn't load" } : { url: file.kind },
        ]),
      ),
    }));
    await show(props);
    expect(button("Approve")).toBeDisabled();
    fireEvent.click(button("Ask for changes"));
    const dialog = within(screen.getByRole("dialog", { name: "Ask for changes" }));
    const missing = dialog.getByRole("checkbox", { name: new RegExp(`^${label}`) });
    const other = dialog
      .getAllByRole("checkbox")
      .find((box) => (box as HTMLInputElement).value === props.documents[0]!.kind)!;
    expect(missing).toBeRequired();
    expect(other).not.toBeRequired();

    fireEvent.click(other);
    fireEvent.change(dialog.getByRole("combobox", { name: "Reason" }), {
      target: { value: "missing_evidence" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Send to driver" }));
    expect(action).not.toHaveBeenCalled();

    fireEvent.click(missing);
    fireEvent.click(dialog.getByRole("button", { name: "Send to driver" }));
    await waitFor(() => expect(action).toHaveBeenCalledOnce());
    expect(action.mock.calls[0]![0].getAll("item")).toContain(kind);
  },
);

it.each([
  ["person", person],
  ["car", car],
])("keeps Approve locked on a %s when a signed file does not load", async (_, props) => {
  mocks.load.mockImplementation(async (url: string) =>
    url === props.documents[0]!.kind ? { error: "Couldn't load" } : { url: `blob:${url}` },
  );
  await show(props);
  if (props.mode === "car") addDates();
  expect(button("Approve")).toBeDisabled();
  expect(button("Ask for changes")).toBeEnabled();

  mocks.load.mockImplementation(async (url: string) => ({ url: `blob:${url}` }));
  fireEvent.click(button("Try again"));
  await waitFor(() => expect(button("Approve")).toBeEnabled());
});

it("asks for a car's expiry dates on the page and sends them with the approval", async () => {
  await show(car);
  expect(button("Approve")).toBeDisabled();
  expect(screen.getByText("Add the expiry dates to approve.")).toBeVisible();
  addDates();
  fireEvent.click(button("Approve"));
  const dialog = within(screen.getByRole("dialog", { name: "Approve KJA-123?" }));
  expect(dialog.queryByLabelText(/expires/)).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(mocks.car).toHaveBeenCalledOnce());
  const form = mocks.car.mock.calls[0]![0] as FormData;
  expect(form.get("expires_registration")).toBe("2027-01-31");
  expect(form.get("expires_insurance")).toBe("2026-12-31");
});

it("says the bank wait once", async () => {
  await show({ ...person, bankChecked: false });
  expect(screen.getAllByText(/bank check/i)).toHaveLength(1);
});

it("needs no bank details from a driver whose fleet is paid", async () => {
  mocks.reveal.mockImplementation(async (input: { files: { kind: string }[] }) => ({
    nin: { value: "12345678901" },
    files: Object.fromEntries(input.files.map((file) => [file.kind, { url: file.kind }])),
  }));
  await show({ ...person, bankVersionId: null, bankChecked: false });
  expect(screen.queryByText("Account number")).toBeNull();
  expect(screen.queryByText(/bank check/i)).toBeNull();
  expect(button("Approve")).toBeEnabled();
  fireEvent.click(button("Ask for changes"));
  const dialog = within(screen.getByRole("dialog", { name: "Ask for changes" }));
  expect(dialog.queryByRole("checkbox", { name: "Bank details" })).toBeNull();
  fireEvent.click(dialog.getByRole("checkbox", { name: "NIN" }));
  fireEvent.click(dialog.getByRole("button", { name: "Send to driver" }));
  await waitFor(() => expect(mocks.person).toHaveBeenCalledOnce());
  expect(mocks.person.mock.calls[0]![0].get("bank")).toBe("none");
});

it("locks Approve again when the browser can't draw a loaded image", async () => {
  await show(person);
  const image = document.querySelector('img[src="blob:driver_license"]')!;
  fireEvent.error(image);
  expect(button("Approve")).toBeDisabled();
  expect(button("Ask for changes")).toBeEnabled();
});

it("lets an unreadable NIN be sent back", async () => {
  mocks.reveal.mockImplementation(async (input: { files: { kind: string }[] }) => ({
    nin: { error: "These details can't be read." },
    bank: { name: "Ada Obi", bank: "GTBank", number: "0123456789" },
    files: Object.fromEntries(input.files.map((file) => [file.kind, { url: file.kind }])),
  }));
  await show(person);
  expect(button("Approve")).toBeDisabled();
  fireEvent.click(button("Ask for changes"));
  const dialog = within(screen.getByRole("dialog", { name: "Ask for changes" }));
  fireEvent.click(dialog.getByRole("checkbox", { name: "NIN" }));
  fireEvent.click(dialog.getByRole("button", { name: "Send to driver" }));
  await waitFor(() => expect(mocks.person).toHaveBeenCalledOnce());
});

it("moves the keyboard to Hide once the documents are asked for", async () => {
  render(<EvidenceReview {...person} />);
  fireEvent.click(button("Show documents"));
  expect(await screen.findByRole("button", { name: "Hide" })).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Show documents" })).toBeNull();
});

it("puts what is compared with the papers first, in one list", () => {
  render(<EvidenceReview {...person} person={[{ label: "Phone", value: "0803" }]} />);
  const details = screen.getByRole("region", { name: "Details to check" });
  expect([...details.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual([
    "NIN",
    "Account name",
    "Bank",
    "Account number",
    "Phone",
  ]);
});
