import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ earnings: vi.fn(), journey: vi.fn(), tracker: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({}) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: async () => ({ user: { id: "driver", full_name: "Ada Driver" } }),
}));
vi.mock("@/lib/driver/load-daily-earnings", () => ({ loadDailyEarnings: mocks.earnings }));
vi.mock("@/lib/driver/load-campaign-journey", () => ({ loadDriverCampaignJourney: mocks.journey }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

vi.mock("./trip-tracker", () => ({
  TripTracker: (props: unknown) => {
    mocks.tracker(props);
    return <div>Trip tracker</div>;
  },
}));
import Track from "./page";
it("keeps only the tracker and passes current authority for recovery", async () => {
  const assignment = { id: "job", campaignName: "Abuja launch" };
  const trip = { id: "trip" };
  mocks.journey.mockResolvedValue({
    journey: { steps: [], canStart: false },
    trackerAssignment: null,
    activationAssignment: assignment,
    currentTrip: trip,
  });
  render(await Track());
  expect(mocks.tracker).toHaveBeenCalledWith(
    expect.objectContaining({ initialTrip: trip, assignment: null, driverId: "driver" }),
  );
  expect(screen.getByText("Trip tracker")).toBeVisible();
  expect(
    screen.queryByText(/How a trip|Recent verified|Set up this phone/),
  ).not.toBeInTheDocument();
});

it("shows the live-job conflict and keeps the current trip available for recovery", async () => {
  const message = "Two jobs are live on your account. Please contact support so we can fix it.";
  mocks.journey.mockResolvedValue({
    journey: { steps: [], canStart: false },
    currentJobError: message,
    trackerAssignment: null,
    activationAssignment: null,
    currentTrip: { id: "trip" },
  });
  render(await Track());
  expect(screen.getByRole("alert")).toHaveTextContent(message);
  expect(mocks.tracker).toHaveBeenLastCalledWith(
    expect.objectContaining({ assignment: null, initialTrip: { id: "trip" } }),
  );
});

it("hides the empty tracker panel for conflicting live jobs without an active trip", async () => {
  mocks.journey.mockResolvedValue({
    journey: { steps: [] },
    currentJobError: "Two jobs are live",
    trackerAssignment: null,
    currentTrip: null,
  });
  render(await Track());
  expect(screen.getByRole("alert")).toHaveTextContent("Two jobs are live");
  expect(screen.getByRole("link", { name: "Contact Terrax Media" })).toHaveAttribute(
    "href",
    "/driver/help",
  );
  expect(screen.queryByText("Trip tracker")).not.toBeInTheDocument();
});
