import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const get = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/auth/actions", () => ({ signOutAction: vi.fn() }));
vi.mock("./profile-form", () => ({ ProfileForm: () => <div>Profile form</div> }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("./document-renewals", () => ({
  DocumentRenewals: (props: { vehicles: unknown[]; carCount: number; closed: boolean }) => (
    <p>{`Documents: ${props.vehicles.length} of ${props.carCount} cars, closed ${props.closed}`}</p>
  ),
}));
vi.mock("./phone-verification", () => ({ PhoneVerification: () => <p>Phone verification</p> }));

import DriverProfilePage from "./page";

const PROFILE = {
  user_id: "driver-1",
  full_name: "Ada Driver",
  email: "ada@example.com",
  onboarding_status: "active",
  usual_areas: ["wuse_ii"],
  work_blocks: [] as string[],
  painting: { campaigns: 0, needed: 12, painted: 0, due_milestone: null as number | null },
};
const CAR = {
  id: "11111111-1111-4111-8111-111111111111",
  plate_number: "ABC-123",
  vehicle_type: "car",
  status: "active",
  work_ready: true,
  work_block: null,
};

async function open(changes: Partial<typeof PROFILE> = {}, vehicles: object = {}) {
  get.mockImplementation(async (path: string) => ({
    data: path.endsWith("/profile")
      ? { ...PROFILE, ...changes }
      : { items: [CAR], total: 1, ...vehicles },
  }));
  return render(await DriverProfilePage());
}
const documentsLine = () => screen.getByText(/^Documents:/);
const documentsFirst = () =>
  documentsLine().compareDocumentPosition(screen.getByText("Profile form")) ===
  Node.DOCUMENT_POSITION_FOLLOWING;

describe("DriverProfilePage", () => {
  beforeEach(() => {
    get.mockReset();
  });

  it("reads only the profile and the cars, and says nothing about a working account", async () => {
    await open();

    expect(get.mock.calls.map(([path]) => path)).toEqual([
      "/api/v1/driver/profile",
      "/api/v1/driver/vehicles",
    ]);
    expect(screen.getByText("Ada Driver")).toBeInTheDocument();
    expect(
      screen.getByText("Completed campaigns: 0 of 12 for a free car painting"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/painting earned/)).not.toBeInTheDocument();
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
    expect(screen.queryByText(/can't take jobs/)).not.toBeInTheDocument();
    expect(screen.getByText("Phone verification")).toBeInTheDocument();
    expect(documentsFirst()).toBe(false);
    expect(screen.getByRole("link", { name: "Change password" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("still offers Change password and Sign out when the profile can't be read", async () => {
    get.mockRejectedValue(new ApiError(503, { code: "UNAVAILABLE", message: "down" }));
    render(await DriverProfilePage());
    expect(screen.getByRole("alert")).toHaveTextContent("Your profile couldn't be loaded");
    expect(screen.getByRole("link", { name: "Change password" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
  });

  it("passes on every car the server counts, not only those on the page", async () => {
    await open({}, { total: 23 });
    expect(documentsLine()).toHaveTextContent("Documents: 1 of 23 cars, closed false");
  });

  it("says when a free car painting is earned", async () => {
    await open({ painting: { campaigns: 13, needed: 12, painted: 0, due_milestone: 12 } });
    expect(
      screen.getByText("Completed campaigns: 13 of 12 for a free car painting"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Free car painting earned. We'll contact you to arrange it."),
    ).toBeInTheDocument();
  });

  it("says why a lapsed driver can't take jobs, with the way to the documents (D221)", async () => {
    await open({ work_blocks: ["licence_expired", "car_approval_expired"] });

    expect(
      screen.getByText(
        "You can't take jobs right now: your licence has expired and your car's approval has expired.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See your documents" })).toHaveAttribute(
      "href",
      "#documents",
    );
    expect(documentsFirst()).toBe(true);
  });

  it("names bank details when nothing else is asked for", async () => {
    await open({ work_blocks: ["bank_details_missing"] });
    expect(screen.getByRole("link", { name: "Add bank details" })).toHaveAttribute(
      "href",
      "#documents",
    );
  });

  it.each([
    ["documents_in_review", "your new documents are being checked"],
    ["documents_not_approved", "your checks aren't complete yet"],
  ])("asks nothing of a driver who only waits for Terrax Media (%s)", async (block, reason) => {
    await open({ work_blocks: [block] });
    expect(screen.getByText(`You can't take jobs right now: ${reason}.`)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "See your documents" })).not.toBeInTheDocument();
  });

  it.each([
    ["suspended", "Suspended"],
    ["rejected", "Not approved"],
  ])("says what a %s account can't do, and who to contact", async (onboarding_status, label) => {
    await open({ onboarding_status, work_blocks: ["licence_expired"] });

    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByText("You can't take jobs or start trips.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contact Terrax Media" })).toHaveAttribute(
      "href",
      "/driver/help",
    );
    expect(screen.queryByText(/right now/)).not.toBeInTheDocument();
    expect(documentsLine()).toHaveTextContent("closed true");
    expect(documentsFirst()).toBe(false);
  });
});
