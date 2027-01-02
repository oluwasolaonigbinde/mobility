import { expect, test, type Browser, type Page } from "@playwright/test";
import { inDays } from "./support/advertiser";
import {
  acceptOffer,
  driveTrip,
  openApp,
  picture,
  sendCar,
  sendDetails,
  sendFittingPhotos,
  setUpLogin,
  startApplication,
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
  approveCarInsuredUntil,
  bell,
  checkDriverBank,
  checkOn,
  driveTripWith,
  jobCard,
  readAgreement,
  refusePhotos,
  tripsOf,
  type Trip,
} from "./support/solo-driver";
import { approveFitting, offerJob, review, runPaidCampaign } from "./support/staff";
import {
  bankAnswers,
  clockMoves,
  emailedLink,
  moveClock,
  nextPaymentRound,
  openBankAccount,
  openEmail,
  paystack,
  read,
  transfersAsked,
} from "./support/system";

/**
 * Journey C (REQ-435): a driver who works for themselves, from applying to two weeks' pay,
 * with a second driver who must see none of it.
 */

const IBRAHIM: Driver = {
  name: "Ibrahim Danladi",
  email: "ibrahim@drivers.example",
  password: "Ibrahim chooses this one",
  nin: "12345678904",
  plate: "GWA234HK",
};
const GRACE: Driver = {
  name: "Grace Udoh",
  email: "grace@drivers.example",
  password: "Grace chooses this one",
  nin: "12345678905",
  plate: "KUJ567LM",
};
const ACCOUNT = { bank: "Zenith Bank", number: "1000000011", name: "DANLADI IBRAHIM" };
const GRACES_ACCOUNT = { bank: "Access Bank", number: "1000000012", name: "UDOH GRACE" };
const AMINA: Company = {
  name: "Amina Lawal",
  email: "amina@savanna.example",
  password: "Amina chooses this one",
  company: "Savanna Tea",
  phone: "08031234571",
};
const TAKEN = "Harmattan";
const DECLINED = "Dry Season";

/** ₦144,000 for 40 hours is one naira a second, so the pay can be read off the clock. */
const WEEKLY = "144000";
const naira = (seconds: number) => `₦${seconds}.00`;
const sum = (trips: Trip[]) => trips.reduce((total, trip) => total + trip.paid, 0);
const tripPage = (trip: Trip) => `/driver/earnings/trips/${trip.id}`;

let shots = 0;
/** A picture of a page as the person sees it, kept with the run. */
const keep = (page: Page, name: string) =>
  page.screenshot({
    path: test.info().outputPath(`${String((shots += 1)).padStart(2, "0")}-${name}.png`),
    fullPage: true,
  });

/**
 * A part the rest can go on without: when it fails the test has failed, with a picture of
 * every page that was open, and the next part still runs.
 */
async function part(title: string, browser: Browser, app: () => Page, body: () => Promise<void>) {
  try {
    await test.step(title, body);
  } catch (error) {
    const pages = [app(), ...browser.contexts().flatMap((context) => context.pages())];
    for (const page of pages) await keep(page, "failed").catch(() => undefined);
    expect.soft(String(error), title).toBe("done");
  }
}

