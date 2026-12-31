import { expect, test, type Page } from "@playwright/test";
import { inDays, submitCampaign, type Campaign } from "./support/advertiser";
import {
  emailsTo,
  isOfferedOnly,
  isSignedOut,
  mayDoOnly,
  openRecord,
  recordAction,
  signInStaff,
  tryToSignIn,
  HOME,
  type Department,
} from "./support/departments";
import { picture, sendCar, sendDetails, setUpLogin, type Driver } from "./support/driver";
import {
  act,
  ADA,
  choosePassword,
  firstStaffSignIn,
  newBrowser,
  readAs,
  sessionOf,
  signIn,
  type Company,
  type Person,
} from "./support/people";
import { review, sendQuotation } from "./support/staff";
import { API, emailedLink, openBankAccount } from "./support/system";

/**
 * Journey D (REQ-435): Terrax Media's own people. One of each department joins, does its
 * work, and is kept out of the others'. The parts follow each other on one system; each
 * signs in afresh, and finds a record by its name on the screen.
 */
test.describe.configure({ mode: "default", timeout: 5 * 60_000 });

test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close();
});

const staff = (name: string): Person => {
  const first = name.split(" ")[0]!;
  return {
    name,
    email: `${first.toLowerCase()}@terrax.example`,
    password: `${first} chooses this one`,
  };
};
const DAYO = staff("Dayo Balogun");
const OBINNA = staff("Obinna Okeke");
const KEMI = staff("Kemi Alabi");
const FATIMA = staff("Fatima Garba");
const CHIKA = staff("Chika Umeh");
const JOINING: [Person, Department][] = [
  [DAYO, "Super Admin"],
  [OBINNA, "Operations"],
  [KEMI, "Compliance"],
  [FATIMA, "Finance"],
  [CHIKA, "Customer Service"],
];
const FATIMAS_NEW_PASSWORD = "Fatima chooses another";

/** Customer Service types the company's name wrong, and puts it right later. */
const MISTYPED = "Lemmon Drinks";
const ZAINAB: Company = {
  name: "Zainab Yusuf",
  email: "zainab@lemon.example",
  password: "Zainab chooses this one",
  company: "Lemon Drinks",
  phone: "08031234568",
};
const CAMPAIGN: Campaign = {
  name: "Harmattan",
  cars: 1,
  budget: "2000000",
  starts: inDays(7),
  ends: inDays(28),
};
const EMEKA: Driver = {
  name: "Emeka Nnamdi",
  email: "emeka@drivers.example",
  password: "Emeka chooses this one",
  nin: "12345678903",
  plate: "RBC789GH",
};
const EMEKAS_ACCOUNT = {
  bank: "Guaranty Trust Bank",
  number: "1000000003",
  name: "EMEKA NNAMDI",
};
const HALIMA: Company = {
  name: "Halima Sani",
  email: "halima@kano.example",
  password: "Halima chooses this one",
  company: "Kano Foods",
  phone: "08031234561",
};
const PETER = { name: "Peter Dung", email: "peter@jos.example", company: "Jos Bakery" };

const INBOX = HOME["Customer Service"];
const REFUSED = "Invalid email or password, or the account is not active.";

/** The company's login, from the emailed invite to the first sign-in. */
async function acceptInvite(page: Page, who: Company) {
  await choosePassword(page, await emailedLink(who.email, "login invite"), who.password);
  await signIn(page, who, "/advertiser");
}

