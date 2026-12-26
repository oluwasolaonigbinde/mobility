import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { components } from "@/lib/api/schema";

vi.mock("./commercial-actions", () => ({
  acceptExpeditedWaiverAction: vi.fn(),
  acceptQuoteAction: vi.fn(),
  requestQuoteAction: vi.fn(),
}));

import { CommercialPanel } from "./commercial-panel";
import { requestQuoteAction } from "./commercial-actions";

type Commercial = components["schemas"]["AdvertiserCampaignCommercialRead"];

const CAMPAIGN_ID = "00000000-0000-4000-8000-000000000001";

function commercial(overrides: Partial<Commercial> = {}): Commercial {
  return {
    budget_check: null,
    expedited_waiver_copy: {
      accepted_wording: "I waive the wait.",
      accepted_wording_hash: "h",
      wording_version: "v1",
    },
    financial_authority: null,
    guarantee_fits: true,
    invoices: [],
    production_start: null,
    quote_request: null,
    revisions: [],
    settlements: [],
    terms: null,
    waiver: null,
    ...overrides,
  } as Commercial;
}

function revision(overrides: Partial<Commercial["revisions"][number]> = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000002",
    quote_request_id: "00000000-0000-4000-8000-000000000003",
    campaign_id: CAMPAIGN_ID,
    organization_id: "00000000-0000-4000-8000-000000000004",
    quote_reference: "Q-100",
    revision_number: 2,
    line_items: [
      {
        code: "PRINT",
        description: "Vehicle wrap production",
        kind: "production",
        amount: "100000.00",
      },
    ],
    production_scope: { door_panels: 4, available_from: "2026-10-01" },
    production_cost_amount: "100000.00",
    net_amount: "100000.00",
    tax_rate: "0.0750",
    tax_amount: "7500.00",
    gross_amount: "107500.00",
    currency: "NGN",
    created_at: "2026-09-14T12:00:00Z",
    ...overrides,
  } as Commercial["revisions"][number];
}

