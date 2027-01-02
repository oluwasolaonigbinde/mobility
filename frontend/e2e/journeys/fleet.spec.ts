import { expect, test, type Page } from "@playwright/test";
import { inDays } from "./support/advertiser";
import {
  acceptOffer,
  drivenSeconds,
  driveTrip,
  openApp,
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
  fillBankAccount,
  firstStaffSignIn,
  newBrowser,
  now,
  pageSays,
  readAs,
  registerCompany,
  signIn,
  type Company,
} from "./support/people";
import { approveFitting, checkFleetBank, offerJob, review, runPaidCampaign } from "./support/staff";
import {
  bankAnswers,
  clockMoves,
  emailedLink,
  moveClock,
  nextPaymentRound,
  openBankAccount,
  openEmail,
  paystack,
  repeatWebhook,
  transfersAsked,
} from "./support/system";

/**
 * Journey A (REQ-435): a fleet owner, from registering to being paid every week for what
 * two drivers drove, with every other person who has a part in it.
 */

const MUSA: Company = {
  name: "Musa Bello",
  email: "musa@keffi.example",
  password: "Musa chooses this one",
  company: "Keffi Cars",
  phone: "08031234567",
};
const NGOZI: Company = {
  name: "Ngozi Eze",
  email: "ngozi@suleja.example",
  password: "Ngozi chooses this one",
  company: "Suleja Rides",
  phone: "08031234569",
};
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
const CHIDI: Driver = {
  name: "Chidi Okafor",
  email: "chidi@drivers.example",
  password: "Chidi chooses this one",
  nin: "12345678901",
  plate: "ABC123DE",
};
const BISI: Driver = {
  name: "Bisi Adeyemi",
  email: "bisi@drivers.example",
  password: "Bisi chooses this one",
  nin: "12345678902",
  plate: "KJA456FG",
};
const WRONG_ACCOUNT = { bank: "Access Bank", number: "1000000009", name: "BELLO MUSA PERSONAL" };
const ACCOUNT = { bank: "Zenith Bank", number: "1000000001", name: "KEFFI CARS LTD" };

/** ₦144,000 for 40 hours is one naira a second, so the pay can be read off the clock. */
const WEEKLY = "144000";
/** Chidi drives two minutes and Bisi a minute and a half, so an amount says whose it is. */
const STEPS = [12, 9];
const naira = (seconds: number) => `₦${seconds}.00`;
const minutes = (seconds: number) => `${Math.floor(seconds / 60)} min in the campaign area`;

/** One driver's line in one of the owner's weeks, the newest being 0. */
const payLine = (page: Page, driver: Driver, week = 0) =>
  page
    .getByRole("group")
    .filter({ hasText: /Week of/ })
    .nth(week)
    .getByRole("listitem")
    .filter({ hasText: driver.name });

/** The owner's home page, once it says this. */
const fleetPageSays = (page: Page, says: (page: Page) => Promise<void>, timeout?: number) =>
  pageSays(page, "/fleet", says, timeout);

