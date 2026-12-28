import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { test, expect, type Page } from "@playwright/test";
import type { components } from "../src/lib/api/schema";

/**
 * Full advertiser journey against the real stack (Next.js BFF + FastAPI +
 * Postgres seeded with demo data): login → campaigns list → create-campaign
 * wizard → detail page → status transition.
 *
 * Prereq: backend running (`docker compose up -d` + migrations + demo seed).
 */

const ARTWORK = "public/brand/terrax/terrax-mark.jpg";
const ADVERTISER = {
  email: "advertiser@demo.mobility.local",
  password: "DemoAdvertiser12345!",
};

const ADMIN = {
  email: "admin@demo.mobility.local",
  password: "DemoAdmin12345!",
};

/** A seeded login that holds Operations alone. */
const OPERATIONS = {
  email: "ibrahim.danjuma@terraxmedia.com",
  password: "TerraxRoutes2026!",
};

const COMPOSE_FILE = resolve(__dirname, "../../docker-compose.yml");

function cleanupE2ECampaign(campaignId: string | undefined, campaignName: string) {
  const databaseContainer = process.env.E2E_DATABASE_CONTAINER;
  const databaseName = process.env.E2E_DATABASE_NAME ?? "mobility";
  const sql = `
SET session_replication_role = replica;
DELETE FROM production_starts WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid;
DELETE FROM expedited_production_waivers WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid;
DELETE FROM financial_authorization_allocations
WHERE authorization_id IN (
  SELECT id FROM campaign_financial_authorizations
  WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid
);
DELETE FROM campaign_financial_authorizations
WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid;
WITH paid AS (
  DELETE FROM receipt_allocations
  WHERE commercial_terms_id IN (
    SELECT id FROM commercial_terms WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid
  )
  RETURNING receipt_id
), events AS (
  DELETE FROM receipt_lifecycle_events WHERE receipt_id IN (SELECT receipt_id FROM paid)
)
DELETE FROM payment_receipts WHERE id IN (SELECT receipt_id FROM paid);
-- Accepting the terms issues the invoice; with the checks off above, leaving it would
-- orphan an issued invoice that every outstanding-invoice total then fails on.
DELETE FROM invoice_corrections
WHERE invoice_id IN (SELECT id FROM invoices WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid);
DELETE FROM payment_checkout_intents
WHERE commercial_terms_id IN (
  SELECT id FROM commercial_terms WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid
);
DELETE FROM invoices WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid;
DELETE FROM commercial_terms WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid;
DELETE FROM commercial_quotation_revisions WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid;
DELETE FROM commercial_quote_requests WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid;
DELETE FROM creative_review_events
WHERE creative_id IN (
  SELECT id FROM campaign_creatives WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid
);
DELETE FROM campaign_creatives WHERE campaign_id = NULLIF(:'campaign_id', '')::uuid;
DELETE FROM campaign_review_events
WHERE campaign_id IN (
  SELECT c.id
  FROM campaigns c
  JOIN advertiser_organizations o ON o.id = c.organization_id
  WHERE o.billing_email = 'accounts@marulakitchens.ng'
    AND c.name = :'campaign_name'
    AND (
      NULLIF(:'campaign_id', '') IS NULL
      OR c.id = NULLIF(:'campaign_id', '')::uuid
    )
);
DELETE FROM campaigns c
USING advertiser_organizations o
WHERE c.organization_id = o.id
  AND o.billing_email = 'accounts@marulakitchens.ng'
  AND c.name = :'campaign_name'
  AND (
    NULLIF(:'campaign_id', '') IS NULL
    OR c.id = NULLIF(:'campaign_id', '')::uuid
  );
RESET session_replication_role;

SELECT 1 / CASE WHEN count(*) = 0 THEN 1 ELSE 0 END
FROM campaigns c
JOIN advertiser_organizations o ON o.id = c.organization_id
WHERE o.billing_email = 'accounts@marulakitchens.ng'
  AND c.name = :'campaign_name';
`;
  execFileSync(
    "docker",
    databaseContainer
      ? [
          "exec",
          "-i",
          databaseContainer,
          "psql",
          "-v",
          "ON_ERROR_STOP=1",
          "-v",
          `campaign_id=${campaignId ?? ""}`,
          "-v",
          `campaign_name=${campaignName}`,
          "-U",
          "mobility",
          "-d",
          databaseName,
        ]
      : [
          "compose",
          "-f",
          COMPOSE_FILE,
          "exec",
          "-T",
          "db",
          "psql",
          "-v",
          "ON_ERROR_STOP=1",
          "-v",
          `campaign_id=${campaignId ?? ""}`,
          "-v",
          `campaign_name=${campaignName}`,
          "-U",
          "mobility",
          "-d",
          databaseName,
        ],
    { input: sql, stdio: ["pipe", "pipe", "pipe"] },
  );
}

