import { expect, test, type Page } from "@playwright/test";
import {
  acceptQuotation,
  agreeToEarlierStart,
  AREA_MIDDLE,
  inDays,
  submitCampaign,
} from "./support/advertiser";
import {
  approveChange,
  download,
  driveForHalfAnHour,
  emailsTo,
  figures,
  FIRST_STRETCH,
  fleetWithDrivers,
  openArtworkReview,
  openCheckout,
  owesNothing,
  payWithGoodCard,
  pdfText,
  reportRows,
  sendArtwork,
  tripsOf,
} from "./support/bought-campaign";
import {
  acceptOffer,
  driveTrip,
  openApp,
  picture,
  sendFittingPhotos,
  type Driver,
} from "./support/driver";
import {
  ADA,
  act,
  firstStaffSignIn,
  newBrowser,
  now,
  pageSays,
  readAs,
  registerCompany,
  signIn,
  type Company,
} from "./support/people";
import {
  approveCampaign,
  approveFitting,
  offerJob,
  openForDrivers,
  sendQuotation,
} from "./support/staff";
import {
  bankAnswers,
  clockMoves,
  emailedLink,
  moveClock,
  nextPaymentRound,
  openEmail,
  paystack,
  repeatWebhook,
} from "./support/system";

/**
 * Journey B (REQ-435): an advertiser, from registering to the end of the campaign they
 * bought: refused artwork, a declined card, the cars on the map, the report, a new design,
 * more time, a second campaign cancelled and refunded, and the close-out.
 */

const ZAINAB: Company = {
  name: "Zainab Yusuf",
  email: "zainab@lemon.example",
  password: "Zainab chooses this one",
  company: "Lemon Drinks",
  phone: "08031234568",
};
const TUNDE: Company = {
  name: "Tunde Ajayi",
  email: "tunde@palm.example",
  password: "Tunde chooses this one",
  company: "Palm Soap",
  phone: "08031234560",
};
const MUSA: Company = {
  name: "Musa Bello",
  email: "musa@keffi.example",
  password: "Musa chooses this one",
  company: "Keffi Cars",
  phone: "08031234567",
};
const ACCOUNT = { bank: "Zenith Bank", number: "1000000001", name: "KEFFI CARS LTD" };
/** Three cars: with fewer, an advertiser is shown no figures (D160). */
const DRIVERS: Driver[] = [
  ["Chidi Okafor", "chidi", "ABC123DE"],
  ["Bisi Adeyemi", "bisi", "KJA456FG"],
  ["Halima Sani", "halima", "GWA789HJ"],
].map(([name, first, plate], index) => ({
  name: name!,
  email: `${first}@drivers.example`,
  password: `${name} chooses this one`,
  nin: `1234567890${index + 1}`,
  plate: plate!,
}));

