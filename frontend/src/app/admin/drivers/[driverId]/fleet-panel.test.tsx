import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../fleet-owner-actions", () => ({
  addBankAction: vi.fn(),
  changeFleetAction: vi.fn(),
  fleetStatusAction: vi.fn(),
}));

import { ActionDialog } from "@/components/staff/action-dialog";
import { changeFleetDialog, FleetPanel, readOtherFleets } from "./fleet-panel";

type Props = Parameters<typeof FleetPanel>[0];
const fleet = {
  id: "f1",
  name: "Eko Cabs",
  status: "active",
  contact_name: "Bola Ade",
  contact_email: "bola@eko.example",
  contact_phone: "+2348030000000",
  restore_unfinished: false,
};
const driver = { id: "d1", full_name: "Ada Obi", fleet: null, own_account: null };

const jabi = { ...fleet, id: "f2", name: "Jabi Motors" };

function show(over: object, caps: Partial<Props> = {}) {
  render(
    <FleetPanel
      driver={{ ...driver, ...over } as unknown as Props["driver"]}
      others={[jabi] as unknown as Props["others"]}
      canMove={false}
      canRestore={false}
      canAddBank={false}
      {...caps}
    />,
  );
}
const buttons = () =>
  within(screen.getByRole("region", { name: "Fleet" }))
    .queryAllByRole("button")
    .map((button) => button.textContent);

it("names the fleet and its contact to everyone, with nothing to press", () => {
  show({ fleet });
  const panel = screen.getByRole("region", { name: "Fleet" });
  for (const text of ["Eko Cabs", "Bola Ade", "+2348030000000", "bola@eko.example"])
    expect(within(panel).getByText(text)).toBeVisible();
  // Suspending the whole fleet is done from the list its name opens, never from here.
  expect(within(panel).getByRole("link", { name: "Eko Cabs" })).toHaveAttribute(
    "href",
    "/admin/drivers?tab=fleets",
  );
  // The normal state carries no chip.
  expect(within(panel).queryByText("Active")).toBeNull();
  expect(buttons()).toEqual([]);
});

it("shows nothing for a driver outside a fleet, whoever looks", () => {
  show({}, { canMove: true, canRestore: true, canAddBank: true });
  expect(screen.queryByRole("region")).toBeNull();
});

it("keeps Add bank details for a driver outside a fleet who is still owed pay", () => {
  const own_account = { payee_id: "p1", bank_account_version_id: null, checked: false };
  show({ own_account }, { canMove: true, canAddBank: true });
  const panel = within(screen.getByRole("region", { name: "Bank details" }));
  expect(panel.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "Add bank details",
  ]);
});

it("reads the active fleets other than the driver's own, and says when it couldn't", async () => {
  const get = vi.fn().mockResolvedValue({ data: { items: [fleet, jabi], total: 2 } });
  type Read = Parameters<typeof readOtherFleets>;
  const read = () =>
    readOtherFleets({ GET: get } as unknown as Read[0], { ...driver, fleet } as unknown as Read[1]);
  expect((await read())?.map((item) => item.name)).toEqual(["Jabi Motors"]);
  expect(get.mock.calls[0]![1].params.query).toMatchObject({ status: "active" });
  get.mockRejectedValue(new Error("offline"));
  expect(await read()).toBeUndefined();
});

it("offers Operations the other active fleets, or none", async () => {
  show({ fleet }, { canMove: true });
  screen.getByRole("button", { name: "Change fleet" }).click();
  const choices = await screen.findAllByRole("option");
  expect(choices.map((option) => option.textContent)).toEqual([
    "Choose",
    "No fleet: the driver is paid",
    "Jabi Motors",
  ]);
  expect(screen.getByText(/Their cars are retired/)).toBeVisible();
});

it("doesn't tell staff to add an applicant's car for them", async () => {
  show({ fleet, stage: "applied" }, { canMove: true });
  screen.getByRole("button", { name: "Change fleet" }).click();
  expect(await screen.findByText(/again from their application link/)).toBeVisible();
  expect(screen.queryByText(/add them again here/)).toBeNull();
});

it("adds a driver to their first fleet, with no choice of none", async () => {
  const words = changeFleetDialog(
    driver as unknown as Props["driver"],
    [fleet, jabi] as unknown as NonNullable<Props["others"]>,
  );
  render(<ActionDialog {...words} />);
  screen.getByRole("button", { name: "Add to a fleet" }).click();
  expect(await screen.findByRole("dialog", { name: "Add Ada Obi to a fleet" })).toBeVisible();
  expect(screen.getByText(/Their cars are retired/)).toBeVisible();
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
    "Choose",
    "Eko Cabs",
    "Jabi Motors",
  ]);
  expect(screen.getByRole("button", { name: "Add to fleet" })).toBeVisible();
});

it("says so when the other fleets couldn't be read", async () => {
  show({ fleet }, { canMove: true, others: undefined });
  screen.getByRole("button", { name: "Change fleet" }).click();
  expect(await screen.findByText("Couldn't load the fleets.")).toBeVisible();
});

it.each([
  [{}, []],
  [{ status: "suspended" }, ["Restore fleet"]],
  [{ restore_unfinished: true }, ["Finish restoring"]],
  [{ status: "pending" }, []],
])("offers what fits the fleet's standing (%o)", async (over, expected) => {
  show({ fleet: { ...fleet, ...over } }, { canRestore: true });
  expect(buttons()).toEqual(expected);
});

it("lets Finance add the account of a driver who is still owed their own pay", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([{ code: "058", name: "GTBank" }])),
  );
  const own_account = { payee_id: "p1", bank_account_version_id: "v1", checked: true };
  show({ fleet, own_account }, { canAddBank: true });
  screen.getByRole("button", { name: "Add bank details" }).click();
  expect(await screen.findByRole("option", { name: "GTBank" })).toBeInTheDocument();
  for (const label of ["Account number", "Account name", "Test-transfer reference"])
    expect(screen.getByLabelText(label)).toBeRequired();
  vi.unstubAllGlobals();
});