async function loginAsAdvertiser(page: Page) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(ADVERTISER.email);
  await page.getByLabel("Password").fill(ADVERTISER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/advertiser");
}

async function loginAsAdmin(page: Page) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(ADMIN.email);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/admin");
}

async function loginAsOperations(page: Page) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(OPERATIONS.email);
  await page.getByLabel("Password").fill(OPERATIONS.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/admin/operations");
}

/** The API as the person signed in on the page. */
async function signedInApi(page: Page) {
  const session = (await page.context().cookies()).find(
    (cookie) => cookie.name === (process.env.SESSION_COOKIE_NAME ?? "mobility_session"),
  );
  expect(session, "login must set the session cookie").toBeTruthy();
  const api = `${process.env.E2E_API_BASE_URL ?? "http://localhost:8000"}/api/v1`;
  const headers = { Authorization: `Bearer ${session!.value}` };
  return async <T>(method: "GET" | "POST", path: string, data?: object) => {
    const response = await page.request.fetch(`${api}${path}`, { method, headers, data });
    expect(response.ok(), `payment setup must succeed: ${path}`).toBe(true);
    return (await response.json()) as T;
  };
}

/**
 * The whole price paid by transfer and its funding approved by staff, then the advertiser's
 * agreement to start inside the 24-hour window.
 */
async function payInFull(page: Page, campaignId: string) {
  await loginAsAdmin(page);
  const staff = await signedInApi(page);
  const request = await staff<{ id: string }>(
    "POST",
    `/admin/campaigns/${campaignId}/quote-request`,
    {},
  );
  const quote = await staff<{ id: string }>(
    "POST",
    `/admin/quote-requests/${request.id}/revisions`,
    {
      quote_reference: `QUOTE-${randomUUID()}`,
      currency: "NGN",
      line_items: [
        { code: "MEDIA", description: "Vehicle media", kind: "media", amount: "100000.00" },
      ],
      production_scope: { wrap: "full" },
      tax_rate: "0.075",
    },
  );
  const terms = await staff<components["schemas"]["CommercialTermsRead"]>(
    "POST",
    `/admin/quotations/${quote.id}/accept-external`,
    {
      acceptance_method: "external_recorded",
      external_accepted_at: new Date(Date.now() - 60_000).toISOString(),
      external_acceptance_reference: "Signed order",
    },
  );
  const transfer = await staff<components["schemas"]["ManualTransferResult"]>(
    "POST",
    "/admin/billing/manual-transfers",
    {
      organization_id: terms.organization_id,
      commercial_terms_id: terms.id,
      external_transaction_id: `E2E-${randomUUID()}`,
      observed_amount: terms.gross_amount,
      expected_amount: terms.gross_amount,
      currency: terms.currency,
      payer_name: "Marula Kitchens",
      evidence_reference: "E2E bank advice",
      observed_at: new Date(Date.now() - 60_000).toISOString(),
    },
  );
  expect(transfer.matched, "the transfer must pay the whole invoice").toBe(true);
  await staff("POST", `/admin/campaigns/${campaignId}/financial-authority`, {
    max_driver_liability: "50000.00",
    reason: "Paid in full",
  });

  await loginAsAdvertiser(page);
  const advertiser = await signedInApi(page);
  const { expedited_waiver_copy: copy } = await advertiser<
    components["schemas"]["AdvertiserCampaignCommercialRead"]
  >("GET", `/advertiser/campaigns/${campaignId}/commercial`);
  await advertiser("POST", `/advertiser/campaigns/${campaignId}/expedited-waiver`, copy);
}