test("a fleet owner is paid every week for what the fleet's drivers drove", async ({ browser }) => {
  test.setTimeout(20 * 60_000);
  let ada = await newBrowser(browser);
  let musa = await newBrowser(browser);
  let campaign = "";

  await test.step("a Super Admin signs in for the first time", async () => {
    // Wednesday: no week ends while the first trips are driven.
    if (clockMoves) moveClock("next wednesday 08:00");
    await firstStaffSignIn(ada);
  });

  await test.step("the owner registers the fleet; the first bank account is refused, the second checked", async () => {
    await registerCompany(musa, "fleet", MUSA);
    const joining = musa.getByRole("button", { name: "Copy joining link" });
    for (const account of [WRONG_ACCOUNT, ACCOUNT]) {
      await openBankAccount(account);
      await musa.getByRole("link", { name: "Send bank details" }).click();
      await fillBankAccount(musa, account, "This is our account");
      const agree = musa.getByLabel("I agree");
      if (account === WRONG_ACCOUNT) await agree.check();
      await musa.getByRole("button", { name: "Send bank details" }).click();
      await expect(musa.getByText("We're checking your bank account.")).toBeVisible();
      await musa.goto("/fleet");
      await expect(joining, "no drivers before the account is checked").toHaveCount(0);

      await checkFleetBank(ada, MUSA.company, account === ACCOUNT);
      if (account === ACCOUNT) break;
      await musa.goto(
        await emailedLink(MUSA.email, "We couldn't confirm your fleet's bank account"),
      );
      await musa.goto("/fleet");
      await expect(musa.getByText("We couldn't confirm your bank account.")).toBeVisible();
      await expect(joining).toHaveCount(0);
    }
    await openEmail(MUSA.email, "Your fleet is ready");
    await musa.goto("/fleet");
    await expect(joining).toBeVisible();
  });

  await test.step("two drivers join by the owner's link and apply", async () => {
    await musa.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await musa.getByRole("button", { name: "Copy joining link" }).click();
    await expect(musa.getByText("Link copied.")).toBeVisible();
    const link = await musa.evaluate(() => navigator.clipboard.readText());
    await Promise.all(
      [CHIDI, BISI].map(async (driver) => {
        const page = await newBrowser(browser);
        await page.goto(link);
        await expect(page.getByText("I don’t drive for Keffi Cars")).toBeVisible();
        await page.goto(await startApplication(page, driver, link));
        await sendDetails(page, driver);
        await sendCar(page, driver);
        await page.context().close();
      }),
    );
    await musa.goto("/fleet");
    for (const driver of [CHIDI, BISI]) {
      const row = musa.getByRole("listitem").filter({ hasText: driver.name });
      await expect(row).toContainText(driver.plate);
      await expect(row).toContainText("Waiting");
    }
  });

  await test.step("one car paper is sent back and sent again; both drivers are approved", async () => {
    await review(ada, "drivers", CHIDI.name);
    await review(ada, "drivers", BISI.name);
    await review(ada, "cars", BISI.plate);
    await review(ada, "cars", CHIDI.plate, { paper: "Insurance", reason: "Hard to read" });
    const page = await newBrowser(browser);
    await page.goto(await emailedLink(CHIDI.email, "Your car needs changes"));
    await expect(page.getByText("We could not read a document.")).toBeVisible();
    await sendCar(page, CHIDI, "again");
    await page.context().close();
    await review(ada, "cars", CHIDI.plate);
    for (const driver of [CHIDI, BISI]) {
      const own = await newBrowser(browser);
      await setUpLogin(own, driver);
      await own.context().close();
    }
    await musa.goto("/fleet");
    const drivers = musa.getByRole("listitem").filter({ hasText: /Okafor|Adeyemi/ });
    await expect(drivers).toHaveCount(2);
    await expect(musa.getByText("Waiting")).toHaveCount(0);
  });

  const zainab = await newBrowser(browser);
  await test.step("an advertiser pays for a campaign", async () => {
    await registerCompany(zainab, "advertiser", ZAINAB);
    campaign = await runPaidCampaign(
      zainab,
      ada,
      ZAINAB,
      { name: "Harmattan", cars: 2, budget: "3000000", starts: inDays(0), ends: inDays(21) },
      // 2,100,000 and 7.5% VAT.
      {
        media: "2000000",
        production: "100000",
        total: "2,257,500.00",
        driverLimit: "1500000",
        weekly: WEEKLY,
      },
    );
    // Paystack tells Cardvert again what it has already said: the payment counts once.
    const [payment] = (await paystack()).payments;
    expect(payment).toMatchObject({ status: "success", amount: 225_750_000 });
    expect((await repeatWebhook("charge.success", payment!.reference)).status).toBe(200);
    await ada.goto(`/admin/campaigns/${campaign}?tab=money`);
    await expect(ada.getByRole("region", { name: "Campaign money" })).toContainText(
      /Received\s*₦2,257,500/,
    );
  });

  let phones: Page[] = [];
  await test.step("both drivers take the job, have the advert fitted and start", async () => {
    for (const driver of [CHIDI, BISI]) await offerJob(ada, campaign, driver.plate);
    phones = await Promise.all([CHIDI, BISI].map(openApp));
    await Promise.all(
      phones.map(async (app, index) => {
        const driver = [CHIDI, BISI][index]!;
        await openEmail(driver.email, "A new job offer");
        await app.goto("/driver/assignments");
        await expect(app.getByText("Paid to Keffi Cars. Ask them for your share.")).toBeVisible();
        await expect(app.getByText("₦144,000").first()).toBeVisible();
        await acceptOffer(app);
        await sendFittingPhotos(app, driver);
      }),
    );
    for (const driver of [CHIDI, BISI]) await approveFitting(ada, campaign, driver);
  });

  await test.step("both drive, and the owner sees each one's time and pay", async () => {
    await Promise.all(phones.map((app, index) => driveTrip(app, STEPS[index], index)));
    for (const [index, driver] of [CHIDI, BISI].entries()) {
      const seconds = drivenSeconds(driver);
      expect(seconds, "one trip").toHaveLength(1);
      expect(Math.abs(seconds[0]! - STEPS[index]! * 10), "as long as it was driven").toBeLessThan(
        10,
      );
      await fleetPageSays(
        musa,
        async (page) => {
          await now(payLine(page, driver)).toContainText(minutes(seconds[0]!));
          await now(payLine(page, driver)).toContainText(`Not sent yet${naira(seconds[0]!)}`);
        },
        180_000,
      );
    }
  });

  await test.step("nobody reads what isn't theirs", async () => {
    // The owner: names, cars, hours and pay, and nothing the drivers sent or where they went.
    const own = (await readAs(musa, "/fleet")).body + (await readAs(musa, "/fleet/pay")).body;
    for (const driver of [CHIDI, BISI]) {
      expect(own).toContain(driver.name);
      expect(own).not.toContain(driver.nin);
      expect(own).not.toContain(driver.email);
    }
    expect(own).not.toMatch(/trip|latitude|licen|document|_file|photo|phone|email/i);
    for (const where of ["/admin/drivers", "/driver/trips/current", "/advertiser/campaigns"])
      expect((await readAs(musa, where)).status, `the owner reads ${where}`).toBe(403);
    await musa.goto("/admin/drivers");
    await musa.waitForURL("**/fleet");

    // Another fleet and another advertiser.
    const ngozi = await newBrowser(browser);
    await registerCompany(ngozi, "fleet", NGOZI);
    const other = (await readAs(ngozi, "/fleet")).body + (await readAs(ngozi, "/fleet/pay")).body;
    expect(other).toContain(NGOZI.company);
    expect(other).not.toMatch(/Keffi|Okafor|Adeyemi/);
    await ngozi.context().close();
    const tunde = await newBrowser(browser);
    await registerCompany(tunde, "advertiser", TUNDE);
    expect((await readAs(tunde, `/advertiser/campaigns/${campaign}`)).status).toBe(404);
    await tunde.goto(`/advertiser/campaigns/${campaign}`);
    await expect(tunde.getByText("Harmattan")).toHaveCount(0);
    await tunde.context().close();
  });

  const firstWeek = [CHIDI, BISI].map((driver) => drivenSeconds(driver)[0]!);

  /** After the clock moved: everyone signs in again, on the same phones and computers. */
  async function backAtWork() {
    await ada.context().close();
    await musa.context().close();
    for (const app of phones) await app.context().close();
    ada = await newBrowser(browser);
    musa = await newBrowser(browser);
    await signIn(ada, ADA, "/admin");
    await signIn(musa, MUSA, "/fleet");
    phones = [];
  }

  await test.step("the week ends: Finance makes the first payments to the new account by hand", async () => {
    moveClock("next monday 07:57"); // 08:57 in Nigeria
    await backAtWork();
    await nextPaymentRound();
    expect((await paystack()).transfers, "nothing goes to a new account by itself").toHaveLength(0);
    await ada.goto("/admin/finance/payouts");
    for (const [index, driver] of [CHIDI, BISI].entries()) {
      const row = ada.getByRole("row", { name: driver.name });
      await expect(row).toContainText("New bank account");
      await expect(row).toContainText(naira(firstWeek[index]!));
    }
    await ada.getByRole("checkbox", { name: "Choose every payment on this page" }).check();
    await act(ada.getByRole("region", { name: "Chosen pay" }), "Pay", "Pay");
  });

  await test.step("one transfer for each driver reaches the fleet; the bank returns one", async () => {
    await nextPaymentRound();
    const transfers = await transfersAsked(2);
    expect(transfers.map(({ amount }) => amount).sort()).toEqual(
      firstWeek.map((seconds) => seconds * 100).sort(),
    );
    for (const transfer of transfers)
      expect(transfer.recipient.details).toMatchObject({
        account_number: ACCOUNT.number,
        account_name: ACCOUNT.name,
      });
    await fleetPageSays(musa, async (page) => {
      for (const driver of [CHIDI, BISI])
        await now(payLine(page, driver)).toContainText("Being sent");
    });
    const returned = transfers.at(-1)!;
    await bankAnswers(transfers[0]!, "success");
    await bankAnswers(returned, "failed");
  });

  await test.step("the owner sees which was returned, and only that one is paid again", async () => {
    const [first, second] = await transfersAsked(2);
    const [returnedTo, paidTo] =
      second!.amount === firstWeek[0]! * 100 ? [CHIDI, BISI] : [BISI, CHIDI];
    await fleetPageSays(musa, async (page) => {
      await now(
        page.getByText("The bank returned a payment. Check your bank details."),
      ).toBeVisible();
      await now(payLine(page, returnedTo)).toContainText("Returned by the bank, not paid yet");
      await now(payLine(page, returnedTo)).toContainText(naira(second!.amount / 100));
      await now(payLine(page, paidTo)).toContainText(/Paid \d/);
      await now(payLine(page, paidTo)).toContainText(naira(first!.amount / 100));
    });
    await ada.goto("/admin/finance/payouts");
    const row = ada.getByRole("row", { name: returnedTo.name });
    await expect(row).toContainText("The bank refused the last payment");
    await act(row, `Pay Keffi Cars for ${returnedTo.name}`, "Pay");
    await nextPaymentRound();
    const [, , third] = await transfersAsked(3);
    expect(third).toMatchObject({
      amount: second!.amount,
      recipient: { details: { account_number: ACCOUNT.number, account_name: ACCOUNT.name } },
    });
    await bankAnswers(third!, "success");
    // The bank's earlier answers come again and change nothing.
    await repeatWebhook("transfer.failed", second!.reference);
    await repeatWebhook("transfer.success", first!.reference);
    await fleetPageSays(musa, async (page) => {
      for (const [index, driver] of [CHIDI, BISI].entries()) {
        await now(payLine(page, driver)).toContainText(/Paid \d/);
        await now(payLine(page, driver)).toContainText(naira(firstWeek[index]!));
        await now(payLine(page, driver)).not.toContainText("Returned by the bank");
      }
      await now(page.getByText("The bank returned a payment.")).toHaveCount(0);
    });
    await transfersAsked(3);
  });

  await test.step("a suspended fleet's drivers can't start a trip; a restored one's can", async () => {
    phones = await Promise.all([CHIDI, BISI].map(openApp));
    const start = phones[0]!.getByRole("button", { name: "Start trip" });
    for (const [button, subject] of [
      ["Suspend fleet", "Your fleet is suspended"],
      ["Restore fleet", "Your fleet is active again"],
    ] as const) {
      await ada.goto("/admin/drivers?tab=fleets");
      await act(ada.getByRole("row", { name: MUSA.company }), button, button, (dialog) =>
        dialog.getByLabel("Reason").fill("The owner asked for it"),
      );
      await openEmail(MUSA.email, subject);
      await musa.goto("/fleet");
      await phones[0]!.goto("/driver/track");
      await expect(phones[0]!.getByRole("heading", { name: "Track" })).toBeVisible();
      if (button === "Suspend fleet") {
        await expect(musa.getByText("Your fleet is suspended.")).toBeVisible();
        await expect(start).toHaveCount(0);
      } else {
        await expect(musa.getByText("Your fleet is suspended.")).toHaveCount(0);
        await expect(start).toBeVisible();
      }
    }
  });

  await test.step("the next week is paid by itself, one transfer for each driver", async () => {
    await Promise.all(phones.map((app, index) => driveTrip(app, STEPS[index], index)));
    const secondWeek = [CHIDI, BISI].map((driver) => drivenSeconds(driver)[1]!);
    await fleetPageSays(
      musa,
      async (page) => {
        for (const [index, driver] of [CHIDI, BISI].entries())
          await now(payLine(page, driver)).toContainText(
            `Not sent yet${naira(secondWeek[index]!)}`,
          );
      },
      180_000,
    );
    moveClock("next monday 07:57");
    await backAtWork();
    // A round each to release the ended week's pay, to approve it and to send it.
    for (let round = 0; round < 3 && (await paystack()).transfers.length < 5; round += 1)
      await nextPaymentRound();
    const sent = (await transfersAsked(5)).slice(3);
    expect(sent.map(({ amount }) => amount).sort()).toEqual(
      secondWeek.map((seconds) => seconds * 100).sort(),
    );
    for (const transfer of sent) {
      expect(transfer.recipient.details.account_number).toBe(ACCOUNT.number);
      await bankAnswers(transfer, "success");
    }
    await fleetPageSays(musa, async (page) => {
      await page
        .getByText(/^Week of/)
        .nth(1)
        .click(); // an earlier week is folded away
      for (const [index, driver] of [CHIDI, BISI].entries()) {
        await now(payLine(page, driver, 0)).toContainText(naira(secondWeek[index]!));
        await now(payLine(page, driver, 0)).toContainText(/Paid \d/);
        await now(payLine(page, driver, 1)).toContainText(naira(firstWeek[index]!));
        await now(payLine(page, driver, 1)).toContainText(/Paid \d/);
      }
    });
    await ada.goto("/admin/finance/payouts?tab=paid");
    await expect(ada.getByRole("row", { name: /Keffi Cars/ })).toHaveCount(4);
    await expect(ada.getByRole("row", { name: /Automatic/ })).toHaveCount(2);
    expect((await transfersAsked(5)).filter(({ status }) => status === "success")).toHaveLength(4);
  });
});