test("1. the Super Admin adds one person for every department", async ({ browser }) => {
  const ada = await newBrowser(browser);
  await firstStaffSignIn(ada);
  for (const [person, department] of JOINING) {
    const temporary = `${person.name} starts here`;
    await ada.goto("/admin/administration/staff/new");
    await ada.getByLabel("Full name").fill(person.name);
    await ada.getByLabel("Email").fill(person.email);
    await ada.getByLabel("Temporary password").fill(temporary);
    await ada.getByRole("checkbox", { name: department }).check();
    await ada.getByLabel("Your password", { exact: true }).fill(ADA.password);
    await ada.getByRole("button", { name: "Add staff" }).click();
    await ada.waitForURL(/\/staff\/[0-9a-f-]{36}$/);
    await expect(ada.getByRole("heading", { level: 1, name: person.name })).toBeVisible();

    // The rule: Ada hands the temporary password over herself, and it only opens this page.
    const page = await newBrowser(browser);
    await tryToSignIn(page, person.email, temporary);
    await page.waitForURL("**/change-password");
    await page.goto(HOME[department]);
    await page.waitForURL("**/change-password");
    await page.getByLabel("Current password").fill(temporary);
    await page.getByLabel("New password", { exact: true }).fill(person.password);
    await page.getByLabel("Confirm new password").fill(person.password);
    await page.getByRole("button", { name: "Change password" }).click();
    await page.waitForURL((url) => url.pathname === HOME[department]);
    expect(await emailsTo(page, person.email), "a staff login is not emailed").toEqual([]);
  }
});

test("2. Customer Service invites a company, which signs in and books", async ({ browser }) => {
  const chika = await newBrowser(browser);
  await signInStaff(chika, CHIKA, "Customer Service");
  await chika.goto("/admin/companies");
  await act(chika, "Add company", "Add company", async (dialog) => {
    await dialog.getByLabel("Company name").fill(MISTYPED);
    await dialog.getByLabel("Login email").fill(ZAINAB.email);
  });

  const zainab = await newBrowser(browser);
  await acceptInvite(zainab, ZAINAB);
  await submitCampaign(zainab, CAMPAIGN, await picture(zainab, "Harmattan artwork"));
  await expect(zainab.getByRole("heading", { level: 1, name: CAMPAIGN.name })).toBeVisible();
});

