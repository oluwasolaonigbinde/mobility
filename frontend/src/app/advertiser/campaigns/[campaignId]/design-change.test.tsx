import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  accept: vi.fn(),
  request: vi.fn(),
  withdraw: vi.fn(),
  upload: vi.fn(),
}));
vi.mock("./commercial-actions", () => ({ acceptQuoteAction: mocks.accept }));
vi.mock("./design-change-actions", () => ({
  requestDesignChangeAction: mocks.request,
  withdrawDesignChangeAction: mocks.withdraw,
}));
vi.mock("@/lib/files/creative-upload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/creative-upload")>()),
  uploadCreativeFile: mocks.upload,
}));
import { DesignChange } from "./design-change";

type Props = ComponentProps<typeof DesignChange>;
type Change = NonNullable<Props["change"]>;
const change = (step: Change["step"], over: Partial<Change> = {}) =>
  ({ id: "change", step, quotation: null, close_reason: null, ...over }) as Change;
const issued = (funded: string) =>
  ({
    id: "invoice",
    status: "issued",
    payment_status: funded === "100.00" ? "paid" : "unpaid",
    effective_obligation_amount: "100.00",
    funded_amount: funded,
  }) as Props["invoice"];
const old = { id: "old", name: "Old wrap" };
const show = (props: Partial<Props>) =>
  render(<DesignChange campaignId="campaign" replaceable={[]} running {...props} />);
const NOT_FINISHED = /Your current design change isn't finished yet/;

beforeEach(() => {
  vi.clearAllMocks();
  for (const action of [mocks.accept, mocks.request, mocks.withdraw]) action.mockResolvedValue({});
});

it.each<[string, Change["step"], Props["invoice"], RegExp, boolean, boolean]>([
  [
    "being checked",
    "in_review",
    undefined,
    /Terrax Media is checking your new design/,
    true,
    false,
  ],
  [
    "approved",
    "to_price",
    undefined,
    /working out the price for printing and fitting/,
    true,
    false,
  ],
  ["accepted", "awaiting_payment", undefined, /preparing your invoice/, false, false],
  ["invoiced", "awaiting_payment", issued("0.00"), /Printing starts after your full/, false, true],
  ["credited in full", "awaiting_payment", issued("100.00"), /Nothing is owed/, false, false],
  ["paid", "paid", issued("100.00"), /Terrax Media will start printing/, false, false],
  ["printed", "changing_cars", issued("100.00"), /until each one is changed/, false, false],
])(
  "says what happens next once a design is %s",
  (_what, step, invoice, sentence, withdraw, pay) => {
    show({ change: change(step), invoice, replaceable: [old] });
    expect(screen.getByText(sentence)).toBeVisible();
    expect(screen.getByText(NOT_FINISHED)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Send new design" })).toBeNull();
    expect(Boolean(screen.queryByRole("button", { name: "Withdraw this request" }))).toBe(withdraw);
    const link = screen.queryByRole("link", { name: "Pay for the new design →" });
    expect(link?.getAttribute("href") ?? null).toBe(
      pay ? "/advertiser/billing/campaign/invoices/invoice" : null,
    );
  },
);

it("shows the price with what accepting it means, and nothing about refunds", async () => {
  const user = userEvent.setup();
  show({
    change: change("priced", {
      quotation: {
        id: "price",
        currency: "NGN",
        tax_rate: "0.075",
        tax_amount: "7500.00",
        gross_amount: "107500.00",
        line_items: [
          { description: "Printing", amount: "60000.00" },
          { description: "Fitting", amount: "40000.00" },
        ],
      } as unknown as Change["quotation"],
    }),
  });
  for (const label of ["Printing", "Fitting", "VAT 7.5%", "Total"])
    expect(screen.getByText(label)).toBeVisible();
  expect(
    screen.getByText(
      "This price is for printing and fitting. Printing starts after your full payment arrives. Cars keep showing the old design until each one is changed. You can't withdraw after accepting.",
    ),
  ).toBeVisible();
  expect(document.body).not.toHaveTextContent(/refund/i);
  await user.click(screen.getByRole("checkbox", { name: "I agree to pay this price." }));
  await user.click(screen.getByRole("button", { name: "Accept the price" }));
  await waitFor(() => expect(mocks.accept).toHaveBeenCalledOnce());
  expect(Object.fromEntries(mocks.accept.mock.calls[0]![1])).toMatchObject({
    campaign_id: "campaign",
    revision_id: "price",
    confirmed: "on",
  });
});

const WRAP = new File(["x"], "New wrap.png", { type: "image/png" });
it("sends the uploaded file once, naming the only design it can replace", async () => {
  const user = userEvent.setup();
  mocks.upload.mockResolvedValue({ storedFileId: "stored" });
  show({ replaceable: [old] });
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByText("Use the QR code you already have.")).toBeVisible();
  await user.upload(screen.getByLabelText(/Your new design/), WRAP);
  await user.click(await screen.findByRole("button", { name: "Send new design" }));
  await waitFor(() => expect(mocks.request).toHaveBeenCalledOnce());
  expect(Object.fromEntries(mocks.request.mock.calls[0]![1])).toMatchObject({
    campaign_id: "campaign",
    stored_file_id: "stored",
    client_request_id: "stored",
    name: "New wrap.png",
    replaces_creative_id: "old",
  });
});

it("asks which design it replaces when there are several, and keeps the answer on a refusal", async () => {
  const user = userEvent.setup();
  mocks.upload.mockResolvedValue({ storedFileId: "stored" });
  mocks.request.mockResolvedValue({ error: "Your design wasn't sent. Try again." });
  show({ replaceable: [old, { id: "door", name: "Door panel" }] });
  const which = screen.getByRole("combobox", { name: "Which design does it replace?" });
  expect(which).toHaveValue("");
  await user.selectOptions(which, "door");
  await user.upload(screen.getByLabelText(/Your new design/), WRAP);
  await user.click(await screen.findByRole("button", { name: "Send new design" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Your design wasn't sent. Try again.");
  expect(which).toHaveValue("door");
});

it("can ask again after a closed or finished one", () => {
  const { rerender } = show({
    change: change("closed", { close_reason: "The logo is blurred" }),
    replaceable: [old],
  });
  expect(screen.getByText("The logo is blurred")).toBeVisible();
  expect(screen.getByRole("button", { name: "Send new design" })).toBeDisabled();
  rerender(
    <DesignChange
      campaignId="campaign"
      change={change("finished")}
      replaceable={[{ id: "new", name: "New" }]}
      running
    />,
  );
  expect(screen.getByText("Your new design has replaced the old one.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Send new design" })).toBeDisabled();
});

it("points to Terrax Media when no design can be changed here", () => {
  show({});
  expect(screen.getByRole("link", { name: "Contact Terrax Media" })).toHaveAttribute(
    "href",
    "/advertiser/help",
  );
});

it("offers nothing to do once the campaign has ended", () => {
  const { container, rerender } = show({ change: change("priced"), running: false });
  expect(screen.getByText(/so the new design won't be printed/)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<DesignChange campaignId="campaign" replaceable={[old]} running={false} />);
  expect(container).toBeEmptyDOMElement();
});
