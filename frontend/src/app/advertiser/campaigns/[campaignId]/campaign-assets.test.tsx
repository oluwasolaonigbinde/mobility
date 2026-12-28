import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { CampaignAssets } from "./campaign-assets";
vi.mock("./website-actions", () => ({ saveArtworkWebsite: vi.fn() }));
vi.mock("./creative-status-actions", () => ({
  CreativeStatusActions: () => <input type="file" aria-label="Replace artwork file" />,
}));
vi.mock("./design-change-actions", () => ({
  requestDesignChangeAction: vi.fn(),
  withdrawDesignChangeAction: vi.fn(),
}));
vi.mock("./commercial-actions", () => ({ acceptQuoteAction: vi.fn() }));
const creative = {
  id: "art",
  campaign_id: "campaign",
  name: "Brand wrap.png",
  creative_type: "image",
  placement: "vehicle_exterior",
  stored_file_id: "file",
  asset_source: "managed_file",
  scan_status: "clean",
  asset_url: null,
  mime_type: "image/png",
  width_px: 1000,
  height_px: 500,
  duration_seconds: null,
  checksum: null,
  status: "approved",
  metadata: {},
  created_at: "2026-10-20T09:00:00Z",
  updated_at: "2026-10-20T09:00:00Z",
} as components["schemas"]["CreativeRead"];
function props(overrides = {}) {
  const get = vi.fn().mockImplementation(async (path: string) => ({
    data: path.endsWith("/files/{file_id}")
      ? {
          id: "file",
          original_filename: "Actual uploaded file.pdf",
          created_at: "2026-10-20T09:00:00Z",
        }
      : { creative_id: "art", destination: null, short_path: null },
  }));
  return {
    api: { GET: get } as unknown as ApiClient,
    campaignId: "campaign",
    campaignName: "Wuse lunch rush",
    items: [creative],
    designs: { items: [], replaceable_creative_ids: ["art"] },
    invoices: [],
    canWrite: true,
    locked: false,
    changeAvailable: true,
    available: true,
    reasons: new Map<string, string | undefined>(),
    ...overrides,
  };
}
it("shows current image, upload date, approval and the actual artwork on the van", async () => {
  const { container } = render(await CampaignAssets(props()));
  expect(screen.getByRole("link", { name: "Add another artwork" })).toHaveAttribute(
    "href",
    "/advertiser/campaigns/new?campaignId=campaign&step=artwork",
  );
  const artworkURL = new URL(
    screen.getByRole("img", { name: "Wuse lunch rush artwork" }).getAttribute("src")!,
    window.location.href,
  );
  expect(artworkURL.origin).toBe(window.location.origin);
  expect(artworkURL.pathname).toBe("/api/advertiser/artwork/file");
  expect(container.querySelector("svg image[href='/api/advertiser/artwork/file']")).not.toBeNull();
  // Every fact about an artwork is said once.
  expect(screen.getByText("Uploaded 20 Oct 2026")).toBeInTheDocument();
  expect(screen.getByText("Approved")).toBeInTheDocument();
});
it("shows a linked artwork's website, QR code and download without any scan number", async () => {
  const base = props();
  const get = vi.fn(async (path: string) =>
    path.endsWith("/website")
      ? {
          data: {
            creative_id: "art",
            destination: "https://example.com/order",
            short_path: `/q/${"a".repeat(32)}`,
          },
        }
      : (base.api.GET as unknown as (path: string) => Promise<unknown>)(path),
  );
  render(await CampaignAssets({ ...base, api: { GET: get } as unknown as ApiClient }));
  expect(screen.getByLabelText("Website link")).toHaveValue("https://example.com/order");
  expect(
    screen.getByRole("img", { name: "QR code for this advert's website" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Download QR code" })).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/QR scans|scan totals/);
});
it("uses an honest PDF file tile and neutral preview without a renderer or error", async () => {
  const pdf = {
    ...creative,
    name: "Campaign wrap.pdf",
    creative_type: "pdf",
    mime_type: "application/pdf",
  } as typeof creative;
  const { container } = render(await CampaignAssets(props({ items: [pdf] })));
  expect(screen.getByRole("link", { name: "Open artwork, Campaign wrap.pdf" })).toHaveAttribute(
    "href",
    "/api/advertiser/artwork/file",
  );
  expect(screen.getByText("Actual uploaded file.pdf")).toBeInTheDocument();
  expect(screen.getByText("A PDF can't be shown on the car.")).toBeInTheDocument();
  expect(container.querySelector(".van-preview")).toBeNull();
  expect(container.querySelector("svg image[href='/api/advertiser/artwork/file']")).toBeNull();
  expect(container.querySelector("canvas")).toBeNull();
  expect(document.body).not.toHaveTextContent(/unavailable|couldn't|failed/i);
});
it.each([
  ["can still be changed", {}, true],
  ["is being printed", { locked: true }, false],
  ["belongs to a campaign that is over", { canWrite: false }, false],
])("says the fit is still checked only while the artwork %s", async (_when, change, said) => {
  render(await CampaignAssets(props(change)));
  expect(screen.queryAllByText("Terrax Media checks the fit before printing.")).toHaveLength(
    said ? 1 : 0,
  );
});
it("leaves the van out while there is no file it can show", async () => {
  const waiting = { ...creative, scan_status: "pending" } as typeof creative;
  const { container } = render(await CampaignAssets(props({ items: [waiting] })));
  expect(screen.getByText("Your artwork preview is not available yet.")).toBeInTheDocument();
  expect(container.querySelector(".van-preview")).toBeNull();
});
it("offers an upload to a campaign without artwork, and nothing once it has ended", async () => {
  const { unmount } = render(await CampaignAssets(props({ items: [] })));
  expect(screen.getByRole("link", { name: "Upload artwork" })).toBeInTheDocument();
  unmount();
  render(await CampaignAssets(props({ items: [], canWrite: false })));
  expect(screen.getByText("No artwork yet.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Upload artwork" })).toBeNull();
});
it("hides the website of an ended campaign that never had one", async () => {
  render(await CampaignAssets(props({ canWrite: false })));
  expect(screen.queryByRole("region", { name: "Website and QR code" })).toBeNull();
});
it("offers Change the design, and no replacing or ordinary upload, after production", async () => {
  render(await CampaignAssets(props({ locked: true })));
  expect(screen.getByRole("button", { name: "Change the design" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Add another artwork" })).toBeNull();
  expect(screen.queryByLabelText("Replace artwork file")).toBeNull();
});
it("keeps Change the design off a campaign before production", async () => {
  render(await CampaignAssets(props()));
  expect(screen.queryByRole("region", { name: "Change the design" })).toBeNull();
});
it("says so when the design changes couldn't be loaded", async () => {
  render(await CampaignAssets(props({ locked: true, designs: undefined })));
  expect(screen.getByText(/^Your new design couldn't be loaded\./)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Change the design" })).toBeNull();
});

const change = (over: Partial<components["schemas"]["DesignChangeRead"]> = {}) => ({
  id: "change",
  step: "paid",
  creative_id: "new",
  replaces_creative_id: "art",
  printing_started_at: null,
  ...over,
});
const newDesign = { ...creative, id: "new", name: "New wrap.png", stored_file_id: "new-file" };
const withChange = (over?: Partial<components["schemas"]["DesignChangeRead"]>) =>
  props({
    locked: true,
    items: [newDesign, creative],
    designs: { items: [change(over)], replaceable_creative_ids: [] },
  });
const current = () =>
  new URL(
    screen.getByRole("img", { name: "Wuse lunch rush artwork" }).getAttribute("src")!,
    window.location.origin,
  ).pathname;

it("shows the old design as current until printing starts, then the new one", async () => {
  const { unmount } = render(await CampaignAssets(withChange()));
  expect(current()).toBe("/api/advertiser/artwork/file");
  unmount();
  render(
    await CampaignAssets(
      withChange({ step: "changing_cars", printing_started_at: "2026-12-20T09:00:00Z" }),
    ),
  );
  expect(current()).toBe("/api/advertiser/artwork/new-file");
});
it("gives a new design no website box: it keeps the QR code of the old one", async () => {
  const input = withChange();
  render(await CampaignAssets(input));
  expect(screen.getByText("New design")).toBeInTheDocument();
  const get = input.api.GET as unknown as ReturnType<typeof vi.fn>;
  const websites = get.mock.calls.filter(([path]) => String(path).endsWith("/website"));
  expect(websites).toHaveLength(1);
  expect(screen.getAllByLabelText("Website link")).toHaveLength(1);
});
it("leaves out the design of a closed request", async () => {
  render(await CampaignAssets(withChange({ step: "closed", close_reason: "Not needed now" })));
  expect(screen.queryByText("New wrap.png")).toBeNull();
  expect(screen.getByText("Not needed now")).toBeInTheDocument();
});
it("does not infer production state from a failed authority read", async () => {
  render(await CampaignAssets(props({ changeAvailable: false })));
  expect(screen.getByText(/Artwork changes couldn't be checked/)).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Add another artwork" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Ask Terrax Media to change it" })).toBeNull();
});
it("preserves the actual rejection reason, or a truthful reason-read failure", async () => {
  render(
    await CampaignAssets(
      props({
        items: [{ ...creative, status: "rejected" }],
        reasons: new Map([["art", "Use a higher resolution design."]]),
      }),
    ),
  );
  expect(screen.getByText("Use a higher resolution design.")).toBeInTheDocument();
  expect(screen.getByText("Changes requested")).toBeInTheDocument();
});
it("gives every additional artwork its own private thumbnail and actual upload date", async () => {
  const second = {
    ...creative,
    id: "second",
    name: "Door panel — teal",
    stored_file_id: "second-file",
  };
  const get = vi.fn(
    async (
      path: string,
      options: { params: { path: { file_id?: string; creative_id?: string } } },
    ) => ({
      data: path.endsWith("/files/{file_id}")
        ? {
            id: options.params.path.file_id,
            created_at: "2026-10-19T09:00:00Z",
            original_filename: "Door panel.png",
          }
        : {
            creative_id: options.params.path.creative_id,
            destination: null,
            short_path: null,
          },
    }),
  );
  render(
    await CampaignAssets(
      props({ items: [creative, second], api: { GET: get } as unknown as ApiClient }),
    ),
  );
  const image = screen.getByRole("img", { name: "Door panel — teal artwork" });
  expect(new URL(image.getAttribute("src")!, window.location.origin).pathname).toBe(
    "/api/advertiser/artwork/second-file",
  );
  expect(screen.getAllByText(/Uploaded 19 Oct 2026/).length).toBeGreaterThan(0);
});