/** ₦144,000 for 40 hours is one naira a second, so the pay can be read off the clock. */
const WEEKLY = "144000";
const naira = (amount: number) =>
  `₦${amount.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const sum = (numbers: number[]) => numbers.reduce((total, one) => total + one, 0);

test("an advertiser's campaign, from registering to its close-out", async ({ browser }) => {
  test.setTimeout(24 * 60_000);
  let ada = await newBrowser(browser);
  let zainab = await newBrowser(browser);
  let phones: Page[] = [];
  let campaign = "";
  let reportLink = "";

  const campaignPage = () => `/advertiser/campaigns/${campaign}`;
  const money = () => ada.getByRole("region", { name: "Campaign money" });

  /** A part nothing later needs: when it fails, the journey fails but goes on to the rest. */
  async function apart(title: string, body: () => Promise<void>) {
    try {
      await test.step(title, body);
    } catch (error) {
      const open = browser.contexts().flatMap((context) => context.pages());
      for (const [index, page] of open.entries())
        await page
          .screenshot({
            path: test
              .info()
              .outputPath(`${title.replaceAll(/\W+/g, "-").slice(0, 40)}-${index}.png`),
            fullPage: true,
          })
          .catch(() => undefined);
      expect.soft(String(error), title).toBe("");
    }
  }

  /** After the clock moved: everyone signs in again, and the phones are opened when needed. */
  async function anotherDay(when: string) {
    for (const app of phones) await app.context().close();
    phones = [];
    await ada.context().close();
    await zainab.context().close();
    moveClock(when);
    ada = await newBrowser(browser);
    zainab = await newBrowser(browser);
    await signIn(ada, ADA, "/admin");
    await signIn(zainab, ZAINAB, "/advertiser");
  }

  await test.step("a Super Admin signs in for the first time", async () => {
    // Wednesday: the campaign's first and second pay weeks are both begun by Monday.
    if (clockMoves) moveClock("next wednesday 08:00");
    await firstStaffSignIn(ada);
  });

  await test.step("an advertiser registers and books; the artwork is refused, replaced and approved; meanwhile a fleet's three drivers are approved", async () => {
    const operations = await ada.context().newPage();
    await Promise.all([
      fleetWithDrivers(browser, operations, MUSA, ACCOUNT, DRIVERS),
      (async () => {
        await registerCompany(zainab, "advertiser", ZAINAB);
        campaign = await submitCampaign(
          zainab,
          { name: "Harmattan", cars: 3, budget: "3000000", starts: inDays(0), ends: inDays(5) },
          await picture(zainab, "Harmattan artwork with an old price"),
        );
        await ada.goto(`/admin/campaigns/${campaign}`);
        await act(ada, "Approve", "Approve");
        await openArtworkReview(ada, campaign);
        await act(ada, "Ask for changes", "Send to advertiser", (dialog) =>
          dialog.getByLabel("What needs to change").fill("The price on the door is last year's."),
        );

        await zainab.goto(await emailedLink(ZAINAB.email, "Campaign artwork needs changes"));
        await zainab.goto(campaignPage());
        const artwork = zainab.locator("#campaign-assets");
        await expect(artwork.getByText("Changes requested")).toBeVisible();
        await expect(artwork.getByText("The price on the door is last year's.")).toBeVisible();
        await sendArtwork(
          zainab,
          /^Replace this artwork/,
          "Send new artwork",
          await picture(zainab, "Harmattan artwork with the new price"),
        );
        await expect(artwork.getByText("In review")).toBeVisible();

        await openArtworkReview(ada, campaign);
        await act(ada, "Approve", "Approve");
        await openEmail(ZAINAB.email, "Campaign artwork approved");
        await zainab.goto(campaignPage());
        await expect(artwork.getByText("Approved", { exact: true })).toBeVisible();
        await expect(artwork.getByText("The price on the door is last year's.")).toHaveCount(0);
      })(),
    ]);
    await operations.close();
  });

  await test.step("the quotation is accepted; the invoice names the billing contact and adds up", async () => {
    await sendQuotation(ada, campaign, "2000000", "100000");
    await zainab.goto(campaignPage());
    const quotation = zainab.getByRole("region", { name: "Quotation" });
    for (const line of ["2,000,000.00", "100,000.00", "2,100,000.00", "157,500.00", "2,257,500.00"])
      await expect(quotation).toContainText(`₦${line}`);
    await expect(quotation).toContainText("Pay the full price before printing starts.");
    await acceptQuotation(zainab, ZAINAB.email, "2,257,500.00");
    const invoice = await figures(zainab.getByRole("article"));
    expect(invoice).toMatchObject({
      Campaign: "Harmattan",
      "Client name": ZAINAB.name,
      "Subtotal (before VAT)": "₦2,100,000.00",
      "Included VAT": "VAT 7.5% · ₦157,500.00",
      "Invoice total (VAT inclusive)": "₦2,257,500.00",
      "Paid so far": "₦0.00",
      "Payment status": "Not yet paid",
      "Payment arrangement": "Pay the full price before printing starts",
    });
    await expect(zainab.getByRole("article")).toContainText(ZAINAB.company);
    await expect(zainab.getByRole("article")).toContainText(ZAINAB.email);
    await expect(zainab.getByRole("article")).toContainText(/803\s?123\s?4568/);
  });

  await test.step("a declined card pays nothing; the next one pays once, however often Paystack says so", async () => {
    const invoicePage = zainab.url();
    await openCheckout(zainab, "2,257,500.00");
    await zainab.getByRole("button", { name: "Pay with a card that is declined" }).click();
    await expect(zainab.getByText("Your card was declined.")).toBeVisible();
    await zainab.goto("/advertiser/billing");
    await expect(zainab.getByText("₦2,257,500.00 left to pay")).toBeVisible();
    await expect(zainab.getByText("No payments have been recorded yet.")).toBeVisible();
    await ada.goto(`/admin/campaigns/${campaign}?tab=money`);
    await expect(money()).toContainText(/Received\s*₦0\.00/);
    await expect(ada.getByRole("button", { name: "Approve funding" })).toHaveCount(0);

    await payWithGoodCard(zainab, "2,257,500.00");
    // The page may still offer to pay what has just been paid: pressing it charges nothing.
    await expect
      .poll(async () => {
        const { body, status } = await readAs(
          zainab,
          `/advertiser/campaigns/${campaign}/commercial`,
        );
        return { status, amount: JSON.parse(body).amount_owed };
      })
      .toEqual({ status: 200, amount: "0.00" });
    const again = zainab.getByRole("button", { name: "Pay online" });
    if (await again.isVisible()) {
      await again.click();
      await zainab.waitForURL("/advertiser/billing?payment=error**");
    }
    await owesNothing(zainab);
    const desk = await paystack();
    expect(desk.payments.map(({ status, amount }) => [status, amount])).toEqual([
      ["failed", 225_750_000],
      ["success", 225_750_000],
    ]);
    // Paystack told Cardvert before the advertiser was back, and now tells it again.
    const paid = desk.payments[1]!.reference;
    expect(desk.webhooks).toMatchObject([
      { event: "charge.success", reference: paid, deliveries: [{ status: 200 }] },
    ]);
    expect((await repeatWebhook("charge.success", paid)).status).toBe(200);

    await zainab.goto("/advertiser/billing");
    await expect(zainab.getByText("Nothing to pay right now.")).toBeVisible();
    await expect(zainab.getByText(/^Reference /)).toHaveCount(1);
    await zainab.goto(invoicePage);
    expect(await figures(zainab.getByRole("article"))).toMatchObject({
      "Paid so far": "₦2,257,500.00",
      "Payment status": "Paid",
    });
    const email = await openEmail(ZAINAB.email, "Payment received");
    expect(email.Text).toContain("Your campaign is now paid in full.");
    expect((await emailsTo(ZAINAB.email)).filter((it) => it === "Payment received")).toHaveLength(
      1,
    );
    await ada.goto(`/admin/campaigns/${campaign}?tab=money`);
    await expect(money()).toContainText(/Received\s*₦2,257,500\.00/);
    await expect(money()).toContainText(/Owing\s*₦0\.00/);
    await expect(
      ada.getByRole("table", { name: "Payments" }).getByRole("row", { name: /Online/ }),
    ).toHaveCount(1);
  });

  /** A second campaign, paid and cancelled before printing could start. */
  async function cancelledAndRefunded(advertiser: Page, staff: Page) {
    const id = await submitCampaign(
      advertiser,
      { name: "Rainy Season", cars: 1, budget: "1000000", starts: inDays(3), ends: inDays(13) },
      await picture(advertiser, "Rainy Season artwork"),
    );
    await approveCampaign(staff, id);
    await sendQuotation(staff, id, "400000", "50000");
    await acceptQuotation(advertiser, ZAINAB.email, "483,750.00");
    await payWithGoodCard(advertiser, "483,750.00");
    await owesNothing(advertiser);
    await advertiser.goto(`/advertiser/campaigns/${id}?manage=1`);
    await expect(advertiser.getByRole("region", { name: "Next step" })).toContainText(
      /Printing can start after .* You can cancel for a refund until then\./,
    );
    await expect(async () => {
      const ask = advertiser.getByRole("button", { name: "Ask to cancel this campaign" });
      if (await ask.isVisible()) await ask.click();
      await now(advertiser.getByLabel("Reason")).toBeVisible();
    }).toPass({ timeout: 30_000 });
    await advertiser.getByLabel("Reason").fill("The product isn't ready.");
    await advertiser.getByRole("button", { name: "Ask Terrax Media to cancel" }).click();
    await expect(advertiser.getByText("Request sent.")).toBeVisible();
    const request = await advertiser
      .getByRole("link", { name: "View cancellation request" })
      .getAttribute("href");

    await staff.goto(`/admin/campaigns/${id}`);
    await expect(staff.getByText("“The product isn't ready.”").first()).toBeVisible();
    await act(staff, "Cancel campaign", "Cancel campaign", async (dialog) => {
      await expect(dialog).toContainText("The advertiser gets a full refund if you cancel before");
      await dialog.getByLabel("Reason").fill("The advertiser asked, before printing");
    });
    expect((await openEmail(ZAINAB.email, "Campaign cancelled")).Text).toContain("483,750");
    await advertiser.goto(request!);
    await expect(advertiser.getByText("The campaign has been cancelled.")).toBeVisible();
    await advertiser.goto("/advertiser/billing");
    await expect(
      advertiser.getByText("Terrax Media will return ₦483,750.00 to you."),
    ).toBeVisible();
    await expect(advertiser.getByText("Nothing to pay right now.")).toBeVisible();

    await staff.goto("/admin/finance/payments?tab=refunds");
    await expect(staff.getByRole("row", { name: /Rainy Season/ })).toContainText("₦483,750.00");
    await staff.goto(`/admin/campaigns/${id}?tab=money`);
    const closeOut = staff.getByRole("region", { name: "Close-out" });
    await expect(closeOut).toContainText(/Refund due\s*₦483,750\.00/);
    await act(closeOut, "Record refund", "Record refund", async (dialog) => {
      await expect(dialog.getByLabel("Amount (₦)")).toHaveValue("483750.00");
      await dialog.getByLabel("Bank reference").fill("ZENITH-REFUND-1");
      await dialog.getByLabel("Reason").fill("Cancelled before printing");
    });
    await expect(closeOut).toContainText(/Refund due\s*₦0\.00/);
    await expect(
      closeOut
        .getByRole("table", { name: "Refunds" })
        .getByRole("row", { name: /ZENITH-REFUND-1/ }),
    ).toContainText("₦483,750.00");
    await expect(closeOut.getByRole("button", { name: "Record refund" })).toHaveCount(0);
    await staff.goto("/admin/finance/payments?tab=refunds");
    await expect(staff.getByText("No refunds due.")).toBeVisible();
    // The money goes back outside Cardvert: nothing was asked of Paystack.
    expect((await paystack()).transfers).toHaveLength(0);

    expect((await openEmail(ZAINAB.email, "Refund sent")).Text).toContain("483,750");
    await advertiser.goto("/advertiser/billing");
    const row = advertiser.locator(`#campaign-${id}`);
    await expect(row).toContainText("Terrax Media has returned ₦483,750.00 to you.");
    await expect(row).toContainText("Reference ZENITH-REFUND-1");
    await expect(row).toContainText("Cancelled – nothing to pay");
    await expect(advertiser.getByText("Nothing to pay right now.")).toBeVisible();
    const { body, status } = await readAs(advertiser, `/advertiser/campaigns/${id}/commercial`);
    expect(status, "the advertiser can read the cancelled campaign balance").toBe(200);
    expect(JSON.parse(body).amount_owed, "the advertiser's balance").toBe("0.00");
    // The other campaign's payment is untouched.
    await staff.goto(`/admin/campaigns/${campaign}?tab=money`);
    await expect(staff.getByRole("region", { name: "Campaign money" })).toContainText(
      /Received\s*₦2,257,500\.00/,
    );
  }

  await test.step("the cars are found, fitted and started; meanwhile a second campaign is paid, cancelled and refunded", async () => {
    const [advertiser, finance] = await Promise.all(
      [zainab, ada].map((page) => page.context().newPage()),
    );
    await Promise.all([
      apart("a second campaign is cancelled and refunded", () =>
        cancelledAndRefunded(advertiser!, finance!),
      ),
      (async () => {
        await agreeToEarlierStart(zainab, campaign);
        // Three jobs in two pay weeks need ₦864,000; the third week comes with the extension.
        await openForDrivers(ada, campaign, "900000", WEEKLY);
        for (const driver of DRIVERS) await offerJob(ada, campaign, driver.plate);
        phones = await Promise.all(DRIVERS.map(openApp));
        await Promise.all(
          phones.map(async (app, index) => {
            await acceptOffer(app);
            await sendFittingPhotos(app, DRIVERS[index]!);
          }),
        );
        for (const driver of DRIVERS) await approveFitting(ada, campaign, driver);
      })(),
    ]);
    await advertiser!.close();
    await finance!.close();
  });

  await test.step("three cars drive, and the advertiser sees where they were a quarter of an hour ago", async () => {
    await zainab.goto(campaignPage());
    await expect(zainab.getByText("No cars on the road right now")).toBeVisible();
    await driveForHalfAnHour(phones, () =>
      apart("the live map", async () => {
        await zainab.goto(campaignPage());
        await expect(
          zainab.getByRole("img", { name: /Wuse and round it with 3 anonymous driving dots/ }),
        ).toBeVisible();
        await expect(zainab.getByText("As of about 15 minutes ago").first()).toBeVisible();
        const card = zainab.getByRole("region", { name: "Campaign performance" });
        await expect(card).toContainText(/Cars on the road\s*3/);
        const { body } = await readAs(zainab, `/advertiser/campaigns/${campaign}/live-positions`);
        const { positions } = JSON.parse(body) as {
          positions: { latitude: number; longitude: number }[];
        };
        expect(positions).toHaveLength(3);
        for (const at of positions) {
          expect(at.latitude).toBeGreaterThanOrEqual(FIRST_STRETCH.from - 0.001);
          expect(at.latitude).toBeLessThanOrEqual(FIRST_STRETCH.to + 0.001);
          expect(Object.keys(at).sort(), "nothing that says whose car").toEqual([
            "latitude",
            "longitude",
          ]);
        }
        expect(positions.map(({ longitude }) => longitude).sort()).toEqual(
          [0, 1, 2].map((lane) => Number((AREA_MIDDLE.longitude + lane * 0.002).toFixed(3))),
        );
      }),
    );
    for (const driver of DRIVERS) expect(tripsOf(driver)).toHaveLength(1);
  });

  await anotherDay("tomorrow 08:00");

  /** The advertiser's figures on the campaign's page, once every one is there. */
  async function results(trips: number) {
    const card = zainab.getByRole("region", { name: "Campaign performance" });
    await pageSays(
      zainab,
      campaignPage(),
      () => now(card).toContainText(new RegExp(`Trips passed\\s*${trips}`)),
      360_000,
    );
    return figures(card);
  }

  /** Opens both downloads of a report and checks that they say the same. */
  async function openReport(kind: string) {
    await zainab.goto(`${campaignPage()}/report`);
    const link = (format: string) =>
      zainab.getByRole("link", { name: new RegExp(`^${format}, ${kind}`) });
    await expect(link("PDF")).toBeVisible({ timeout: 90_000 });
    reportLink = (await link("PDF").getAttribute("href"))!;
    const rows = reportRows(await download(zainab, link("Spreadsheet \\(CSV\\)")));
    const pdf = await download(zainab, link("PDF"));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const words = pdfText(pdf);
    const value = (row: string) => rows.get(row) ?? `no "${row}" in ${[...rows.keys()].join("; ")}`;
    for (const measure of ["Cars deployed", "Driving days", "Trips checked", "Trips passed"])
      expect(words).toContain(`${measure}\n${value(`Measured results / ${measure}`)}`);
    expect(words).toContain(
      `Verified driving distance\n${value("Measured results / Verified driving distance (km)")} km`,
    );
    expect(words).toContain(
      `Estimated views\n${Number(value("Estimates / Estimated views")).toLocaleString("en")}`,
    );
    return { value, words };
  }

  await apart("the day after: the results, and a report that agrees with them", async () => {
    const screen = await results(3);
    expect(screen["Trips checked"]).toBe("3");
    await zainab.goto(`${campaignPage()}/report`);
    await expect(async () => {
      await zainab.getByRole("button", { name: "Create report" }).click();
      await now(zainab.getByText("Report requested.")).toBeVisible();
    }).toPass({ timeout: 30_000 });
    const { value } = await openReport("Custom report");
    expect(value("Measured results / Cars deployed")).toBe("3");
    expect(value("Measured results / Trips passed")).toBe("3");
    const kilometres = Number(value("Measured results / Verified driving distance (km)"));
    expect(`${Math.round(kilometres)} km`).toBe(screen["Distance driven"]);
    const driven = sum(DRIVERS.map((driver) => tripsOf(driver)[0]!.metres)) / 1000;
    expect(Math.abs(kilometres - driven), `${kilometres} km of ${driven} driven`).toBeLessThan(0.1);
    const views = Number(value("Estimates / Estimated views"));
    expect(views).toBeGreaterThan(0);
    expect(screen["Estimated views"]).toContain(views.toLocaleString("en-NG"));
  });

  await apart("another advertiser can't see or open any of it", async () => {
    const tunde = await newBrowser(browser);
    await registerCompany(tunde, "advertiser", TUNDE);
    const own = `/advertiser/campaigns/${campaign}`;
    const { items: artworks } = JSON.parse((await readAs(zainab, `${own}/creatives`)).body);
    const file = artworks[0].stored_file_id as string;
    const { invoices } = JSON.parse((await readAs(zainab, `${own}/commercial`)).body);
    for (const where of [
      own,
      `${own}/commercial`,
      `${own}/creatives`,
      `${own}/zones`,
      `${own}/live-positions`,
      `${own}/design-changes`,
      `/advertiser/files/${file}`,
      `/advertiser/reports?campaign_id=${campaign}`,
    ]) {
      expect((await readAs(zainab, where)).status, `the owner reads ${where}`).toBe(200);
      const other = await readAs(tunde, where);
      expect(other.body, `another advertiser reads ${where}`).not.toMatch(/Harmattan|Lemon/);
      if (where.startsWith("/advertiser/reports?")) {
        expect(other.status, where).toBe(200);
        expect(JSON.parse(other.body), where).toMatchObject({ items: [], total: 0 });
      } else {
        expect(other.status, where).toBe(404);
      }
    }
    expect(reportLink, "there is a report to try").not.toBe("");
    for (const [fileType, where, ownerStatus] of [
      ["artwork", `/api/advertiser/artwork/${file}`, 200],
      ["report", reportLink, 303],
    ] as const) {
      // Check who can download at the app's endpoint. The browser already followed
      // the report redirect and checked the file using the stack's MinIO host mapping.
      const owner = await zainab.request.get(where, { maxRedirects: 0 });
      const stranger = await tunde.request.get(where, { maxRedirects: 0 });
      expect(owner.status(), `the owner can download the ${fileType}`).toBe(ownerStatus);
      expect(stranger.status(), `another advertiser cannot download the ${fileType}`).toBe(404);
    }
    for (const where of [
      own,
      `${own}/report`,
      `/advertiser/billing/${campaign}/invoices/${invoices[0].id}`,
    ]) {
      await tunde.goto(where);
      await tunde.waitForLoadState("networkidle"); // nothing more is on its way
      await expect(tunde.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(tunde.getByText(/Harmattan|Lemon|2,257,500/)).toHaveCount(0);
    }
    for (const where of ["/advertiser/campaigns", "/advertiser/billing", "/advertiser/reports"]) {
      await tunde.goto(where);
      await tunde.waitForLoadState("networkidle"); // nothing more is on its way
      await expect(tunde.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(tunde.getByText(/Harmattan|Rainy Season/)).toHaveCount(0);
    }
    await tunde.context().close();
  });

  const design = () => zainab.getByRole("region", { name: "Change the design" });

  await apart("a new design is priced, paid in full, printed and put on every car", async () => {
    await zainab.goto(campaignPage());
    await zainab.waitForLoadState("networkidle");
    await design().getByRole("button", { name: "Change the design" }).click();
    await sendArtwork(
      zainab,
      /^Your new design/,
      "Send new design",
      await picture(zainab, "Harmattan second design"),
    );
    await expect(design()).toContainText("In review.");
    await openArtworkReview(ada, campaign);
    await act(ada, "Approve", "Approve");
    await ada.goto(`/admin/campaigns/${campaign}?tab=money`);
    await act(ada, "Write price", "Send price", async (dialog) => {
      await dialog.getByLabel("Printing before VAT (₦)").fill("90000");
      await dialog.getByLabel("Fitting before VAT (₦)").fill("30000");
    });

    await zainab.goto(await emailedLink(ZAINAB.email, "Price for your new design"));
    await zainab.goto(campaignPage());
    for (const line of ["90,000.00", "30,000.00", "9,000.00", "129,000.00"])
      await expect(design()).toContainText(`₦${line}`);
    await design().getByLabel("I agree to pay this price.").check();
    await design().getByRole("button", { name: "Accept the price" }).click();
    await zainab.waitForURL("**/advertiser/billing/*/invoices/*");
    expect(await figures(zainab.getByRole("article"))).toMatchObject({
      For: "New design: printing and fitting",
      "Client name": ZAINAB.name,
      "Subtotal (before VAT)": "₦120,000.00",
      "Included VAT": "VAT 7.5% · ₦9,000.00",
      "Invoice total (VAT inclusive)": "₦129,000.00",
      "Paid so far": "₦0.00",
    });
    const start = ada.getByRole("button", { name: "Start printing" });
    await ada.goto(`/admin/campaigns/${campaign}?tab=artwork`);
    await expect(ada.getByText("Printing can start after the full payment.")).toBeVisible();
    await expect(start).toHaveCount(0);
    await payWithGoodCard(zainab, "129,000.00");
    await owesNothing(zainab);
    await zainab.goto(campaignPage());
    await expect(design()).toContainText("Paid.");

    await ada.goto(`/admin/campaigns/${campaign}?tab=artwork`);
    await act(ada, "Start printing", "Start printing");
    await openEmail(ZAINAB.email, "Your new design is being printed");
    await zainab.goto(campaignPage());
    await expect(design()).toContainText("Cars are being changed.");
    const panel = ada.getByRole("region", { name: "New design" });
    await expect(panel).toContainText(/Still on the old design\s*3/);
    await expect(panel.getByRole("button", { name: "Finish change" })).toHaveCount(0);
    phones = await Promise.all(DRIVERS.map(openApp));
    await Promise.all(
      phones.map((app, index) => sendFittingPhotos(app, DRIVERS[index]!, "The new design")),
    );
    for (const driver of DRIVERS) await approveFitting(ada, campaign, driver);
    await ada.goto(`/admin/campaigns/${campaign}?tab=artwork`);
    await expect(panel).toContainText(/Still on the old design\s*0/);
    await act(ada, "Finish change", "Finish change");
    await zainab.goto(campaignPage());
    await expect(design()).toContainText("Finished. Your new design has replaced the old one.");
    // The campaign's own price and payment stay as they were.
    await ada.goto(`/admin/campaigns/${campaign}?tab=money`);
    await expect(money()).toContainText(/Invoiced\s*₦2,257,500\.00/);
    await expect(money()).toContainText(/Received\s*₦2,257,500\.00/);
  });

  await apart(
    "a week more waits for the money its drivers need, then the jobs carry on",
    async () => {
      const { body } = await readAs(zainab, `/advertiser/campaigns/${campaign}`);
      const end = Date.parse(JSON.parse(body).end_at);
      const later = new Date(end + 7 * 86_400_000 + 3_600_000).toISOString().slice(0, 16);
      await zainab.goto(`${campaignPage()}?manage=1`);
      await zainab.waitForLoadState("networkidle");
      const change = zainab.getByRole("region", { name: "Change budget or dates" });
      await change.getByRole("button", { name: "Change budget or dates" }).click();
      await change.getByLabel("New end, Nigeria time (WAT)").fill(later);
      await change.getByLabel("Reason").fill("It is going well.");
      await change.getByRole("button", { name: "Preview change" }).click();
      await expect(change).toContainText(
        "After confirmation, Terrax Media must review this change before it can apply.",
      );
      await change.getByRole("button", { name: "Confirm change" }).click();
      const request = zainab.getByRole("list", { name: "Your change requests" });
      await expect(request).toContainText("In review");

      await approveChange(ada, campaign, "The cars are free for another week");
      await expect(ada.getByText("Waiting for funding")).toBeVisible();
      await zainab.goto(`${campaignPage()}?manage=1`);
      await expect(request).toContainText("Approved, being finished");
      await expect(request).toContainText("There is nothing you need to do.");
      expect(
        Date.parse(
          JSON.parse((await readAs(zainab, `/advertiser/campaigns/${campaign}`)).body).end_at,
        ),
      ).toBe(end);

      await ada.goto(`/admin/campaigns/${campaign}?tab=money`);
      await expect(ada.getByText("the new total is ₦1,296,000.00")).toBeVisible();
      await act(ada, "Change driver pay limit", "Save limit", async (dialog) => {
        await expect(dialog.getByLabel("Driver pay limit (₦)")).toHaveValue("1296000.00");
        await dialog.getByLabel("Reason").fill("A third week for three cars");
      });
      await expect(money()).toContainText(/Driver pay limit\s*₦1,296,000\.00/);
      // An accepted price never changes: the longer campaign costs the advertiser no more.
      await expect(money()).toContainText(/Invoiced\s*₦2,257,500\.00/);
      await zainab.goto(`${campaignPage()}?manage=1`);
      await expect(request).toContainText("Applied");
      expect(
        Date.parse(
          JSON.parse((await readAs(zainab, `/advertiser/campaigns/${campaign}`)).body).end_at,
        ),
        "a week later, to the minute",
      ).toBe(Math.floor(end / 60_000) * 60_000 + 7 * 86_400_000);
      await zainab.goto("/advertiser/billing");
      await expect(zainab.getByText("Nothing to pay right now.")).toBeVisible();
      if (!phones.length) phones = await Promise.all(DRIVERS.map(openApp));
      for (const app of phones) {
        await app.goto("/driver/assignments");
        await expect(
          app.getByText(/This campaign now runs to .*, at the same weekly pay\./),
        ).toBeVisible();
      }
    },
  );

  await test.step("in the week added, the three cars drive with the new design", async () => {
    await anotherDay("next tuesday 08:00");
    phones = await Promise.all(DRIVERS.map(openApp));
    await Promise.all(phones.map((app, lane) => driveTrip(app, 9 + lane, lane)));
    for (const driver of DRIVERS) expect(tripsOf(driver)).toHaveLength(2);
  });

  await apart("the first weekly report is ready during the campaign", async () => {
    // Let the scheduler see the weekly deadline before jumping past the campaign's end.
    // It discovers only one due report per campaign in each sweep, oldest first.
    await anotherDay("tomorrow 08:00");
    await pageSays(
      zainab,
      `${campaignPage()}/report`,
      (page) => now(page.getByRole("link", { name: /^PDF, Weekly report/ })).toBeVisible(),
      360_000,
    );
    const notice = await openEmail(ZAINAB.email, "Your Cardvert report is ready");
    expect(notice.Text).toContain("Your weekly report for Harmattan is ready");
  });

  await test.step("the campaign ends", async () => {
    await anotherDay("next tuesday 08:00");
    await nextPaymentRound();
    await zainab.goto(campaignPage());
    const hero = zainab.getByRole("region", { name: "Next step" });
    await expect(hero).toContainText("Finished");
    await expect(hero.getByRole("link", { name: "See reports" })).toBeVisible();
    await expect(zainab.getByText("On the road now")).toHaveCount(0);
  });

  await apart("the final report covers the whole campaign and both designs", async () => {
    const screen = await results(3); // its last seven days
    await pageSays(
      zainab,
      `${campaignPage()}/report`,
      (page) =>
        now(page.getByRole("link", { name: /^PDF, Final report/ })).toBeVisible({ timeout: 5_000 }),
      360_000,
    );
    await zainab.goto(await emailedLink(ZAINAB.email, "Your Cardvert report is ready"));
    await expect(zainab).toHaveURL(new RegExp(`${campaignPage()}/report$`));
    const { value, words } = await openReport("Final report");
    expect(value("Measured results / Cars deployed")).toBe("3");
    expect(value("Measured results / Trips passed")).toBe("6");
    expect(value("Measured results / Driving days")).toBe("2");
    const driven = sum(DRIVERS.flatMap((driver) => tripsOf(driver).map(({ metres }) => metres)));
    const kilometres = Number(value("Measured results / Verified driving distance (km)"));
    expect(Math.abs(kilometres - driven / 1000)).toBeLessThan(0.1);
    const lastWeek = sum(DRIVERS.map((driver) => tripsOf(driver)[1]!.metres)) / 1000;
    expect(screen["Distance driven"]).toBe(`${Math.round(lastWeek)} km`);
    expect(words).toContain("Design before the change");
    expect(words).toContain("New design, printing started");
  });

  await apart("the drivers are paid what they drove, and the campaign is closed out", async () => {
    const earned = DRIVERS.map((driver) => sum(tripsOf(driver).map(({ seconds }) => seconds)));
    const closeOut = ada.getByRole("region", { name: "Close-out" });
    const row = (driver: Driver) => closeOut.getByRole("row", { name: driver.name });
    await pageSays(
      ada,
      `/admin/campaigns/${campaign}?tab=money`,
      async () => {
        await now(closeOut).toContainText(
          new RegExp(`Driver pay not yet paid\\s*${naira(sum(earned)).replace(".", "\\.")}`),
        );
      },
      360_000,
    );
    for (const [index, driver] of DRIVERS.entries())
      await expect(row(driver)).toContainText(naira(earned[index]!));

    await ada.goto("/admin/finance/payouts");
    await ada.getByRole("checkbox", { name: "Choose every payment on this page" }).check();
    await act(ada.getByRole("region", { name: "Chosen pay" }), "Pay", "Pay");
    await nextPaymentRound();
    const { transfers } = await paystack();
    expect(sum(transfers.map(({ amount }) => amount))).toBe(sum(earned) * 100);
    for (const transfer of transfers) await bankAnswers(transfer, "success");
    // The worker reads the bank's answers a moment after they arrive.
    await pageSays(ada, `/admin/campaigns/${campaign}?tab=money`, () =>
      now(closeOut).toContainText(/Driver pay not yet paid\s*₦0\.00/),
    );
    for (const [index, driver] of DRIVERS.entries())
      await expect(row(driver)).toContainText(
        new RegExp(`${naira(earned[index]!)}.*${naira(earned[index]!)}.*₦0\\.00`),
      );
    await expect(money()).toContainText(/Received\s*₦2,257,500\.00/);
    await expect(money()).toContainText(/Owing\s*₦0\.00/);
    await zainab.goto("/advertiser/billing");
    await expect(zainab.getByText("Nothing to pay right now.")).toBeVisible();
  });
});