/** CI's browser stack has no worker, so the virus check runs here; a worker may get there first. */
function scanUploads() {
  if (process.env.E2E_DATABASE_CONTAINER) return; // That stack runs its own worker.
  const script = "frontend/e2e/support/scan-uploads.py";
  const scan = spawnSync("docker", ["compose", "exec", "-T", "api", "python", script], {
    cwd: resolve(process.cwd(), ".."),
    encoding: "utf8",
    env: process.env,
  });
  expect(scan.status, `the upload's virus check must run: ${scan.stderr}`).toBe(0);
}

async function openCampaignSection(page: Page, id: "details" | "manage") {
  if ((await page.locator(`#${id}`).getAttribute("open")) === null) {
    await page.locator(`#${id} > summary`).click();
  }
}

// Only booleans reach assertion diagnostics: an invalid aggregate may contain
// private values, including in unexpected keys or in place of scalar fields.
function requireAggregate(condition: boolean, field: string) {
  expect(condition, `Invalid aggregate projection: ${field}`).toBe(true);
}

const aggregateUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
function hasNoProhibitedAggregateFields(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(hasNoProhibitedAggregateFields);
  if (typeof value !== "object" || value === null) return true;
  return Object.entries(value).every(([key, child]) => {
    const normalized = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
    // Approved organization/campaign/area IDs and report periods are validated
    // separately. This guard applies to aggregate responses, never live maps.
    const prohibited =
      /^(?:(?:driver|vehicle|user|profile|person|trip|assignment)_?ids?|drivers|vehicles|users|profiles|trips_by_driver|email|email_address|phone|phone_number|first_name|last_name|full_name|address|bank_account|account_number|password|token|access_token|refresh_token|authorization|cookie|cookies|gps|raw_gps|latitude|longitude|lat|lng|lon|coordinates|geometry|location|locations|position|positions|points|raw_points|fixes|samples|route|routes|trail|created_at|recorded_at|started_at|ended_at|timestamp|timestamps)$/;
    return !prohibited.test(normalized) && hasNoProhibitedAggregateFields(child);
  });
}

