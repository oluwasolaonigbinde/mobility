import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { JobVisual } from "./job-visual";
import { jobVisual, type DriverAssignment } from "@/lib/driver/assignments";
vi.mock("@/components/campaigns/campaign-map", () => ({
  CampaignMap: ({ areas }: { areas: { name: string }[] }) => (
    <div aria-label="Real job boundaries">{areas.map((area) => area.name).join(", ")}</div>
  ),
}));

const job = (offer_terms: object, over: object = {}) =>
  jobVisual({
    id: "job",
    offer_terms,
    car_design: null,
    new_design: null,
    ...over,
  } as DriverAssignment);

it("shows the old and the new design while one replaces the other", () => {
  const { container } = render(
    <JobVisual
      visual={job(
        {},
        {
          car_design: { id: "old", creative_type: "image" },
          new_design: { id: "new", creative_type: "image" },
        },
      )}
    />,
  );
  expect(screen.getByRole("heading", { name: "The old design" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "The new design" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "The advert on your car" })).toBeNull();
  for (const id of ["old", "new"])
    expect(
      container.querySelector(`image[href="/api/driver/jobs/job/artwork?creative_id=${id}"]`),
    ).not.toBeNull();
});

it("shows paying areas and explicitly named exclusions", () => {
  render(
    <JobVisual
      visual={job({
        zones: { target: [{ name: "Wuse II" }], exclusion: [{ name: "Airport restricted area" }] },
      })}
    />,
  );
  expect(screen.getByText("Wuse II")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Avoid" })).toBeInTheDocument();
  expect(screen.getByText("Airport restricted area")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "The advert on your car" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: /Illustration/ })).toBeInTheDocument();
});

it("warns when exclusions are unreadable even if paying areas are available", () => {
  render(<JobVisual visual={job({ zones: { target: [{ name: "Wuse II" }], exclusion: [{}] } })} />);
  expect(screen.getByText("Wuse II")).toBeInTheDocument();
  expect(screen.getByText(/Areas to avoid couldn't be loaded/)).toBeInTheDocument();
});

it("does not imply restrictions are unavailable when the frozen list is explicitly empty", () => {
  render(<JobVisual visual={job({ zones: { target: [{ name: "Wuse II" }], exclusion: [] } })} />);
  expect(screen.queryByText(/Areas to avoid|Avoid:/)).not.toBeInTheDocument();
});
it("shows only the existing frozen target and Avoid shapes above the area chips", () => {
  render(
    <JobVisual
      visual={job({
        zones: {
          target: [{ name: "Wuse", wkt: "POLYGON((7 9,7.5 9,7.5 9.5,7 9))" }],
          exclusion: [{ name: "Restricted", wkt: "POLYGON((7.1 9.1,7.2 9.1,7.2 9.2,7.1 9.1))" }],
        },
      })}
    />,
  );
  expect(screen.getByLabelText("Real job boundaries")).toHaveTextContent("Wuse, Restricted");
});

it("says what couldn't be loaded, and draws no areas, when the job couldn't be read", () => {
  const { container } = render(<JobVisual visual={null} />);
  expect(screen.getByRole("heading", { name: "The advert on your car" })).toBeInTheDocument();
  expect(container.querySelector('image[href^="/api/driver/jobs"]')).toBeNull();
  expect(screen.queryByLabelText("Real job boundaries")).not.toBeInTheDocument();
  expect(screen.getByText(/Your job areas couldn't be loaded/)).toBeInTheDocument();
  expect(screen.getByText(/Areas to avoid couldn't be loaded/)).toBeInTheDocument();
});
