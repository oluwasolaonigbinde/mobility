import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../fleet-owner-actions", () => ({
  addBankAction: vi.fn(),
  changeFleetAction: vi.fn(),
  fleetStatusAction: vi.fn(),
}));

import { FleetPanel } from "./fleet-panel";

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

async function show(over: object, caps: Partial<Props> = {}) {
  const node = await FleetPanel({
    driver: { ...driver, ...over } as unknown as Props["driver"],
    api: { GET: mocks.get } as unknown as Props["api"],
    canMove: false,
    canSuspend: false,
    canAddBank: false,
    ...caps,
  });
  render(node);
}
const buttons = () =>
  within(screen.getByRole("region", { name: "Fleet" }))
    .queryAllByRole("button")
    .map((button) => button.textContent);

beforeEach(() => {
  mocks.get.mockReset().mockResolvedValue({
    data: { items: [fleet, { ...fleet, id: "f2", name: "Jabi Motors" }], total: 2 },
  });
});

it("names the fleet and its contact to everyone, with nothing to press", async () => {
  await show({ fleet });
  const panel = screen.getByRole("region", { name: "Fleet" });
  for (const text of ["Eko Cabs", "Bola Ade", "+2348030000000", "bola@eko.example", "Active"])
    expect(within(panel).getByText(text)).toBeVisible();
  expect(buttons()).toEqual([]);
  expect(mocks.get).not.toHaveBeenCalled();
});

it("shows nothing for a single driver to someone who can't move drivers", async () => {
  await show({}, { canSuspend: true, canAddBank: true });
  expect(screen.queryByRole("region", { name: "Fleet" })).toBeNull();
});

it("offers Operations the other active fleets, or none", async () => {
  await show({ fleet }, { canMove: true });
  screen.getByRole("button", { name: "Change fleet" }).click();
  const choices = await screen.findAllByRole("option");
  expect(choices.map((option) => option.textContent)).toEqual([
    "Choose",
    "No fleet: the driver is paid",
    "Jabi Motors",
  ]);
  expect(screen.getByText(/Their cars are retired/)).toBeVisible();
  expect(mocks.get.mock.calls[0]![1].params.query).toMatchObject({ status: "active" });
});

it("doesn't tell staff to add an applicant's car for them", async () => {
  await show({ fleet, stage: "applied" }, { canMove: true });
  screen.getByRole("button", { name: "Change fleet" }).click();
  expect(await screen.findByText(/again from their application link/)).toBeVisible();
  expect(screen.queryByText(/add them again here/)).toBeNull();
});

it("offers a single driver every active fleet, and nothing when there is none", async () => {
  await show({}, { canMove: true });
  expect(screen.getByText(/Not in a fleet/)).toBeVisible();
  screen.getByRole("button", { name: "Change fleet" }).click();
  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
    "Choose",
    "Eko Cabs",
    "Jabi Motors",
  ]);
});

it("has no Change fleet while no fleet is active", async () => {
  mocks.get.mockResolvedValue({ data: { items: [], total: 0 } });
  await show({}, { canMove: true });
  expect(buttons()).toEqual([]);
});

it.each([
  [{}, ["Suspend fleet"]],
  [{ status: "suspended" }, ["Restore fleet"]],
  [{ restore_unfinished: true }, ["Suspend fleet", "Finish restoring"]],
  [{ status: "pending" }, []],
])("offers what fits the fleet's standing (%o)", async (over, expected) => {
  await show({ fleet: { ...fleet, ...over } }, { canSuspend: true });
  expect(buttons()).toEqual(expected);
});

it("lets Finance add the account of a driver who is still owed their own pay", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([{ code: "058", name: "GTBank" }])),
  );
  const own_account = { payee_id: "p1", bank_account_version_id: "v1", checked: true };
  await show({ fleet, own_account }, { canAddBank: true });
  screen.getByRole("button", { name: "Add bank details" }).click();
  expect(await screen.findByRole("option", { name: "GTBank" })).toBeInTheDocument();
  for (const label of ["Account number", "Account name", "Test-transfer reference"])
    expect(screen.getByLabelText(label)).toBeRequired();
  vi.unstubAllGlobals();
});