describe("CommercialPanel copy", () => {
  it("links to Billing without rendering campaign invoice details", () => {
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({
          invoices: [
            {
              id: "invoice-1",
              invoice_number: "REQ231-INV",
              gross_amount: "12345.67",
            } as Commercial["invoices"][number],
          ],
        })}
      />,
    );
    expect(
      screen.getByRole("link", { name: "View invoices and payments in Billing" }),
    ).toHaveAttribute("href", "/advertiser/billing");
    expect(screen.queryByRole("link", { name: "View invoice" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Pay invoice/ })).toBeNull();
    expect(document.body).not.toHaveTextContent(/REQ231-INV|12,345.67|Invoice history/);
  });
  it.each([
    ["draft", /Your quotation comes after approval\. Send your campaign for review/],
    ["rejected", /Your quotation comes after approval\. Send your campaign for review/],
    ["pending_review", /Terrax Media is reviewing your campaign\. Once it is approved/],
  ])("offers no quotation step on a %s campaign (D220)", (status, sentence) => {
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus={status}
        commercial={commercial({ revisions: [revision()] })}
      />,
    );
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Request custom quotation" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Accept these exact terms" })).toBeNull();
  });

  it.each(["cancelled", "finished"])(
    "shows a waiting quotation on a %s campaign without Accept or a new request",
    (status) => {
      render(
        <CommercialPanel
          campaignId={CAMPAIGN_ID}
          campaignStatus={status}
          commercial={commercial({ revisions: [revision()] })}
        />,
      );
      expect(screen.getByLabelText("Latest quotation for review")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Accept these exact terms" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Request custom quotation" })).toBeNull();
      expect(document.body).not.toHaveTextContent(/comes after approval|reviewing your campaign/);
    },
  );

  it.each(["cancelled", "finished"])(
    "closes an unanswered quotation request on a %s campaign",
    (status) => {
      render(
        <CommercialPanel
          campaignId={CAMPAIGN_ID}
          campaignStatus={status}
          commercial={commercial({
            quote_request: {
              id: "00000000-0000-4000-8000-000000000003",
              request_details: {},
            } as Commercial["quote_request"],
          })}
        />,
      );
      expect(
        screen.getByText("This campaign is closed, so this quotation request is closed too."),
      ).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(/will prepare a quotation/);
    },
  );

  it.each(["approved", "active", "paused"])(
    "offers the quotation request on an open %s campaign",
    (status) => {
      render(
        <CommercialPanel
          campaignId={CAMPAIGN_ID}
          campaignStatus={status}
          commercial={commercial()}
        />,
      );
      expect(screen.getByRole("button", { name: "Request custom quotation" })).toBeInTheDocument();
    },
  );

  it("groups money with kobo and labels VAT as a percentage", () => {
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({ revisions: [revision()] })}
      />,
    );
    expect(screen.getByText("VAT 7.5% · ₦7,500.00")).toBeInTheDocument();
    expect(screen.getAllByText("₦100,000.00").length).toBeGreaterThan(0);
    expect(screen.getByText("₦107,500.00")).toBeInTheDocument();
  });
  it("renders a stored decimal VAT rate without a floating-point tail", () => {
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({
          revisions: [
            revision({ tax_rate: "0.070000", tax_amount: "7000.00", gross_amount: "107000.00" }),
          ],
        })}
      />,
    );
    expect(screen.getByText("VAT 7% · ₦7,000.00")).toBeInTheDocument();
    expect(screen.getByText("₦107,000.00")).toBeInTheDocument();
  });

  it("keeps visible request success through the authoritative commercial refresh", async () => {
    const user = userEvent.setup();
    vi.mocked(requestQuoteAction).mockResolvedValueOnce({
      done: "Quotation requested. Terrax Media will post it here for review.",
    });
    const view = render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial()}
      />,
    );
    await user.type(screen.getByLabelText("Quotation notes"), "Four vehicle placement");
    await user.click(screen.getByRole("button", { name: "Request custom quotation" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Quotation requested");

    view.rerender(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({
          quote_request: { id: "q1", request_details: {} } as Commercial["quote_request"],
        })}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Quotation requested");
    const submitted = vi.mocked(requestQuoteAction).mock.calls[0]?.[1];
    expect(submitted).toBeInstanceOf(FormData);
    expect(submitted?.get("campaign_id")).toBe(CAMPAIGN_ID);
    expect(submitted?.get("notes")).toBe("Four vehicle placement");
  });

  it("keeps the typed notes when the quotation request is refused", async () => {
    vi.mocked(requestQuoteAction).mockClear();
    const user = userEvent.setup();
    vi.mocked(requestQuoteAction).mockResolvedValueOnce({
      error: "We couldn't send your request. Try again.",
    });
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial()}
      />,
    );
    const notes = screen.getByLabelText("Quotation notes");
    await user.type(notes, "Six vehicles from March");
    await user.click(screen.getByRole("button", { name: "Request custom quotation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't send your request. Try again.",
    );
    expect(notes).toHaveValue("Six vehicles from March");
    expect(requestQuoteAction).toHaveBeenCalledTimes(1);
    // Without its script the form must still post to the action, never fall back to a GET.
    expect(notes.closest("form")).toHaveAttribute("action");
  });

  it("tells the advertiser what happens after a quotation request", () => {
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({
          quote_request: { id: "q1", request_details: {} } as Commercial["quote_request"],
        })}
      />,
    );

    expect(screen.getByText("Your quotation, payment and production status")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your request has been received. Our team will prepare a quotation for you to review here.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/immutable|structured revision/i)).not.toBeInTheDocument();
  });

  it("keeps acceptance final and the quoted amounts unchanged", () => {
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({
          quote_request: { id: "q1", request_details: {} } as Commercial["quote_request"],
          revisions: [revision()],
        })}
      />,
    );

    expect(screen.getByRole("button", { name: "Accept these exact terms" })).toBeInTheDocument();
    expect(screen.getByText("Vehicle wrap production")).toBeInTheDocument();
    expect(screen.queryByText("PRINT")).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Type" })).toBeNull();
    expect(screen.getAllByText("₦100,000.00")).toHaveLength(3);
    expect(screen.getByText(/VAT 7.5% · ₦7,500.00/)).toBeInTheDocument();
    expect(screen.getByText("₦107,500.00")).toBeInTheDocument();
    expect(screen.getByText("Pay the full price before printing starts.")).toBeInTheDocument();
    expect(screen.getByText(/2026-10-01/)).toBeInTheDocument();
    expect(
      screen.getByText(
        /I reviewed the scope, dates, every line item, production cost, tax, exact total/,
      ),
    ).toBeInTheDocument();
  });

  it("shows the whole recorded scope as readable text, not JSON", () => {
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({
          quote_request: { id: "q1", request_details: {} } as Commercial["quote_request"],
          revisions: [
            revision({
              production_scope: {
                door_panels: 4,
                wrap: { finish: "matte", sides: ["left", "right"] },
                removal_included: false,
                notes: null,
                extras: [],
              },
            }),
          ],
        })}
      />,
    );

    for (const text of ["Door panels", "4", "Wrap", "Finish", "matte", "left", "right"]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.getByText("Removal included")).toBeInTheDocument();
    expect(screen.getByText("No")).toBeInTheDocument();
    expect(screen.getByText("Not specified")).toBeInTheDocument();
    expect(screen.getByText("Extras")).toBeInTheDocument();
    expect(screen.getByText("None")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/[{}"]/);
  });

  it("keeps the accepted revision visible as an immutable receipt", () => {
    const accepted = {
      ...revision(),
      production_scope: {
        campaign_start_date: "2026-11-03",
        campaign_end_date: "2026-11-17",
      },
      quotation_revision_id: "00000000-0000-4000-8000-000000000002",
      quotation_revision_number: 2,
      standard_production_wait_hours: 24,
      acceptance_method: "in_platform",
      accepted_at: "2026-09-14T12:30:00Z",
    } as Commercial["terms"];
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({ revisions: [revision({ revision_number: 3 })], terms: accepted })}
      />,
    );
    expect(screen.getByText("3 Nov 2026")).toBeInTheDocument();
    expect(screen.getByText("17 Nov 2026")).toBeInTheDocument();

    expect(screen.getByText("Accepted quotation")).toBeInTheDocument();
    expect(screen.getByText("Quote Q-100")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/revision \d/);
    expect(screen.queryByText("Accepted and fixed")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Accept these exact terms/ }),
    ).not.toBeInTheDocument();
  });

  it("labels the accepted funding basis plainly", () => {
    const accepted = {
      ...revision(),
      quotation_revision_id: "00000000-0000-4000-8000-000000000002",
      quotation_revision_number: 2,
      standard_production_wait_hours: 24,
      acceptance_method: "in_platform",
      accepted_at: "2026-09-14T12:30:00Z",
    } as Commercial["terms"];
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({
          terms: accepted,
          financial_authority: {
            authorized_amount: "50000.00",
            currency: "NGN",
          } as Commercial["financial_authority"],
        })}
      />,
    );

    expect(screen.queryByText("How you'll pay")).not.toBeInTheDocument();
    expect(screen.queryByText("Funding authority")).not.toBeInTheDocument();
  });

  it("says budget emails come only from extra charges past the agreed price (D104)", () => {
    const accepted = {
      ...revision(),
      quotation_revision_id: "00000000-0000-4000-8000-000000000002",
      quotation_revision_number: 2,
      standard_production_wait_hours: 24,
      acceptance_method: "in_platform",
      accepted_at: "2026-09-14T12:30:00Z",
    } as Commercial["terms"];
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="approved"
        commercial={commercial({ terms: accepted, budget_check: null })}
      />,
    );
    expect(screen.getByText("Budget alerts")).toBeInTheDocument();
    expect(
      screen.getByText("We’ll email you if extra charges take you past your agreed price."),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/80 %|Not set up yet/);
  });
});

