import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const artwork = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ campaignArtworkAction: artwork }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { ActionDialog } from "@/components/staff/action-dialog";
import { ToastProvider } from "@/components/staff/toast";
import { OfferFields } from "./offer-fields";

const select = (name: string) => screen.getByRole("combobox", { name });

beforeEach(() => artwork.mockReset());

it("asks for a campaign first, then lists its approved artwork", async () => {
  artwork.mockResolvedValue({
    items: [
      { id: "a1", name: "Door panel" },
      { id: "a2", name: "Rear window" },
    ],
  });
  render(
    <OfferFields
      campaigns={[
        { id: "c1", label: "Wuse Blitz" },
        { id: "c2", label: "Garki Lunch" },
      ]}
      cars={[
        { id: "v1", label: "KJA-1" },
        { id: "v2", label: "KJA-2" },
      ]}
    />,
  );
  expect(select("Artwork")).toBeDisabled();
  expect(select("Artwork")).toHaveTextContent("Choose a campaign first");
  expect(select("Car")).toHaveValue("");
  expect(artwork).not.toHaveBeenCalled();
  fireEvent.change(select("Campaign"), { target: { value: "c2" } });
  expect(select("Artwork")).toHaveTextContent("Loading…");
  expect(await screen.findByRole("option", { name: "Rear window" })).toBeInTheDocument();
  expect(artwork).toHaveBeenCalledWith("c2");
  expect(select("Artwork")).toBeEnabled();
  expect(select("Artwork")).toHaveValue("");
  expect(screen.getByRole("option", { name: "Choose artwork" })).toBeInTheDocument();
});

it("preselects the only campaign, car and artwork, and sends a fixed campaign hidden", async () => {
  artwork.mockResolvedValue({ items: [{ id: "a1", name: "Door panel" }] });
  const { container } = render(
    <OfferFields campaignId="c9" cars={[{ id: "v1", label: "KJA-1" }]} />,
  );
  expect(screen.queryByRole("combobox", { name: "Campaign" })).toBeNull();
  expect(container.querySelector('input[name="campaign_id"]')).toHaveValue("c9");
  expect(select("Car")).toHaveValue("v1");
  expect(screen.queryByRole("option", { name: "Choose a car" })).toBeNull();
  await screen.findByRole("option", { name: "Door panel" });
  expect(select("Artwork")).toHaveValue("a1");
});

it("says a campaign has no approved artwork, or that its artwork could not load", async () => {
  artwork.mockResolvedValueOnce({ items: [] });
  const { unmount } = render(<OfferFields campaigns={[{ id: "c1", label: "Wuse Blitz" }]} />);
  expect(await screen.findByRole("option", { name: "No approved artwork" })).toBeInTheDocument();
  expect(select("Artwork")).toBeDisabled();
  // No cars given: the page sends its own car.
  expect(screen.queryByRole("combobox", { name: "Car" })).toBeNull();
  unmount();

  artwork.mockResolvedValueOnce({ error: "Couldn't load the artwork." });
  render(<OfferFields campaigns={[{ id: "c1", label: "Wuse Blitz" }]} />);
  expect(
    await screen.findByRole("option", { name: "Couldn't load the artwork." }),
  ).toBeInTheDocument();
});

it("ignores artwork that arrives after the campaign changed", async () => {
  let finish: (value: unknown) => void = () => {};
  artwork
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    .mockResolvedValueOnce({ items: [{ id: "b1", name: "Bonnet" }] });
  render(
    <OfferFields
      campaigns={[
        { id: "c1", label: "Wuse Blitz" },
        { id: "c2", label: "Garki Lunch" },
      ]}
    />,
  );
  fireEvent.change(select("Campaign"), { target: { value: "c1" } });
  fireEvent.change(select("Campaign"), { target: { value: "c2" } });
  await screen.findByRole("option", { name: "Bonnet" });
  finish({ items: [{ id: "x1", name: "Old artwork" }] });
  await Promise.resolve();
  expect(screen.queryByRole("option", { name: "Old artwork" })).toBeNull();
});

it("keeps the offer unsent while the artwork is loading, so nobody is told to choose it", async () => {
  let finish: (value: unknown) => void = () => {};
  artwork.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  render(
    <ToastProvider>
      <ActionDialog
        label="Offer a job"
        title="Offer Emeka a job"
        confirmLabel="Send offer"
        action={vi.fn()}
      >
        <OfferFields campaignId="c9" />
      </ActionDialog>
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Offer a job" }));
  const send = await screen.findByRole("button", { name: "Send offer" });
  await waitFor(() => expect(send).toBeDisabled());
  finish({ items: [{ id: "a1", name: "Door panel" }] });
  await screen.findByRole("option", { name: "Door panel" });
  await waitFor(() => expect(send).toBeEnabled());
  fireEvent.click(send);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Choose a date and time for 'Offer expires'.",
  );
});