test("3. Operations adds a driver, who finishes from the emailed link and is approved", async ({
  browser,
}) => {
  const obinna = await newBrowser(browser);
  await signInStaff(obinna, OBINNA, "Operations");
  await obinna.goto("/admin/drivers/new");
  await obinna.getByLabel("Full name").fill(EMEKA.name);
  await obinna.getByLabel("Email").fill(EMEKA.email);
  await obinna.getByLabel("Wuse", { exact: true }).check();
  await obinna.getByRole("button", { name: "Add driver" }).click();
  await obinna.waitForURL(/\/admin\/drivers\/[0-9a-f-]{36}$/);

  const emeka = await newBrowser(browser);
  await openBankAccount(EMEKAS_ACCOUNT);
  await emeka.goto(await emailedLink(EMEKA.email, "application"));
  await sendDetails(emeka, EMEKA, EMEKAS_ACCOUNT);
  await sendCar(emeka, EMEKA);

  // Finance proves the account before Compliance is asked about the person.
  const kemi = await newBrowser(browser);
  await signInStaff(kemi, KEMI, "Compliance");
  await kemi.goto("/admin/compliance?kind=drivers");
  await expect(kemi.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(kemi.getByRole("link", { name: EMEKA.name, exact: true })).toHaveCount(0);

  const fatima = await newBrowser(browser);
  await signInStaff(fatima, FATIMA, "Finance");
  await fatima.goto("/admin/finance/payouts?tab=bank-checks");
  await act(fatima, `Check bank details for ${EMEKA.name}`, "Mark as checked", async (dialog) => {
    await dialog.getByRole("button", { name: "Show bank details" }).click();
    await expect(dialog).toContainText(EMEKAS_ACCOUNT.number);
    await dialog.getByLabel("Test-transfer reference").fill("TEST EMEKA");
  });

  await review(kemi, "drivers", EMEKA.name);
  await review(kemi, "cars", EMEKA.plate);
  await setUpLogin(emeka, EMEKA);
  await signIn(emeka, EMEKA, "/driver");
});

test("4. each department does its own part of a campaign", async ({ browser }) => {
  const obinna = await newBrowser(browser);
  await signInStaff(obinna, OBINNA, "Operations");
  const campaign = await openRecord(obinna, "/admin/campaigns", CAMPAIGN.name);
  await obinna.goto(`${campaign}?tab=artwork`);
  await act(obinna, "Approve", "Approve");

  const kemi = await newBrowser(browser);
  await signInStaff(kemi, KEMI, "Compliance");
  await kemi.goto("/admin/compliance?kind=artwork");
  await kemi.getByRole("link", { name: `${CAMPAIGN.name} wrap`, exact: true }).click();
  await kemi.waitForURL("**/compliance/artwork/**");
  await act(kemi, "Approve", "Approve");

  const fatima = await newBrowser(browser);
  await signInStaff(fatima, FATIMA, "Finance");
  await sendQuotation(fatima, campaign.split("/").at(-1)!, "1000000", "100000");

  // 1,100,000 and 7.5% VAT.
  const zainab = await newBrowser(browser);
  await signIn(zainab, ZAINAB, "/advertiser");
  await zainab.goto(await emailedLink(ZAINAB.email, "Quotation ready for review"));
  await expect(zainab.getByRole("region", { name: "Quotation" })).toContainText("1,182,500.00");
});

for (const [person, department] of JOINING)
  test(`5. ${department} may do its own work and no one else's`, async ({ browser }) => {
    const page = await newBrowser(browser);
    await signInStaff(page, person, department);
    await mayDoOnly(page, department);

    // The records every department reads: a company's is reached from its own list only by
    // Customer Service, so its address is taken as the Super Admin would send it.
    const ada = await newBrowser(browser);
    await signInStaff(ada, ADA, "Super Admin");
    const campaign = await openRecord(ada, "/admin/campaigns", CAMPAIGN.name);
    await isOfferedOnly(page, department, {
      driver: await openRecord(ada, "/admin/drivers", EMEKA.name),
      company: await openRecord(ada, "/admin/companies", MISTYPED),
      campaign,
      money: `${campaign}?tab=money`,
    });
  });

test("6. enquiries and a help message reach the inbox and are answered", async ({ browser }) => {
  const visitor = await newBrowser(browser);
  for (const { name, email, company } of [HALIMA, PETER]) {
    await visitor.goto("/");
    const form = visitor.getByRole("region", { name: "Ask a question" });
    await form.getByLabel("Company").fill(company);
    await form.getByLabel("Contact name").fill(name);
    await form.getByLabel("Email address").fill(email);
    await form.getByLabel("Your question").fill(`Can ${company} advertise on ten cars?`);
    await form.getByRole("button", { name: "Send question" }).click();
    await expect(form.getByText("Your question has been sent to Terrax Media.")).toBeVisible();
  }

  const zainab = await newBrowser(browser);
  await signIn(zainab, ZAINAB, "/advertiser");
  await zainab.goto("/advertiser/help");
  await zainab.getByLabel("What is it about?").selectOption({ label: "My account" });
  await zainab.getByLabel("Tell us what happened").fill("Our name is spelt wrong.");
  await zainab.getByRole("button", { name: "Send message" }).click();
  await zainab.waitForURL(/\/advertiser\/help\/[0-9a-f-]{36}$/);
  await expect(zainab.getByText("With Customer Service")).toBeVisible();

  const chika = await newBrowser(browser);
  await signInStaff(chika, CHIKA, "Customer Service");
  const open = async (company: string) => {
    await chika.goto(INBOX);
    await chika.getByRole("link", { name: company, exact: true }).click();
    await expect(chika.getByRole("heading", { level: 1, name: company })).toBeVisible();
  };

  await test.step("one enquiry becomes a company, the other is closed", async () => {
    await open(HALIMA.company);
    await expect(chika.getByText(`Can ${HALIMA.company} advertise on ten cars?`)).toBeVisible();
    await act(chika, "Add as company", "Add company", (dialog) =>
      expect(dialog.getByLabel("Login email")).toHaveValue(HALIMA.email),
    );
    const halima = await newBrowser(browser);
    await acceptInvite(halima, HALIMA);

    await open(PETER.company);
    await act(chika, "Close enquiry", "Close enquiry", (dialog) =>
      dialog.getByLabel("Reason").fill("Answered by phone"),
    );
    await chika.goto(INBOX);
    await expect(chika.getByRole("link", { name: MISTYPED, exact: true })).toBeVisible();
    for (const { company } of [HALIMA, PETER])
      await expect(chika.getByRole("link", { name: company, exact: true })).toHaveCount(0);
  });

  await test.step("the company's message is answered, and it sees the answers", async () => {
    await open(MISTYPED);
    await expect(chika.getByText("Our name is spelt wrong.")).toBeVisible();
    await chika.getByRole("textbox", { name: "Reply" }).fill("Sorry. How should it be?");
    await chika.getByRole("button", { name: "Send", exact: true }).click();
    await expect(chika.getByText("Waiting on the customer")).toBeVisible();

    await zainab.reload();
    await expect(zainab.getByText("Terrax Media replied")).toBeVisible();
    await expect(zainab.getByText("Sorry. How should it be?")).toBeVisible();
    await zainab.getByLabel("Your reply").fill("With one m.");
    await zainab.getByRole("button", { name: "Send message" }).click();
    await expect(zainab.getByText("With Customer Service")).toBeVisible();

    await open(MISTYPED);
    await expect(chika.getByText("With one m.")).toBeVisible();
    await chika.getByRole("textbox", { name: "Reply" }).fill("Thank you, we will put it right.");
    await chika.getByRole("button", { name: "Send and resolve" }).click();
    await expect(chika.getByRole("textbox", { name: "Reply" })).toBeHidden();

    await zainab.reload();
    await expect(zainab.getByText("Resolved", { exact: true })).toBeVisible();
    await expect(zainab.getByText("Thank you, we will put it right.")).toBeVisible();
  });
});

test("7. staff correct a driver's and a company's details, and no one their own login", async ({
  browser,
}) => {
  await test.step("Operations corrects the driver", async () => {
    const obinna = await newBrowser(browser);
    await signInStaff(obinna, OBINNA, "Operations");
    await openRecord(obinna, "/admin/drivers", EMEKA.name);
    await recordAction(obinna, "Edit details", "Save", async (dialog) => {
      await dialog.getByLabel("Licence number").fill("ABJ12345AA01");
      await dialog.getByLabel("Garki", { exact: true }).check();
    });
    const emeka = await newBrowser(browser);
    await signIn(emeka, EMEKA, "/driver");
    await emeka.goto("/driver/profile");
    await expect(emeka.getByLabel("Licence number")).toHaveValue("ABJ12345AA01");
    await expect(emeka.getByText("Garki, Wuse", { exact: true })).toBeVisible();
  });

  await test.step("Customer Service corrects the company, Finance only where bills go", async () => {
    const chika = await newBrowser(browser);
    await signInStaff(chika, CHIKA, "Customer Service");
    const company = await openRecord(chika, "/admin/companies", MISTYPED);
    await recordAction(chika, "Edit details", "Save", async (dialog) => {
      await dialog.getByLabel("Company name").fill(ZAINAB.company);
      await dialog.getByLabel("Campaign contact", { exact: true }).fill(ZAINAB.name);
      await dialog.getByLabel("Campaign contact phone").fill(ZAINAB.phone);
    });
    await expect(chika.getByRole("heading", { level: 1, name: ZAINAB.company })).toBeVisible();

    const fatima = await newBrowser(browser);
    await signInStaff(fatima, FATIMA, "Finance");
    await fatima.goto(company);
    await recordAction(fatima, "Edit billing details", "Save", async (dialog) => {
      await expect(dialog.getByLabel("Company name")).toHaveCount(0);
      await dialog.getByLabel("Billing contact", { exact: true }).fill("Sade Yusuf");
      await dialog.getByLabel("Billing email").fill("accounts@lemon.example");
    });

    const zainab = await newBrowser(browser);
    await signIn(zainab, ZAINAB, "/advertiser");
    await zainab.goto("/advertiser/account");
    await expect(zainab.getByLabel("Legal or trading name")).toHaveValue(ZAINAB.company);
    const billing = zainab.getByRole("group", { name: "Billing contact" });
    await expect(billing.getByLabel("Name")).toHaveValue("Sade Yusuf");
    await expect(billing.getByLabel("Email")).toHaveValue("accounts@lemon.example");
    const contact = zainab.getByRole("group", { name: "Campaign contact" });
    await expect(contact.getByLabel("Name")).toHaveValue(ZAINAB.name);
    await expect(contact.getByLabel("Phone")).toHaveValue(ZAINAB.phone);
  });

  await test.step("a Super Admin can't change their own departments or status", async () => {
    const dayo = await newBrowser(browser);
    await signInStaff(dayo, DAYO, "Super Admin");
    const own = await openRecord(dayo, "/admin/administration", DAYO.name);
    await expect(dayo.getByText("You can't change your own departments.")).toBeVisible();
    await expect(dayo.getByRole("button", { name: "Suspend", exact: true })).toHaveCount(0);
    const answer = await dayo.request.patch(`${API}/admin/users/${own.split("/").at(-1)}`, {
      headers: { Authorization: `Bearer ${await sessionOf(dayo)}` },
      data: { status: "suspended" },
    });
    expect([answer.status(), (await answer.json()).error.code]).toEqual([
      409,
      "SELF_LOGIN_CHANGE_FORBIDDEN",
    ]);
  });
});

test("8. a changed department takes the old rights away at once and gives the new", async ({
  browser,
}) => {
  const kemi = await newBrowser(browser);
  await signInStaff(kemi, KEMI, "Compliance");
  const dayo = await newBrowser(browser);
  await signInStaff(dayo, DAYO, "Super Admin");
  await openRecord(dayo, "/admin/administration", KEMI.name);
  await dayo.getByRole("checkbox", { name: "Compliance" }).uncheck();
  await dayo.getByRole("checkbox", { name: "Finance" }).check();
  await act(dayo, "Save departments", "Change departments", async (dialog) => {
    await expect(dialog).toContainText("Now: Compliance. New: Finance.");
    await dialog.getByLabel("Your password").fill(DAYO.password);
  });

  await isSignedOut(kemi, HOME.Compliance);
  await signInStaff(kemi, KEMI, "Finance");
  await mayDoOnly(kemi, "Finance");
});

test("9. a suspended person is out until restored", async ({ browser }) => {
  const dayo = await newBrowser(browser);
  await signInStaff(dayo, DAYO, "Super Admin");
  const ada = await newBrowser(browser);
  await signInStaff(ada, ADA, "Super Admin");
  await openRecord(ada, "/admin/administration", DAYO.name);
  await act(ada, "Suspend", "Suspend");

  const suspended = await readAs(dayo, "/me");
  expect([suspended.status, JSON.parse(suspended.body).error?.code]).toEqual([
    403,
    "USER_NOT_ACTIVE",
  ]);
  for (const where of ["/admin", "/login"]) {
    await dayo.goto(where);
    await expect
      .soft(dayo.getByRole("button", { name: "Sign in" }), `suspended, opening ${where}`)
      .toBeVisible();
  }
  const phone = await newBrowser(browser);
  await tryToSignIn(phone, DAYO.email, DAYO.password);
  await expect(phone.getByText(REFUSED)).toBeVisible();

  await act(ada, "Restore", "Restore", (dialog) =>
    dialog.getByLabel("Your password").fill(ADA.password),
  );
  await isSignedOut(dayo, "/admin");
  await signInStaff(dayo, DAYO, "Super Admin");
});

test("10. a password reset by email ends the old password and the open sessions", async ({
  browser,
}) => {
  const fatima = await newBrowser(browser);
  await signInStaff(fatima, FATIMA, "Finance");
  const phone = await newBrowser(browser);
  await phone.goto("/login");
  await phone.getByRole("link", { name: "Forgot password?" }).click();
  await phone.waitForURL("**/forgot-password");
  await phone.getByLabel("Email").fill(FATIMA.email);
  await phone.getByRole("button", { name: "Email me a link" }).click();
  await expect(phone.getByText("If that email has an account")).toBeVisible();
  expect((await readAs(fatima, "/me")).status, "asking changes nothing").toBe(200);

  const link = await emailedLink(FATIMA.email, "Reset your Cardvert password");
  await choosePassword(phone, link, FATIMAS_NEW_PASSWORD);
  await expect(phone.getByText("Your password is changed. Sign in with it.")).toBeVisible();

  await isSignedOut(fatima, HOME.Finance);
  await tryToSignIn(fatima, FATIMA.email, FATIMA.password);
  await expect(fatima.getByText(REFUSED)).toBeVisible();
  await signInStaff(fatima, { ...FATIMA, password: FATIMAS_NEW_PASSWORD }, "Finance");

  const other = await newBrowser(browser);
  await choosePassword(other, link, "Someone else chooses this");
  await expect(other.getByText("This link has expired or was already used.")).toBeVisible();
});

test("11. staff actions appear in the activity log and against the right records", async ({
  browser,
}) => {
  const dayo = await newBrowser(browser);
  await signInStaff(dayo, DAYO, "Super Admin");
  const table = dayo.getByRole("table", { name: "Activity" });
  const logOf = async (person: Person) => {
    await dayo.goto("/admin/administration/activity");
    await dayo.getByLabel("Person").selectOption({ label: person.name });
    await dayo.waitForURL(/person=[0-9a-f-]{36}/);
  };
  const did: [Person, Department, string[]][] = [
    [ADA, "Super Admin", ["Sign-in account added", "Sign-in account updated"]],
    [DAYO, "Super Admin", ["Sign-in account updated"]],
    [
      OBINNA,
      "Operations",
      ["Driver added by staff", "Campaign approved", "Driver details or status updated"],
    ],
    // Done while Kemi was in Compliance, and so it still says.
    [KEMI, "Compliance", ["Driver details approved", "Car approved", "Artwork approved"]],
    [
      FATIMA,
      "Finance",
      ["Bank details checked for payouts", "Quotation updated", "Company details updated"],
    ],
    [
      CHIKA,
      "Customer Service",
      [
        "Company added",
        "Enquiry added as a company",
        "Enquiry closed",
        "Staff replied to a message",
        "Company details updated",
      ],
    ],
  ];
  for (const [person, department, actions] of did)
    await test.step(`${person.name}'s work`, async () => {
      await logOf(person);
      for (const action of actions) {
        const row = table.getByRole("row").filter({ hasText: action }).first();
        await expect.soft(row, `${person.name}: ${action}`).toContainText(person.name);
        await expect.soft(row, `${person.name}: ${action}`).toContainText(department);
      }
    });

  await test.step("a record's own page says who changed it", async () => {
    const history = dayo.getByRole("list", { name: "Activity" }).getByRole("listitem");
    const says = async (list: string, name: string, done: [string, Person][]) => {
      await dayo.goto(`${await openRecord(dayo, list, name)}?tab=activity`);
      for (const [action, person] of done)
        await expect
          .soft(history.filter({ hasText: action }).first(), `${name}: ${action}`)
          .toContainText(person.name);
    };
    await says("/admin/drivers", EMEKA.name, [
      ["Driver details or status updated", OBINNA],
      ["Driver details approved", KEMI],
      ["Car approved", KEMI],
      ["Bank details checked for payouts", FATIMA],
    ]);
    await says("/admin/companies", ZAINAB.company, [["Company details updated", FATIMA]]);
    await says("/admin/campaigns", CAMPAIGN.name, [
      ["Campaign approved", OBINNA],
      ["Artwork approved", KEMI],
    ]);
  });

  await test.step("the stored audit event identifies whose departments changed", async () => {
    const kemi = await openRecord(dayo, "/admin/administration", KEMI.name);
    const userId = kemi.split("/").at(-1)!;
    // The Activity table shows the actor; the Super Admin audit API also identifies the target.
    const query = new URLSearchParams({
      action: "admin.user.updated",
      entity_type: "user",
      entity_id: userId,
    });
    const events = await readAs(dayo, `/admin/audit-events?${query}`);
    expect(events.status).toBe(200);
    expect(JSON.parse(events.body).items).toContainEqual(
      expect.objectContaining({
        action: "admin.user.updated",
        actor_name: DAYO.name,
        actor_departments: ["super_admin"],
        entity_type: "user",
        entity_id: userId,
        metadata: expect.objectContaining({
          sessions_revoked: true,
          staff_departments_before: ["compliance"],
          staff_departments_after: ["finance"],
        }),
      }),
    );
  });
});
