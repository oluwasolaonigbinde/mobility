import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

async function login(page: Page, email: string, password: string, destination: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`**/${destination}`);
}

async function advertiserNavigation(page: Page, label: string) {
  const menu = page.getByRole("button", { name: "Open menu", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: label, exact: true }).click();
}

async function openCampaignDetails(page: Page) {
  if ((await page.locator("#details").getAttribute("open")) === null) {
    await page.locator("#details > summary").click();
  }
}

async function adminCampaign(page: Page, name: string) {
  const session = (await page.context().cookies()).find(
    (cookie) => cookie.name === "mobility_session",
  );
  const response = await page.request.get(
    `${process.env.E2E_API_BASE_URL ?? "http://localhost:8000"}/api/v1/admin/campaigns?q=${encodeURIComponent(name)}`,
    { headers: { Authorization: `Bearer ${session!.value}` } },
  );
  expect(response.ok()).toBe(true);
  const campaign = (await response.json()).items.find(
    (item: { name: string }) => item.name === name,
  );
  expect(campaign).toBeTruthy();
  await page.goto(`/admin/campaigns/${campaign.id}?tab=money`);
  return campaign;
}

test("admin can discover campaign commercial billing", async ({ page }) => {
  await login(page, "admin@demo.mobility.local", "DemoAdmin12345!", "admin");
  // The staff menu is the rail on desktop and a drawer on a phone.
  const menu = async () => {
    const open = page.getByRole("button", { name: "Open menu" });
    if (await open.isVisible()) await open.click();
    return page.getByRole("navigation", { name: "Staff menu" }).filter({ visible: true });
  };
  await (await menu()).getByRole("link", { name: /^Finance/ }).click();
  await page.waitForURL("**/admin/finance");
  // The Dashboard reads every money source's oldest rows before it shows.
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible({
    timeout: 15_000,
  });
  await (await menu()).getByRole("link", { name: /^Advertiser payments/ }).click();
  await expect(page.getByRole("heading", { name: "Advertiser payments", exact: true })).toBeVisible(
    { timeout: 15_000 },
  );
  await page.getByRole("link", { name: /^Invoices/ }).click();
  await expect(page).toHaveURL(/tab=invoices/);
  // Each campaign's money lives on its Money tab.
  await adminCampaign(page, "Marula Kitchens — Abuja Lunch Routes");
  const quotation = page.getByRole("region", { name: "Quotation" });
  await expect(quotation.getByText("Accepted", { exact: true })).toBeVisible();
});

test("admin company update persists and is visible to the advertiser", async ({ page }) => {
  const billingContact = `Billing E2E ${Date.now()}`;
  await login(page, "admin@demo.mobility.local", "DemoAdmin12345!", "admin");
  const campaign = await adminCampaign(page, "Marula Kitchens — Abuja Lunch Routes");
  await page.goto(`/admin/companies/${campaign.organization.id}`);
  await page.getByRole("button", { name: "Edit details" }).click();
  const edit = page.getByRole("dialog", { name: "Edit details" });
  await edit.getByLabel("Billing contact").fill(billingContact);
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Details saved" })).toBeVisible({
    timeout: 20_000,
  });
  await page.reload();
  await expect(page.getByRole("region", { name: "Overview" })).toContainText(billingContact);

  await page.context().clearCookies();
  await login(page, "advertiser@demo.mobility.local", "DemoAdvertiser12345!", "advertiser");
  await page.goto("/advertiser/account");
  await expect(page.getByRole("group", { name: "Billing contact" }).getByLabel("Name")).toHaveValue(
    billingContact,
  );
});