test("advertiser sees only governed tenant aggregates and its campaign performance", async ({
  page,
}) => {
  await loginAsAdvertiser(page);
  await expect(page.getByRole("heading", { name: /Marula Kitchens/, level: 1 })).toBeVisible({
    timeout: 20_000,
  });
  const session = (await page.context().cookies()).find(
    (cookie) => cookie.name === (process.env.SESSION_COOKIE_NAME ?? "mobility_session"),
  );
  expect(session, "advertiser login must set the session cookie").toBeTruthy();
  const apiBase = process.env.E2E_API_BASE_URL ?? "http://localhost:8000";
  const headers = { Authorization: `Bearer ${session!.value}` };
  const meResponse = await page.request.get(`${apiBase}/api/v1/me`, { headers });
  expect(meResponse.status()).toBe(200);
  const me = (await meResponse.json()) as components["schemas"]["MeResponse"];
  const organization = me.advertiser_organization;
  if (!organization) throw new Error("The advertiser has no authenticated company");
  requireAggregate(aggregateUuid(organization.id), "authenticated organization ID");
  const fixture = spawnSync(
    "docker",
    [
      "compose",
      "exec",
      "-T",
      "api",
      "python",
      "frontend/e2e/support/read-advertiser-cohort.py",
      organization.id,
    ],
    { cwd: resolve(process.cwd(), ".."), encoding: "utf8", env: process.env },
  );
  if (fixture.status !== 0) throw new Error("The isolated numeric cohort proof was unavailable");
  let cohort: { trips: number; cars: number };
  try {
    cohort = JSON.parse(
      fixture.stdout
        .trim()
        .split("\n")
        .findLast((line) => line.startsWith("{")) ?? "{}",
    );
  } catch {
    throw new Error("The isolated numeric cohort proof was invalid");
  }
  expect(Number.isSafeInteger(cohort.cars)).toBe(true);
  expect(cohort.cars).toBeGreaterThanOrEqual(3);
  expect(Number.isSafeInteger(cohort.trips)).toBe(true);
  const name = "Marula Kitchens — Abuja Lunch Routes";
  const card = page.locator(".portal-card").filter({
    has: page.getByRole("heading", { name, exact: true }),
  });
  await expect(card).toHaveCount(1);
  const link = await card.getByRole("link", { name, exact: true }).getAttribute("href");
  const campaignId = link?.split("/").at(-1);
  if (!aggregateUuid(campaignId))
    throw new Error("The named Home campaign has no valid campaign link");
  const reportResponse = await page.request.get(
    `${apiBase}/api/v1/advertiser/campaigns/${campaignId}/report`,
    { headers },
  );
  expect(reportResponse.status()).toBe(200);
  const report = await reportResponse.json();
  requireAggregate(report.campaign_id === campaignId, "named Home campaign binding");
  requireAggregate(hasNoProhibitedAggregateFields(report), "no private aggregate fields");
  const performance = card.getByRole("region", { name: "Campaign performance", exact: true });
  const views = performance
    .getByText("Estimated views", { exact: true })
    .locator("..")
    .locator("dd");
  // A withheld or unavailable daily window exposes no whole-campaign total.
  if (
    !(await performance
      .getByRole("img", { name: "Estimated views per day; daily figures below" })
      .count())
  ) {
    await expect(views).toHaveText("—");
  } else {
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Lagos",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    const end = Date.parse(`${today}T00:00:00+01:00`);
    const dailyResponse = await page.request.get(
      `${apiBase}/api/v1/advertiser/campaigns/${campaignId}/daily-metrics?start_at=${encodeURIComponent(new Date(end - 7 * 86400000).toISOString())}&end_at=${encodeURIComponent(new Date(end).toISOString())}&limit=7`,
      { headers },
    );
    expect(dailyResponse.status()).toBe(200);
    const daily = (await dailyResponse.json()) as components["schemas"]["DailyMetricsResponse"];
    // The performance report carries no period; the campaign's own start bounds the window.
    const campaignResponse = await page.request.get(
      `${apiBase}/api/v1/advertiser/campaigns/${campaignId}`,
      { headers },
    );
    expect(campaignResponse.status()).toBe(200);
    const campaign =
      (await campaignResponse.json()) as components["schemas"]["AdvertiserCampaignRead"];
    if (!campaign.start_at) throw new Error("The running Home campaign has no start date");
    const startDay = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Lagos",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(campaign.start_at));
    const released = daily.items.filter((d) => d.date >= startDay);
    expect(released.length).toBeGreaterThan(0);
    const allReleased = released.every(
      (d) => d.status === "released" && d.estimated_impressions !== null,
    );
    expect(allReleased).toBe(true);
    const total = released.reduce((n, d) => n + Number(d.estimated_impressions), 0);
    await expect(views).toHaveText(new Intl.NumberFormat("en-NG").format(Math.round(total)));
  }
  await expect(page.getByRole("heading", { name: "On the road now", exact: true })).toBeVisible();
  await expect(page.getByText("Estimated ad exposure", { exact: true })).toHaveCount(0);
});

