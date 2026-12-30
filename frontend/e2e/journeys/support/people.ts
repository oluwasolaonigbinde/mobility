import { expect, type Browser, type Locator, type Page } from "@playwright/test";
import { API, emailedLink, firstPassword, type Account } from "./system";

/** Signing in and out, and the company accounts people register themselves. */

export type Person = { name: string; email: string; password: string };
export type Company = Person & { company: string; phone: string };

/** A browser of their own for one person, with nothing of anyone else's in it. */
export async function newBrowser(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

/** Where each kind of person lands. */
type Home = "/admin" | "/advertiser" | "/driver" | "/fleet";

export async function signIn(page: Page, person: Person, home: Home) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Password").fill(person.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(new RegExp(`${home}(/operations)?$`));
}

/** The password page behind an emailed link. */
export async function choosePassword(page: Page, link: string, password: string) {
  await page.goto(link);
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Confirm new password").fill(password);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByRole("button", { name: "Set password" })).toBeHidden();
}

export const ADA: Person = {
  name: "Ada Obi",
  email: "ada.obi@terrax.example",
  password: "Ada chooses this one",
};

/**
 * The first Super Admin's first sign-in, and the one set-up step without a screen: the
 * invoice issuer (docs/deployment-templates.md).
 */
export async function firstStaffSignIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(ADA.email);
  await page.getByLabel("Password").fill(firstPassword());
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/change-password");
  await page.getByLabel("Current password").fill(firstPassword());
  await page.getByLabel("New password", { exact: true }).fill(ADA.password);
  await page.getByLabel("Confirm new password").fill(ADA.password);
  await page.getByRole("button", { name: "Change password" }).click();
  await page.waitForURL("**/admin");
  const issuer = await page.request.post(`${API}/admin/invoice-issuer-profiles`, {
    headers: { Authorization: `Bearer ${await sessionOf(page)}` },
    data: {
      legal_name: "Terrax Media Company Ltd",
      tax_identification_number: "2521515778093",
      company_registration_number: "8688553",
      registered_address: "73 Lome Crescent, Wuse Zone 7, Abuja",
      country_code: "NG",
      invoice_wording: "Vehicle advertising",
      numbering_prefix: "TXM",
      external_input_reference: "cardvert-synthetic-issuer",
      contact_phone: "07074200080",
      contact_email: "accounts@terrax.example",
      bank_name: "Moniepoint",
      bank_account_name: "Terrax Media Company Ltd",
      bank_account_number: "0000000000",
      verification_status: "synthetic",
    },
  });
  expect(issuer.ok(), await issuer.text()).toBe(true);
}

/** A signed-in person's session, to read the API as them. */
export async function sessionOf(page: Page): Promise<string> {
  const cookies = await page.context().cookies();
  return cookies.find((cookie) => cookie.name === "mobility_session")!.value;
}

/** For looking at a page that is about to be opened again: a short wait. */
export const now = expect.configure({ timeout: 2_000 });

/**
 * Opens a page again and again until it says this: something behind it is still working.
 * Look with `now`, so a page that is not there yet is soon opened again.
 */
export async function pageSays(
  page: Page,
  where: string,
  says: (page: Page) => Promise<void>,
  timeout = 60_000,
) {
  await expect(async () => {
    await page.goto(where);
    await says(page);
  }).toPass({ timeout });
}

/** What the API answers this person, status and body. */
export async function readAs(page: Page, where: string) {
  const response = await page.request.get(`${API}${where}`, {
    headers: { Authorization: `Bearer ${await sessionOf(page)}` },
  });
  return { status: response.status(), body: await response.text() };
}

/** Registers a company on the website, follows the emailed link and signs in. */
export async function registerCompany(page: Page, kind: "fleet" | "advertiser", who: Company) {
  await page.goto(kind === "fleet" ? "/register/fleet" : "/register/company");
  await page.getByLabel("Company name").fill(who.company);
  await page.getByLabel("Your name").fill(who.name);
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Phone").fill(who.phone);
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await choosePassword(page, await emailedLink(who.email, "registering"), who.password);
  await page.getByRole("link", { name: "Sign in" }).click();
  await signIn(page, who, `/${kind}`);
}

/** The bank fields every payee fills in: the bank's own name for the account is confirmed. */
export async function fillBankAccount(page: Page, account: Account, confirm: string) {
  await page.getByLabel("Bank", { exact: true }).selectOption({ label: account.bank });
  await page.getByLabel("Account number (10 digits)").fill(account.number);
  await expect(page.getByText(account.name)).toBeVisible();
  await page.getByRole("button", { name: confirm }).click();
}

/**
 * One staff action: the button, the question it opens, and the answer. A refusal stays in
 * the question, so it closing is the action done.
 */
export async function act(
  within: Page | Locator,
  button: string | RegExp,
  confirm: string,
  fill?: (dialog: Locator) => Promise<void>,
) {
  const page = "context" in within ? within : within.page();
  const opener = within
    .getByRole("button", { name: button, exact: true })
    .or(within.getByRole("menuitem", { name: button, exact: true }));
  const dialog = page.getByRole("dialog");
  // A press before the page is ready does nothing, so press again as a person would.
  await expect(async () => {
    if (!(await dialog.isVisible())) await opener.click({ timeout: 10_000 });
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await fill?.(dialog);
  await dialog.getByRole("button", { name: confirm, exact: true }).click();
  await expect(dialog).toBeHidden();
}