describe("CommercialPanel guarantee", () => {
  const guarantee = { cars: 10, days: 20 };
  const asked = (guarantee: boolean) =>
    ({ id: "q1", request_details: { guarantee } }) as unknown as Commercial["quote_request"];
  const contact = () => screen.queryByRole("link", { name: "Contact Terrax Media" });
  const guaranteed = (over = {}) => revision({ production_scope: { guarantee }, ...over });
  const count = {
    cars: 10,
    days: 20,
    promised_car_days: 200,
    delivered_car_days: 180,
    some_days_hidden: false,
  };
  const show = (props: Partial<Parameters<typeof CommercialPanel>[0]> = {}) =>
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus="active"
        commercial={commercial({ terms: guaranteed() as unknown as Commercial["terms"] })}
        {...props}
      />,
    );

  it("asks for guaranteed cars and days with a tick that says what it costs", async () => {
    vi.mocked(requestQuoteAction).mockClear();
    vi.mocked(requestQuoteAction).mockResolvedValue({ error: "Try again." });
    const user = userEvent.setup();
    show({ commercial: commercial() });
    const tick = screen.getByRole("checkbox", {
      name: "Guarantee the number of cars and days. At least 3 cars. This doubles the price.",
    });
    expect(tick).not.toBeChecked();
    const notes = screen.getByRole("textbox", { name: "Quotation notes" });
    expect(notes).toHaveAttribute("placeholder", "Timing or production notes");
    await user.click(tick);
    expect(notes).toHaveAttribute("placeholder", "How many cars and days do you have in mind?");
    await user.click(screen.getByRole("button", { name: "Request custom quotation" }));
    expect(vi.mocked(requestQuoteAction).mock.calls[0]?.[1].get("guarantee")).toBe("on");
    await screen.findByRole("alert");
    expect(tick).toBeChecked();
  });

  it.each([true, false])("says after the request whether a guarantee was asked for", (yes) => {
    show({ commercial: commercial({ quote_request: asked(yes) }) });
    const said = screen.queryByText("You asked us to guarantee the number of cars and days.");
    expect(Boolean(said)).toBe(yes);
  });

  it("offers no quotation whose guaranteed days no longer fit", () => {
    const revisions = [guaranteed()];
    const accept = () => screen.queryByRole("button", { name: "Accept these exact terms" });
    show({ commercial: commercial({ revisions }) });
    expect(accept()).toBeVisible();
    expect(contact()).toBeNull();
    cleanup();
    show({ commercial: commercial({ revisions, guarantee_fits: false }) });
    expect(accept()).toBeNull();
    expect(contact()!.closest("p")).toHaveTextContent(
      "You can't accept this quotation any more: it guarantees more days than your campaign has left. Contact Terrax Media for a new quotation.",
    );
  });

  it("says when a quotation promises no cars or days", () => {
    show({ commercial: commercial({ quote_request: asked(false), revisions: [revision()] }) });
    expect(
      screen.getByText("This quotation does not promise a number of cars or days."),
    ).toBeVisible();
    expect(document.body).not.toHaveTextContent(/guarantee/i);
  });

  it("says when the guarantee asked for isn't in the quotation, until it is accepted", () => {
    const quote_request = asked(true);
    show({ commercial: commercial({ quote_request, revisions: [revision()] }) });
    expect(screen.getByText(/You asked for a guarantee, but this quotation/)).toBeVisible();
    expect(contact()).toHaveAttribute("href", "/advertiser/help");
    cleanup();
    show({ commercial: commercial({ quote_request, revisions: [guaranteed()] }) });
    expect(document.body).not.toHaveTextContent(/You asked for a guarantee/);
    cleanup();
    const terms = revision() as unknown as Commercial["terms"];
    show({ commercial: commercial({ quote_request, terms }) });
    expect(screen.getByText(/does not promise a number of cars/)).toBeVisible();
    expect(contact()).toBeNull();
  });

  it("says what a quotation guarantees before it is accepted, once and in words", () => {
    show({ commercial: commercial({ revisions: [guaranteed()] }) });
    expect(
      screen.getByText(
        "We guarantee 10 cars for 20 days (200 car-days). If fewer run, your campaign runs longer at no extra cost.",
      ),
    ).toBeVisible();
    expect(document.body).not.toHaveTextContent(/so far|couldn't load/);
    expect(screen.queryByText("Guarantee")).toBeNull();
  });

  it("counts what has run once accepted", () => {
    show({ guarantee: count });
    expect(screen.getByText("180 of 200 car-days so far.")).toBeVisible();
    expect(contact()).toBeNull();
    expect(document.body).not.toHaveTextContent(/hidden|shortened|met/);
    cleanup();
    show({ guarantee: { ...count, delivered_car_days: 200 } });
    expect(screen.getByText("The guarantee has been met.")).toBeVisible();
  });

  it.each([
    ["active", 34],
    ["finished", 34],
    ["finished", 200],
    ["cancelled", 34],
  ])("on %s with %i shown, never says or suggests how hidden days end", (campaignStatus, shown) => {
    show({
      campaignStatus,
      guarantee: { ...count, delivered_car_days: shown, some_days_hidden: true },
    });
    const soFar = campaignStatus === "active" ? " so far." : ".";
    expect(screen.getByText(`${shown} car-days shown${soFar}`)).toBeVisible();
    expect(
      screen.getByText(/^Some days are hidden, and they count towards the guarantee too/),
    ).toBeVisible();
    expect(document.body).not.toHaveTextContent(
      /of 200|less than|settle|The guarantee (was|has been) met/,
    );
    if (campaignStatus !== "finished") return expect(contact()).toBeNull();
    expect(contact()).toHaveAttribute("href", "/advertiser/help");
    expect(contact()!.closest("p")).toHaveTextContent(
      "Contact Terrax Media to confirm whether the guarantee was met.",
    );
  });

  it("says the guarantee once as it stands after the campaign was shortened", () => {
    show({ guarantee: { ...count, days: 17, promised_car_days: 170, delivered_car_days: 3 } });
    expect(
      screen.getByText(/^We guarantee 10 cars for 17 days \(170 car-days\)\. If fewer run/),
    ).toBeVisible();
    expect(screen.getByText("It was 20 days before you shortened the campaign.")).toBeVisible();
    expect(screen.getByText("3 of 170 car-days so far.")).toBeVisible();
    expect(document.body).not.toHaveTextContent(/for 20 days/);
  });

  it("promises nothing more once the campaign has ended", () => {
    show({ campaignStatus: "finished", guarantee: count });
    expect(screen.getByText("We guaranteed 10 cars for 20 days (200 car-days).")).toBeVisible();
    expect(screen.getByText("180 of 200 car-days.")).toBeVisible();
    expect(document.body).not.toHaveTextContent(/runs longer|so far/);
  });

  it.each([
    ["finished", 199, "That is less than we guaranteed. Contact Terrax Media to settle this."],
    ["finished", 200, "The guarantee was met."],
    ["cancelled", 150, undefined],
  ])("once %s with %i car-days and none hidden, says how it ended", (campaignStatus, ran, text) => {
    show({ campaignStatus, guarantee: { ...count, delivered_car_days: ran } });
    expect(Boolean(contact())).toBe(ran === 199);
    if (text) expect(document.body).toHaveTextContent(text);
    else expect(document.body).not.toHaveTextContent(/less than|was met/);
  });

  it.each(["finished", "cancelled"])(
    "claims no guarantee when a %s campaign never took it",
    (at) => {
      show({ campaignStatus: at, commercial: commercial({ revisions: [guaranteed()] }) });
      expect(
        screen.getByText(
          "This quotation offered to guarantee 10 cars for 20 days (200 car-days). It wasn't accepted, so nothing was guaranteed.",
        ),
      ).toBeVisible();
      expect(document.body).not.toHaveTextContent(/We guarantee/);
    },
  );

  it("says when the count can't be read", () => {
    show();
    expect(
      screen.getByText("We couldn't load how many have run. Refresh the page to try again."),
    ).toBeVisible();
  });
});