test("a driver on their own applies, drives, disputes, renews and is paid twice", async ({
  browser,
}) => {
  test.setTimeout(22 * 60_000);
  let ada = await newBrowser(browser);
  const grace = await newBrowser(browser);

  await test.step("a Super Admin signs in for the first time", async () => {
    // Wednesday: no week ends while the first trips are driven.
    if (clockMoves) moveClock("next wednesday 08:00");
    await firstStaffSignIn(ada);
  });

  /** Ibrahim's insurance ends on the Sunday of this first week. */
  const lastInsuredDay = inDays(4).slice(0, 10);

  // --- 1. applying, while an advertiser buys the two campaigns ------------------------------

  const applying = async () => {
    const own = await newBrowser(browser);
    await test.step("two drivers apply on the public page and accept the agreement", async () => {
      await Promise.all(
        [
          { page: own, driver: IBRAHIM, account: ACCOUNT },
          { page: grace, driver: GRACE, account: GRACES_ACCOUNT },
        ].map(async ({ page, driver, account }) => {
          await openBankAccount(account);
          await page.goto(await startApplication(page, driver));
          await readAgreement(page);
          await sendDetails(page, driver, account);
          await sendCar(page, driver);
        }),
      );
      const accepted = read<{ version: string }>(
        `SELECT s.agreement_version AS version FROM driver_kyc_submissions s
           JOIN driver_profiles d ON d.id = s.driver_profile_id JOIN users u ON u.id = d.user_id
          WHERE u.email IN ('${IBRAHIM.email}', '${GRACE.email}')
            AND s.agreement_accepted_at IS NOT NULL`,
      );
      expect(accepted, "the agreement each accepted is on record").toEqual([
        { version: "2" },
        { version: "2" },
      ]);
    });

    await test.step("Finance checks the accounts; staff send one part back and get only it", async () => {
      await checkDriverBank(ada, IBRAHIM, ACCOUNT);
      await checkDriverBank(ada, GRACE, GRACES_ACCOUNT);
      await review(ada, "drivers", GRACE.name);
      await review(ada, "drivers", IBRAHIM.name, {
        paper: "Driving licence",
        reason: "Hard to read",
      });
      await own.goto(await emailedLink(IBRAHIM.email, "Your details need changes"));
      await expect(own.getByRole("heading", { name: "Changes needed" })).toBeVisible();
      await expect(own.getByText("We could not read a document.")).toBeVisible();
      await expect(own.getByLabel("Driving licence")).toBeAttached();
      await keep(own, "one-part-asked-again");
      for (const kept of ["NIN (11 digits)", "Photo of you", "Account number (10 digits)"])
        await expect(own.getByLabel(kept), `${kept} is not asked again`).toHaveCount(0);
      await expect(own.getByLabel("I agree")).toHaveCount(0);
      await own
        .getByLabel("Driving licence")
        .setInputFiles(await picture(own, `${IBRAHIM.name} licence again`));
      await own.getByRole("button", { name: "Send my details" }).click();
      await expect(own.getByText("We’ll email you when we’ve finished.")).toBeVisible({
        timeout: 90_000,
      });
    });

    await test.step("both are approved and choose a password", async () => {
      // The account Finance checked stays checked: nobody is asked about it again.
      await review(ada, "drivers", IBRAHIM.name);
      await review(ada, "cars", GRACE.plate);
      await approveCarInsuredUntil(ada, IBRAHIM, lastInsuredDay);
      await setUpLogin(own, IBRAHIM);
      await setUpLogin(grace, GRACE);
      await signIn(grace, GRACE, "/driver");
      await own.context().close();
    });
  };

  const buying = async () => {
    const amina = await newBrowser(browser);
    const staff = await newBrowser(browser);
    const bought: string[] = [];
    await test.step("an advertiser pays for two campaigns", async () => {
      await signIn(staff, ADA, "/admin");
      await registerCompany(amina, "advertiser", AMINA);
      for (const [name, weekly] of [
        [TAKEN, WEEKLY],
        [DECLINED, "72000"],
      ] as const)
        bought.push(
          await runPaidCampaign(
            amina,
            staff,
            AMINA,
            { name, cars: 1, budget: "3000000", starts: inDays(0), ends: inDays(21) },
            // 2,100,000 and 7.5% VAT.
            {
              media: "2000000",
              production: "100000",
              total: "2,257,500.00",
              driverLimit: "1500000",
              weekly,
            },
          ),
        );
    });
    await staff.context().close();
    await amina.context().close();
    return bought;
  };

  const [applied, bought] = await Promise.allSettled([applying(), buying()]);
  if (applied.status === "rejected") throw applied.reason;
  if (bought.status === "rejected") throw bought.reason;
  const campaign = bought.value[0]!;

  // --- 2. the job -----------------------------------------------------------------------------

  let app = await openApp(IBRAHIM);
  const optional = (title: string, body: () => Promise<void>) =>
    part(title, browser, () => app, body);

  await test.step("two campaigns offer a job: one is declined, the other taken", async () => {
    for (const id of bought.value) await offerJob(ada, id, IBRAHIM.plate);
    await openEmail(IBRAHIM.email, "A new job offer");
    await app.goto("/driver/assignments");
    await expect(jobCard(app, TAKEN)).toContainText("₦144,000");
    await expect(jobCard(app, DECLINED)).toContainText("₦72,000");
    await jobCard(app, DECLINED).getByRole("button", { name: "Decline offer" }).click();
    await app
      .getByRole("alertdialog", { name: `Decline ${DECLINED}?` })
      .getByRole("button", { name: "Decline offer" })
      .click();
    const past = app.getByRole("region", { name: "Past jobs" });
    await expect(past).toContainText(DECLINED);
    await expect(past).toContainText(/Declined \d/);
    await acceptOffer(app);
    await expect(app.getByRole("region", { name: "Current" })).toContainText(TAKEN);
  });

  await test.step("the fitting photos are refused once, sent again and approved", async () => {
    await sendFittingPhotos(app, IBRAHIM);
    const why = "The close-up of the advert is blurred.";
    await refusePhotos(ada, IBRAHIM, why);
    await pageSays(app, "/driver/assignments", (page) =>
      now(jobCard(page, TAKEN)).toContainText(`Your photos weren't approved: ${why}`),
    );
    await keep(app, "photos-refused");
    // New pictures: the plate only names what is drawn on them.
    await sendFittingPhotos(app, { ...IBRAHIM, plate: `${IBRAHIM.plate} again` });
    await approveFitting(ada, campaign, IBRAHIM);
  });

  // --- 3. trips ---------------------------------------------------------------------------------

  /** The trip's own page, once its pay has been worked out from the positions. */
  const payShows = (trip: Trip, ...more: string[]) =>
    pageSays(
      app,
      tripPage(trip),
      async (page) => {
        await now(page.getByText(naira(trip.paid), { exact: true }).first()).toBeVisible();
        for (const text of more) await now(page.getByText(text).first()).toBeVisible();
      },
      180_000,
    );

  /** Read the trip just driven, even when an earlier part of the journey failed. */
  async function recordTrip(drive: () => Promise<void>) {
    const earlier = new Set(tripsOf(IBRAHIM).map(({ id }) => id));
    await drive();
    const added = tripsOf(IBRAHIM).filter(({ id }) => !earlier.has(id));
    expect(added, "one newly completed trip").toHaveLength(1);
    return added[0]!;
  }

  let ordinary: Trip;
  await test.step("an ordinary trip earns exactly the time it was driven", async () => {
    ordinary = await recordTrip(() => driveTrip(app, 9));
    expect(Math.abs(ordinary.paid - 90), "as long as it was driven").toBeLessThan(10);
    expect(ordinary.jumped).toBe(0);
    await payShows(ordinary, "Time in the campaign area");
  });

  await optional("a trip that loses the connection partway loses and doubles nothing", async () => {
    const lost = await recordTrip(() => driveTripWith(app, 9, { lane: 1, offline: [3, 7] }));
    expect(lost.gaps, "every position arrived, once").toHaveLength(9);
    expect(Math.max(...lost.gaps), "none is missing in between").toBeLessThan(15);
    expect(Math.min(...lost.gaps), "none came twice").toBeGreaterThan(5);
    expect(Math.abs(lost.paid - 90), "as long as it was driven").toBeLessThan(10);
    await payShows(lost, "Time in the campaign area");
  });

  // --- 4. flagged trips ---------------------------------------------------------------------------

  let held: Trip | undefined;
  await optional(
    "the system flags a trip; staff confirm it, the driver disputes, staff answer",
    async () => {
      held = await recordTrip(() => driveTripWith(app, 6, { lane: -1, jumpAt: 3 }));
      expect(held.jumped, "one jump of about ten seconds").toBeGreaterThan(5);
      const check = await checkOn(held);
      await payShows(held, "Trip check", "On hold – being checked", "Location jumped too far");
      await keep(app, "trip-flagged");

      await ada.goto("/admin/compliance?kind=trips");
      await ada.locator(`a[href="/admin/compliance/trips/${check}"]`).first().click();
      await ada.waitForURL(`**/compliance/trips/${check}`);
      await expect(ada.getByRole("heading", { level: 1 })).toContainText(IBRAHIM.name);
      await expect(ada.getByText(naira(held.paid)).first()).toBeVisible();
      await keep(ada, "staff-flagged-trip");
      await act(ada, "Confirm problem", "Confirm problem", (dialog) =>
        dialog.getByLabel("Decision note").fill("The car can't have covered this distance"),
      );

      await payShows(held, "Problem found", "On hold – contact support");
      const words = "My phone lost its place under the bridge. I drove the whole way.";
      await app.getByLabel("What happened on this trip?").fill(words);
      await app.getByRole("button", { name: "Send dispute" }).click();
      await expect(app.getByText("Waiting for a reply")).toBeVisible();

      await ada.goto("/admin/customer-service?type=disputes");
      await ada.getByRole("link", { name: IBRAHIM.name, exact: true }).click();
      await ada.waitForURL(`**/compliance/trips/${check}`);
      await expect(ada.getByText(words)).toBeVisible();
      const answer = "We looked again. The positions jump over a kilometre, so the decision stays.";
      await act(ada, "Reply", "Send reply", (dialog) =>
        dialog.getByLabel("Reply", { exact: true }).fill(answer),
      );
      await payShows(held, "Problem found", "Replied", answer, "On hold – contact support");
      await expect(app.getByRole("button", { name: "Send dispute" })).toHaveCount(0);
      await keep(app, "dispute-answered");
    },
  );

  await optional("another flagged trip is cleared, and pays all but the jump", async () => {
    const cleared = await recordTrip(() => driveTripWith(app, 6, { lane: -2, jumpAt: 4 }));
    expect(cleared.jumped, "the cleared trip still excludes the jump").toBeGreaterThan(5);
    const check = await checkOn(cleared);
    await payShows(cleared, "On hold – being checked");
    await ada.goto(`/admin/compliance/trips/${check}`);
    await act(ada, "Clear trip", "Clear trip", (dialog) =>
      dialog.getByLabel("Decision note").fill("The phone lost its place; the driver was there"),
    );
    await payShows(cleared, "Cleared", "Location jumped too far");
    await expect(app.getByText(/^On hold/)).toHaveCount(0);
  });

  const firstWeek = tripsOf(IBRAHIM);
  const payable = firstWeek.filter(({ id }) => id !== held?.id);

  await optional("Earnings adds the week up, with the held trip apart", async () => {
    await pageSays(app, "/driver/earnings", async (page) => {
      const row = (label: string) =>
        page.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) });
      await now(row("This week")).toContainText(naira(sum(firstWeek)));
      await now(row("Total")).toContainText(naira(sum(firstWeek)));
      if (held) await now(row("On hold")).toContainText(naira(held.paid));
      await now(page.getByText("No payments yet.")).toBeVisible();
    });
    await keep(app, "earnings-first-week");
  });

  // --- 6. help ----------------------------------------------------------------------------------------

  let conversation = "";
  await optional("a help message is answered by staff and read by the driver", async () => {
    const question = "Can I wash the car while the advert is on it?";
    const answer = "Yes. Wash it by hand and keep the brush off the edges.";
    await app.goto("/driver/help");
    await app.getByLabel("What is it about?").selectOption({ label: "A campaign or job" });
    await app.getByLabel(/^Which job is this about/).selectOption({ label: TAKEN });
    await app.getByLabel("Tell us what happened").fill(question);
    await app.getByRole("button", { name: "Send message" }).click();
    await app.waitForURL(/\/driver\/help\/[0-9a-f-]{36}$/);
    conversation = new URL(app.url()).pathname.split("/").at(-1)!;
    await expect(app.getByText("With Customer Service")).toBeVisible();

    await ada.goto("/admin/customer-service?type=complaints");
    await ada.getByRole("link", { name: IBRAHIM.name, exact: true }).click();
    const messages = ada.getByRole("list", { name: "Messages" });
    await expect(messages).toContainText(question);
    await ada.getByLabel("Reply", { exact: true }).fill(answer);
    await ada.getByRole("button", { name: "Send", exact: true }).click();
    await expect(messages).toContainText(answer);

    // The bell says there is an answer, and leads to it.
    await expect(async () => {
      const notices = await bell(app);
      await now(notices.locator(`a[href$="/driver/help/${conversation}"]`).first()).toBeVisible();
    }).toPass({ timeout: 60_000 });
    await keep(app, "bell");
    await app.locator(`a[href$="/driver/help/${conversation}"]`).first().click();
    await expect(app.getByRole("list", { name: "Conversation" })).toContainText(answer);
    await expect(app.getByText("Terrax Media replied")).toBeVisible();
  });

  // --- 8. the second driver ------------------------------------------------------------------------------

  await optional("a second driver can neither see nor open any of it", async () => {
    expect(conversation, "a conversation to check").toBeTruthy();
    const jobs = read<{ id: string }>(
      `SELECT a.id FROM campaign_assignments a WHERE a.campaign_id = '${campaign}'`,
    );
    expect(jobs, "the running job to check").toHaveLength(1);
    const job = jobs[0]!;
    const papers = read<{ id: string; purpose: string }>(
      `SELECT DISTINCT ON (f.purpose) f.id, f.purpose FROM stored_files f
         JOIN users u ON u.id = f.subject_user_id WHERE u.email = '${IBRAHIM.email}'
        ORDER BY f.purpose, f.created_at DESC, f.id`,
    );
    expect(papers.map(({ purpose }) => purpose).sort()).toEqual([
      "driver_kyc",
      "installation_evidence",
      "vehicle_evidence",
    ]);
    const hidden = [
      `/driver/trips/${ordinary.id}`,
      `/driver/trips/${ordinary.id}/earnings-breakdown`,
      `/driver/campaign-assignments/${job.id}`,
      `/driver/campaign-assignments/${job.id}/installation-evidence`,
      `/driver/complaints/${conversation}`,
      ...papers.map(({ id }) => `/driver/files/${id}`),
    ];
    for (const where of hidden) {
      expect.soft((await readAs(app, where)).status, `the owner reads ${where}`).toBe(200);
      expect.soft((await readAs(grace, where)).status, `the other reads ${where}`).toBe(404);
    }
    for (const where of [
      "/driver/campaign-assignments",
      "/driver/earnings/days",
      "/driver/earnings/ledger",
      "/driver/fraud-holds",
      "/driver/complaints",
      "/driver/documents",
      "/notifications",
    ]) {
      const { status, body } = await readAs(grace, where);
      expect.soft(status, where).toBe(200);
      for (const his of [
        IBRAHIM.name,
        IBRAHIM.plate,
        ACCOUNT.number,
        job.id,
        conversation,
        ...firstWeek.map(({ id }) => id),
      ])
        expect.soft(body, `${where} of the other driver`).not.toContain(his);
    }
    expect.soft((await readAs(grace, "/admin/drivers")).status).toBe(403);
    for (const [where, says] of [
      [tripPage(ordinary), "This trip isn't on your account."],
      [`/driver/help/${conversation}`, "This conversation isn't on your account."],
      [`/driver/assignments?assignment_id=${job.id}`, "This job isn't on your account."],
      ["/driver/earnings", "No earnings yet."],
      ["/driver/help", "You haven't sent any messages."],
    ] as const) {
      await grace.goto(where);
      await expect.soft(grace.getByText(says)).toBeVisible();
    }
    await grace.goto("/admin/drivers");
    await grace.waitForURL("**/driver");
  });

  // --- 5 and 7. the week ends, and a paper has run out -----------------------------------------------------

  /** After the clock moved everyone signs in again. */
  async function backAtWork() {
    await ada.context().close();
    await app.context().close();
    ada = await newBrowser(browser);
    await signIn(ada, ADA, "/admin");
    app = await openApp(IBRAHIM);
  }
  /** The driver's own list of payments, newest first. */
  const payments = (page: Page) => page.getByRole("group").filter({ hasText: /\d trips?/ });

  await test.step("the week ends: nothing goes to a new account by itself", async () => {
    // The trips staff decided on are checked again in one round, and their pay is released after it.
    await nextPaymentRound();
    moveClock("next monday 07:57"); // 08:57 in Nigeria
    await backAtWork();
    await nextPaymentRound();
    expect((await paystack()).transfers).toHaveLength(0);
  });

  await optional(
    "the insurance ran out on Sunday: the driver is told and can't start a trip",
    async () => {
      const day = new Date(`${lastInsuredDay}T12:00:00Z`).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
      });
      await app.goto("/driver");
      await expect(
        app.getByText(`The approval for ${IBRAHIM.plate} has expired`).first(),
      ).toBeVisible();
      await expect(
        app.getByText("You can't take jobs or start trips until you send new documents."),
      ).toBeVisible();
      await expect(app.getByRole("link", { name: "Send car documents" })).toBeVisible();
      await keep(app, "home-insurance-expired");
      await app.goto("/driver/track");
      await expect(app.getByText(`The approval for ${IBRAHIM.plate} has expired`)).toBeVisible();
      await expect(app.getByRole("button", { name: "Start trip" })).toHaveCount(0);
      await app.goto("/driver/profile#documents");
      await expect(app.getByText(`Expired on ${day}. Upload a current one.`)).toBeVisible();
      await keep(app, "profile-insurance-expired");
      // Not a rule, so only written down: does anything reach a driver who doesn't open the app?
      const notices = await bell(app);
      await expect(notices.getByRole("listitem").first()).toBeVisible();
      await keep(app, "bell-insurance-expired");
    },
  );

  await test.step("meanwhile Finance pays the first week by hand, and the pay arrives", async () => {
    await ada.goto("/admin/finance/payouts");
    const row = ada.getByRole("row", { name: IBRAHIM.name });
    await expect(row).toContainText("New bank account");
    await expect(row).toContainText(naira(sum(payable)));
    await expect(row).toContainText(`${payable.length} trips`);
    await keep(ada, "finance-to-pay");
    await act(row, `Pay ${IBRAHIM.name}`, "Pay");
    await nextPaymentRound();
    const [transfer] = await transfersAsked(1);
    expect(transfer!.amount, "in kobo, without the held trip").toBe(sum(payable) * 100);
    expect(transfer!.recipient.details).toMatchObject({
      account_number: ACCOUNT.number,
      account_name: ACCOUNT.name,
    });
    await pageSays(app, "/driver/earnings", (page) =>
      now(payments(page).first()).toContainText("Being sent"),
    );
    await bankAnswers(transfer!, "success");
    await pageSays(app, "/driver/earnings", async (page) => {
      await now(payments(page)).toHaveCount(1);
      await now(payments(page)).toContainText(/Paid \d/);
      await now(payments(page)).toContainText(naira(sum(payable)));
      await now(payments(page)).toContainText(`${payable.length} trips`);
    });
  });

  await test.step("only the insurance is renewed, staff approve it, and work goes on", async () => {
    await app.goto("/driver/profile#documents");
    const insurance = app.locator("input[type=file][name=insurance]");
    await expect(insurance).toBeAttached();
    for (const kept of ["registration", "vehicle_photo"])
      await expect(app.locator(`input[type=file][name=${kept}]`)).toHaveCount(0);
    await insurance.setInputFiles(await picture(app, `${IBRAHIM.plate} insurance renewed`));
    await app.getByRole("button", { name: "Send car documents" }).click();
    await expect(app.getByText("Sent. Terrax Media will check it.")).toBeVisible({
      timeout: 90_000,
    });
    await app.goto("/driver");
    await expect(app.getByText(`${IBRAHIM.plate} is being checked`)).toBeVisible();
    await expect(app.getByRole("button", { name: "Start trip" })).toHaveCount(0);
    await review(ada, "cars", IBRAHIM.plate);
    await openEmail(IBRAHIM.email, "Your car is approved");
    await pageSays(app, "/driver/track", (page) =>
      now(page.getByRole("button", { name: "Start trip" })).toBeVisible(),
    );
  });

  // --- 5. the second week ----------------------------------------------------------------------------------

  let secondWeek: Trip | undefined;
  await test.step("the second week's clean trip goes out through the worker alone", async () => {
    secondWeek = await recordTrip(() => driveTrip(app, 12, 2));
    expect(Math.abs(secondWeek.paid - 120)).toBeLessThan(10);
    await payShows(secondWeek);
    moveClock("next monday 07:57");
    await backAtWork();
    // A round each to release the ended week's pay, to approve it and to send it.
    for (let round = 0; round < 3 && (await paystack()).transfers.length < 2; round += 1)
      await nextPaymentRound();
    const [, second] = await transfersAsked(2);
    expect(second!.amount).toBe(secondWeek.paid * 100);
    expect(second!.recipient.details).toMatchObject({ account_number: ACCOUNT.number });
    await bankAnswers(second!, "success");
  });

  await test.step("the driver, Finance and Paystack agree on both payments", async () => {
    const amounts = [secondWeek!.paid, sum(payable)];
    await pageSays(app, "/driver/earnings", async (page) => {
      await now(payments(page)).toHaveCount(2);
      for (const [index, amount] of amounts.entries()) {
        await now(payments(page).nth(index)).toContainText(/Paid \d/);
        await now(payments(page).nth(index)).toContainText(naira(amount));
      }
    });
    await keep(app, "both-payments");
    await ada.goto("/admin/finance/payouts?tab=paid");
    const rows = ada.getByRole("region", { name: "Paid" }).getByRole("row", { name: IBRAHIM.name });
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: naira(amounts[0]!) })).toContainText("Automatic");
    await expect(rows.filter({ hasText: naira(amounts[1]!) })).toContainText(ADA.name);
    await keep(ada, "finance-paid");
    const { transfers } = await paystack();
    expect(transfers.map(({ status, amount }) => [status, amount])).toEqual([
      ["success", amounts[1]! * 100],
      ["success", amounts[0]! * 100],
    ]);
    if (held) await payShows(held, "Problem found", "On hold – contact support");
  });

  await test.step("neither payment appears in the second driver's earnings", async () => {
    await signIn(grace, GRACE, "/driver");
    const { status, body } = await readAs(grace, "/driver/earnings/days");
    expect(status).toBe(200);
    expect(JSON.parse(body)).toMatchObject({ payments: [], days: [] });
    await grace.goto("/driver/earnings");
    await expect(grace.getByText("No earnings yet.")).toBeVisible();
    await expect(payments(grace)).toHaveCount(0);
  });

  await grace.context().close();
  await ada.context().close();
  await app.context().close();
});