test("advertiser sees canonical company, billing and accepted terms", async ({ page }) => {
  await login(page, "advertiser@demo.mobility.local", "DemoAdvertiser12345!", "advertiser");
  await advertiserNavigation(page, "Account");
  await expect(page.getByRole("heading", { name: "Company details", exact: true })).toBeVisible();
  await expect(page.getByLabel("Legal or trading name")).toHaveValue("Marula Kitchens");
  await advertiserNavigation(page, "Billing");
  await expect(page.getByRole("heading", { name: "Invoice history" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "To pay", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Payments", exact: true })).toBeVisible();
  await page.goto("/advertiser/campaigns");
  await page
    .getByRole("table")
    .getByRole("link", { name: "Marula Kitchens — Abuja Lunch Routes" })
    .click();
  await page.waitForURL(/\/campaigns\/[a-f0-9-]{36}/);
  await openCampaignDetails(page);
  const quotationSection = page.locator("#quotation");
  await expect(quotationSection.getByRole("heading", { name: /^Quotation / })).toBeVisible();
  await expect(quotationSection.getByText("Accepted", { exact: true })).toBeVisible();
  // Invoices stay in Billing; the campaign shows its budget.
  await expect(page.getByRole("heading", { name: "Budget", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Invoices", exact: true })).toHaveAttribute(
    "href",
    /\/advertiser\/billing#campaign-[0-9a-f-]{36}$/,
  );
});

test("quotation acceptance and invoice facts survive role changes and reloads", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const campaignName = `Commercial E2E ${testInfo.project.name} ${Date.now()}`;
  const quoteReference = `QUOTE-${randomUUID()}`;

  await login(page, "advertiser@demo.mobility.local", "DemoAdvertiser12345!", "advertiser");
  const session = (await page.context().cookies()).find(
    (cookie) => cookie.name === (process.env.SESSION_COOKIE_NAME ?? "mobility_session"),
  );
  expect(session, "advertiser login must set the session cookie").toBeTruthy();
  const apiBase = process.env.E2E_API_BASE_URL ?? "http://localhost:8000";
  const advertiserHeaders = { Authorization: `Bearer ${session!.value}` };
  const created = await page.request.post(`${apiBase}/api/v1/advertiser/campaigns`, {
    headers: advertiserHeaders,
    data: {
      name: campaignName,
      status: "draft",
      budget_amount: "1000000.00",
      cars_wanted: 2,
      start_at: new Date(Date.now() + 86_400_000).toISOString(),
      end_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    },
  });
  expect(created.ok(), "isolated billing campaign setup must succeed").toBe(true);
  const campaignId = ((await created.json()) as { id: string }).id;
  // D220: the quotation comes after staff approve the campaign, so it is sent for review
  // with a target area and approved through the API first.
  const zone = await page.request.post(
    `${apiBase}/api/v1/advertiser/campaigns/${campaignId}/zones`,
    {
      headers: advertiserHeaders,
      data: {
        name: "Billing target area",
        zone_type: "target",
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [7.45, 9.05],
              [7.5, 9.05],
              [7.5, 9.1],
              [7.45, 9.1],
              [7.45, 9.05],
            ],
          ],
        },
      },
    },
  );
  expect(zone.ok(), "target area setup must succeed").toBe(true);
  const submitted = await page.request.post(
    `${apiBase}/api/v1/advertiser/campaigns/${campaignId}/submit`,
    { headers: advertiserHeaders },
  );
  expect(submitted.ok(), "submitting the campaign for review must succeed").toBe(true);
  await page.context().clearCookies();
  await login(page, "admin@demo.mobility.local", "DemoAdmin12345!", "admin");
  const staffSession = (await page.context().cookies()).find(
    (cookie) => cookie.name === (process.env.SESSION_COOKIE_NAME ?? "mobility_session"),
  );
  const approved = await page.request.post(
    `${apiBase}/api/v1/admin/campaigns/${campaignId}/approve`,
    { headers: { Authorization: `Bearer ${staffSession!.value}` } },
  );
  expect(approved.ok(), "approving the campaign must succeed").toBe(true);
  await page.context().clearCookies();
  await login(page, "advertiser@demo.mobility.local", "DemoAdvertiser12345!", "advertiser");
  await page.goto(`/advertiser/campaigns/${campaignId}`);
  await expect(page.getByRole("heading", { name: campaignName })).toBeVisible();
  // D241: approval asks for the quotation by itself.
  await expect(page.locator("#quotation").getByText("You asked for 2 cars.")).toBeVisible();

  await page.context().clearCookies();
  await login(page, "admin@demo.mobility.local", "DemoAdmin12345!", "admin");
  await adminCampaign(page, campaignName);
  await page.getByRole("button", { name: "Write quotation" }).click();
  const write = page.getByRole("dialog", { name: `Quotation for ${campaignName}` });
  await write.getByLabel("Quotation reference").fill(quoteReference);
  await write.getByLabel("Service").fill("Vehicle media placement");
  await expect(write.getByLabel("Number of campaigns")).toHaveValue("1");
  await write.getByLabel("Price each before VAT (₦)").fill("100000");
  await expect(write.getByLabel("VAT (%)")).toHaveValue("7.5");
  // The quotation's own campaign dates, which the invoice repeats.
  await write.getByLabel("Starts").fill("2026-10-01");
  await write.getByLabel("Ends").fill("2026-10-31");
  await expect(write).toContainText(
    "The advertiser must pay the full price before printing starts.",
  );
  await write.getByRole("button", { name: "Send quotation" }).click();
  await expect(write).toBeHidden();
  // Staff see the quotation's state and figures; its reference stays in the dialog.
  const sent = page.getByRole("region", { name: "Quotation" });
  await expect(sent.getByText("Sent", { exact: true })).toBeVisible();
  await expect(sent.getByText("₦107,500.00")).toBeVisible();

  await page.context().clearCookies();
  await login(page, "advertiser@demo.mobility.local", "DemoAdvertiser12345!", "advertiser");
  await page.goto("/advertiser/campaigns?group=setup");
  await page.getByRole("table").getByRole("link", { name: campaignName }).click();
  // The quotation stays under the campaign's name until it is accepted and paid for.
  const quotation = page.locator("#quotation");
  await expect(
    quotation.getByRole("heading", { name: `Quotation ${quoteReference}` }),
  ).toBeVisible();
  await expect(quotation.getByText("For you to accept", { exact: true })).toBeVisible();
  await expect(
    quotation.getByText("Vehicle media placement").locator("..").getByText("₦100,000.00"),
  ).toBeVisible();
  await expect(quotation.getByText("Includes ₦0.00 production cost")).toBeVisible();
  await expect(
    quotation.getByText("Subtotal", { exact: true }).locator("..").getByText("₦100,000.00"),
  ).toBeVisible();
  await expect(quotation.getByText("₦7,500.00")).toBeVisible();
  await expect(quotation.getByText("₦107,500.00")).toBeVisible();
  await expect(quotation.getByText("Pay the full price before printing starts.")).toBeVisible();
  await expect(
    quotation.getByText("This quotation does not promise a number of cars or days."),
  ).toBeVisible();
  const quotationWidth = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(quotationWidth.document, "Quotation details must fit the viewport").toBeLessThanOrEqual(
    quotationWidth.viewport,
  );
  const acceptance = page.getByRole("checkbox", { name: /I reviewed the scope.*revision 1\./ });
  await expect(acceptance).toBeVisible();
  await acceptance.check();
  await page.getByRole("button", { name: "Accept quotation" }).click();
  // D241: accepting leads straight to the invoice to pay.
  await page.waitForURL(/\/advertiser\/billing\/[0-9a-f-]{36}\/invoices\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Invoice", exact: true })).toBeVisible();
  await page.goto(`/advertiser/campaigns/${campaignId}`);
  await expect(quotation.getByText("Accepted", { exact: true })).toBeVisible();
  // Everything the quotation says: prices, payment, guarantee, what is produced and its dates.
  const facts = quotation.locator("dl").first().locator("..");
  const acceptedFacts = await facts.innerText();
  await page.reload();
  await expect(quotation.getByText("Accepted", { exact: true })).toBeVisible();
  await expect(
    quotation.getByRole("heading", { name: `Quotation ${quoteReference}` }),
  ).toBeVisible();
  expect(acceptedFacts).toContain("Pay the full price before printing starts.");
  expect(acceptedFacts).toContain("This quotation does not promise a number of cars or days.");
  expect(acceptedFacts).toContain("What we'll produce");
  await expect(facts).toHaveText(acceptedFacts, { useInnerText: true });

  await page.context().clearCookies();
  await login(page, "admin@demo.mobility.local", "DemoAdmin12345!", "admin");
  await adminCampaign(page, campaignName);
  // Acceptance issued the invoice: staff go straight to recording the payment.
  await expect(page.getByRole("button", { name: "Open invoice" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Issue invoice" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Record payment" })).toBeVisible();

  await page.context().clearCookies();
  await login(page, "advertiser@demo.mobility.local", "DemoAdvertiser12345!", "advertiser");
  await page.goto("/advertiser/billing");
  const history = page.getByRole("region", { name: "Invoice history" });
  const showAll = history.getByRole("button", { name: "Show all" });
  if (await showAll.isVisible()) await showAll.click();
  const row = history.getByRole("listitem").filter({ hasText: campaignName });
  await expect(row.getByText(/^Invoice /)).toBeVisible();
  await row.getByRole("link", { name: campaignName }).click();
  await expect(page.getByRole("heading", { name: "Invoice", exact: true })).toBeVisible();
  await expect(page.getByText("1 October 2026 – 31 October 2026 (31 days)")).toBeVisible();
  await expect(
    page.getByText("Invoice total (VAT inclusive)").locator("..").getByText("₦107,500.00"),
  ).toBeVisible();
});