describe("The offer of an earlier production start", () => {
  const show = (status: string, overrides: Partial<Commercial>) =>
    render(
      <CommercialPanel
        campaignId={CAMPAIGN_ID}
        campaignStatus={status}
        commercial={commercial(overrides)}
      />,
    );
  const offer = () =>
    screen.queryByRole("button", { name: "Agree to an earlier production start" });

  it.each([
    [
      "2026-12-27T14:05:00Z",
      /Printing can start after 27 Dec 2026, 15:05. You can cancel for a refund until then\./,
    ],
    ["2026-12-27T10:00:00Z", /You can cancel for a refund until 27 Dec 2026, 11:00\./],
    [null, /^Printing can start after 27 Dec 2026, 15:05\.$/],
  ])("says when printing can start and until when a refund is given (%s)", (refund_until, line) => {
    show("approved", {
      early_start_available: true,
      printing_from: "2026-12-27T14:05:00Z",
      refund_until,
    });
    expect(screen.getByText(line)).toBeVisible();
    expect(offer()).toBeVisible();
  });

  it("names no time before the price is paid", () => {
    show("approved", { early_start_available: true, printing_from: null, refund_until: null });
    expect(offer()).toBeVisible();
    expect(screen.queryByText(/Printing can start/)).toBeNull();
  });

  it.each([
    ["cancelled", true],
    ["finished", true],
    ["approved", false],
  ])("is not made on a %s campaign when available is %s", (status, early_start_available) => {
    show(status, { early_start_available });
    expect(offer()).toBeNull();
  });
});