test("signed-out users are redirected to login", async ({ page }) => {
  await page.goto("/advertiser/campaigns");
  await page.waitForURL("**/login?from=%2Fadvertiser%2Fcampaigns");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("login rejects bad credentials without leaking detail", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(ADVERTISER.email);
  await page.getByLabel("Password").fill("definitely-wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  // Filtered: Next.js's route announcer is also role="alert".
  await expect(
    page.getByRole("alert").filter({ hasText: /invalid email or password/i }),
  ).toBeVisible();
  expect(page.url()).toContain("/login");
});

test("a campaign goes from submission through approval to Operations' production start", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const name = `E2E Campaign ${randomUUID()}`;
  let campaignId: string | undefined;
  try {
    await loginAsAdvertiser(page);

    // List → wizard
    await page.goto("/advertiser/campaigns");
    await page.getByRole("link", { name: "New campaign", exact: true }).click();
    await page.waitForURL("**/advertiser/campaigns/new");

    // Step 1 — basics. D38(d): review needs dates, a total budget, the cars and a target area.
    await page.getByLabel("Campaign name *").fill(name);
    await page.getByLabel("Starts, Nigeria time (WAT)").fill("2027-01-10T09:00");
    await page.getByLabel("Ends, Nigeria time (WAT)").fill("2027-02-10T18:00");
    await page.getByLabel(/Total budget/).fill("1500000");
    await page.getByLabel(/^Number of cars/).fill("5");
    await page.getByRole("button", { name: "Save and continue" }).click();

    // Saving Basics creates one recoverable draft before Areas (REQ-209).
    await expect(page).toHaveURL(/\/new\?campaignId=[0-9a-f-]{36}&step=areas$/);
    const savedDraftId = new URL(page.url()).searchParams.get("campaignId");
    campaignId = savedDraftId ?? undefined;
    await expect(page.locator('[aria-current="step"]')).toHaveText("2 Areas");
    // Area drawing has its own journey; the API target-area setup below remains explicit.
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByLabel("Artwork name *")).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    // Step 4 — review shows the saved draft without creating another campaign.
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await expect(page.locator('[aria-current="step"]')).toHaveText("4 Review");
    await expect(page.getByText("Not added yet", { exact: true })).toHaveCount(2);
    // Keep the saved draft; retain the bounded click and require its redirect.
    await page.getByRole("button", { name: "Save draft" }).click({ timeout: 5_000 });

    // Detail page for the new campaign
    await page.waitForURL(/\/advertiser\/campaigns\/[0-9a-f-]{36}$/);
    campaignId = page.url().split("/").at(-1);
    expect(campaignId).toBe(savedDraftId);
    if (!campaignId || !/^[0-9a-f-]{36}$/.test(campaignId)) {
      throw new Error("Created campaign URL did not contain a valid campaign ID.");
    }
    await expect(page.getByRole("heading", { name })).toBeVisible();
    // The status chip beside the heading; the preparation summary repeats the status.
    await expect(
      page.getByRole("heading", { name }).locator("..").getByText("Draft", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Upload artwork", exact: true })).toBeVisible();

    // It has no area yet, so it can't be sent for review.
    await expect(page.getByRole("link", { name: "Choose your area" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit for review" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /launch|schedule|activate/i })).not.toBeVisible();
    // D220: the quotation comes only after Terrax Media approves the campaign.
    await openCampaignSection(page, "details");
    await expect(
      page.getByText("Terrax Media sends your quotation after approving your campaign."),
    ).toBeVisible();

    // Zone drawing is covered by the zones editor tests; add the target area through the API.
    const session = (await page.context().cookies()).find(
      (cookie) => cookie.name === (process.env.SESSION_COOKIE_NAME ?? "mobility_session"),
    );
    expect(session, "advertiser login must set the session cookie").toBeTruthy();
    const apiBase = process.env.E2E_API_BASE_URL ?? "http://localhost:8000";
    const zone = await page.request.post(
      `${apiBase}/api/v1/advertiser/campaigns/${campaignId}/zones`,
      {
        headers: { Authorization: `Bearer ${session!.value}` },
        data: {
          name: "E2E target area",
          zone_type: "target",
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [3.3, 6.4],
                [3.5, 6.4],
                [3.5, 6.6],
                [3.3, 6.6],
                [3.3, 6.4],
              ],
            ],
          },
        },
      },
    );
    expect(zone.ok(), "target area setup must succeed").toBe(true);

    // D241: one press on the last step sends the campaign with its artwork.
    await page.goto(`/advertiser/campaigns/new?campaignId=${campaignId}&step=artwork`);
    await page.getByLabel("Artwork name *").fill("Launch wrap");
    await page.getByLabel(/^Artwork file/).setInputFiles(resolve(process.cwd(), ARTWORK));
    await expect(page.getByText(/^(Checking file…|Uploaded)$/)).toBeVisible();
    scanUploads();
    await expect(page.getByText("Uploaded", { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("button", { name: "Submit for review" }).click();
    await page.waitForURL(`**/advertiser/campaigns/${campaignId}`);
    await expect(
      page.getByRole("region", { name: "Next step" }).getByText("In review", { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator("#campaign-assets").getByText("In review", { exact: true }),
    ).toBeVisible();
    // D38(c): the submission fingerprint is no longer shown to advertisers.
    await expect(page.getByText(/Submission reference/)).not.toBeVisible();
    const readHistory = async () => {
      const currentSession = (await page.context().cookies()).find(
        (cookie) => cookie.name === (process.env.SESSION_COOKIE_NAME ?? "mobility_session"),
      );
      expect(
        Boolean(currentSession),
        "the history read requires the current advertiser session",
      ).toBe(true);
      const response = await page.request.get(
        `${apiBase}/api/v1/advertiser/campaigns/${campaignId}/review-history`,
        { headers: { Authorization: `Bearer ${currentSession!.value}` } },
      );
      expect(response.ok(), "the advertiser must read its own immutable review history").toBe(true);
      return (
        (await response.json()) as {
          items: components["schemas"]["AdvertiserCampaignReviewEventRead"][];
        }
      ).items;
    };
    const submittedHistory = await readHistory();
    const submission = submittedHistory.find((event) => event.new_status === "pending_review");
    expect(submission).toMatchObject({ prior_status: "draft", new_status: "pending_review" });
    expect(submission?.reviewed_snapshot_sha256).toMatch(/^[0-9a-f]{64}$/);

    await loginAsAdmin(page);
    await page.goto(`/admin/campaigns/${campaignId}`);
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    const approve = page.getByRole("dialog", { name: "Approve this campaign?" });
    await approve.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(approve).toBeHidden();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).not.toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Approve", exact: true })).not.toBeVisible();

    await loginAsAdvertiser(page);
    await page.goto(`/advertiser/campaigns/${campaignId}`);
    await expect(
      page.getByRole("region", { name: "Next step" }).getByText("Approved", { exact: true }),
    ).toBeVisible();
    // D241: approval asked for the quotation, with the cars the advertiser wanted.
    await expect(page.locator("#quotation").getByText("You asked for 5 cars.")).toBeVisible();
    await openCampaignSection(page, "details");
    const updates = page.getByRole("heading", { name: "Campaign updates" }).locator("..");
    await expect(updates.getByText("In review", { exact: true })).toBeVisible();
    await expect(updates.getByText("Approved", { exact: true })).toBeVisible();
    const approvedHistory = await readHistory();
    // Approval appends its decision and retains the exact prior submitted evidence.
    expect(approvedHistory.find((event) => event.id === submission!.id)).toEqual(submission);
    expect(approvedHistory.find((event) => event.new_status === "approved")).toMatchObject({
      prior_status: "pending_review",
      new_status: "approved",
      submission_event_id: submission!.id,
    });
    await expect(page.getByRole("button", { name: /launch|schedule|activate/i })).not.toBeVisible();

    // Paid in full and approved; Operations then starts production from the campaign page.
    await payInFull(page, campaignId);
    await loginAsOperations(page);
    await page.goto(`/admin/campaigns/${campaignId}`);
    await page.getByRole("button", { name: "Start production", exact: true }).click();
    const production = page.getByRole("dialog", { name: "Start production?" });
    await production.getByRole("button", { name: "Start production", exact: true }).click();
    await expect(production).toBeHidden();
    await expect(page.getByRole("status")).toContainText("Production started");
    await expect(page.getByRole("button", { name: "Start production", exact: true })).toHaveCount(
      0,
    );
    // "Started Thu 3 Dec": production's start day, in the campaign's Details.
    await expect(
      page.getByRole("region", { name: "Details" }).getByText(/^Started \w{3} \d{1,2} \w{3}$/),
    ).toBeVisible();
  } finally {
    cleanupE2ECampaign(campaignId, name);
  }
});

test("wizard blocks invalid input at the basics step", async ({ page }) => {
  await loginAsAdvertiser(page);
  await page.goto("/advertiser/campaigns/new");

  // Empty name
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page.getByText("Campaign name is required")).toBeVisible();

  // End before start
  await page.getByLabel("Campaign name *").fill("Validation check");
  await page.getByLabel("Starts").fill("2026-09-30T20:00");
  await page.getByLabel("Ends").fill("2026-08-01T08:00");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page.getByText("End must be after start")).toBeVisible();
});
