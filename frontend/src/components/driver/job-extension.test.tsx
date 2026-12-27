import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { JobExtension } from "./job-extension";

const mocks = vi.hoisted(() => ({ stop: vi.fn() }));
vi.mock("@/app/driver/(portal)/assignments/actions", () => ({ stopJobAction: mocks.stop }));

const view = {
  jobId: "00000000-0000-4000-8000-000000000001",
  message: "Your job now runs to 28 February.",
  stop: {
    button: "Stop on 31 January instead",
    label: "Stop on 31 January",
    until: "You can choose this until Fri 15 Jan, 09:00.",
    confirm: "Your job will end on 31 January. You can't undo this.",
    stopsAt: "2027-01-31T17:00:00Z",
  },
};

beforeEach(() => mocks.stop.mockReset().mockResolvedValue({}));

it("stops the job on the date shown, only after the driver confirms", async () => {
  const user = userEvent.setup();
  render(<JobExtension view={view} />);
  await user.click(screen.getByRole("button", { name: "Stop on 31 January instead" }));
  const dialog = screen.getByRole("alertdialog");
  expect(dialog).toHaveTextContent("Your job will end on 31 January. You can't undo this.");
  await user.click(screen.getByRole("button", { name: "Keep this job" }));
  expect(mocks.stop).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Stop on 31 January instead" }));
  await user.click(screen.getByRole("button", { name: "Stop on 31 January" }));
  await waitFor(() => expect(mocks.stop).toHaveBeenCalledWith(view.jobId, "2027-01-31T17:00:00Z"));
});

it("says why a stop was refused, even when the page has nothing left to stop", async () => {
  mocks.stop.mockResolvedValue({ error: "The date you can stop on has changed." });
  const user = userEvent.setup();
  const { rerender } = render(<JobExtension view={view} />);
  await user.click(screen.getByRole("button", { name: "Stop on 31 January instead" }));
  await user.click(screen.getByRole("button", { name: "Stop on 31 January" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("has changed");

  rerender(<JobExtension view={null} />);
  expect(screen.getByRole("alert")).toHaveTextContent("has changed");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("says the job has ended once a stop leaves nothing on the page", async () => {
  const user = userEvent.setup();
  const now = {
    ...view,
    stop: { ...view.stop, button: "Stop now instead", label: "Stop now", stopsAt: null },
  };
  const { rerender } = render(<JobExtension view={now} />);
  await user.click(screen.getByRole("button", { name: "Stop now instead" }));
  await user.click(screen.getByRole("button", { name: "Stop now" }));
  await waitFor(() => expect(mocks.stop).toHaveBeenCalledWith(view.jobId, null));

  rerender(<JobExtension view={null} />);
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Your job has ended. Trips you already drove are still paid.",
  );
});

it("doesn't say the job has ended when it stops on a later date and can't be read", async () => {
  const user = userEvent.setup();
  const { container, rerender } = render(<JobExtension view={view} />);
  await user.click(screen.getByRole("button", { name: "Stop on 31 January instead" }));
  await user.click(screen.getByRole("button", { name: "Stop on 31 January" }));
  await waitFor(() => expect(screen.getByRole("button")).toBeEnabled());
  expect(mocks.stop).toHaveBeenCalledOnce();

  rerender(<JobExtension view={null} />);
  expect(container).toBeEmptyDOMElement();
});

it("shows nothing for a job that was never carried on", () => {
  const { container } = render(<JobExtension view={null} />);
  expect(container).toBeEmptyDOMElement();
});

it("offers no stop once the driver has chosen", () => {
  render(<JobExtension view={{ ...view, stop: null }} />);
  expect(screen.getByText(view.message)).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
