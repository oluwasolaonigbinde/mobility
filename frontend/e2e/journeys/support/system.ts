import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * What stands around the journeys' website (scripts/run_journeys.sh): the inbox, the
 * Paystack stand-in, the clock, and the database to check a result in. Never to make one:
 * whatever a person would do is done on the screen.
 */

export const API = "http://127.0.0.1:48170/api/v1";
const INBOX = "http://127.0.0.1:38025/api/v1";
const PAYSTACK = "http://127.0.0.1:38080";
const PROJECT = "cardvert-journeys";
const ROOT = path.resolve(__dirname, "../../../..");

/** The first Super Admin's password, as the documented command printed it. */
export const firstPassword = () =>
  readFileSync(path.join(process.env.JOURNEYS_DIR!, "first-password"), "utf8").trim();

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${url} answered ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

// --- the inbox ------------------------------------------------------------------------

type Email = { ID: string; Subject: string; Text: string };

/** The newest unread email to an address with these words in its subject; it is then read. */
export async function openEmail(to: string, subject: string): Promise<Email> {
  let id: string | undefined;
  await expect
    .poll(
      async () => {
        const query = encodeURIComponent(`to:"${to}" subject:"${subject}" is:unread`);
        const { messages } = await json<{ messages: Email[] }>(`${INBOX}/search?query=${query}`);
        id = messages[0]?.ID;
        return id;
      },
      { message: `an email to ${to} about "${subject}"`, timeout: 60_000 },
    )
    .toBeTruthy();
  return json<Email>(`${INBOX}/message/${id}`);
}

/** The one link in an email. It must lead to this website: a real one is never opened. */
export async function emailedLink(to: string, subject: string): Promise<string> {
  const { Text } = await openEmail(to, subject);
  const links = Text.match(/https?:\/\/\S+/g) ?? [];
  // Links sign people in, so a failure says how many there are and where they go, no more.
  const origins = links.map((link) => new URL(link).origin);
  const website = new URL(test.info().project.use.baseURL!).origin;
  expect(origins, `the links in the email "${subject}" to ${to}`).toEqual([website]);
  return links[0]!;
}

// --- Paystack and the banks behind it -----------------------------------------------------

export type Account = { bank: string; number: string; name: string };
export type Transfer = {
  reference: string;
  status: string;
  /** In kobo. */
  amount: number;
  recipient: { details: { account_number: string; account_name: string } };
};
type Desk = {
  payments: { reference: string; status: string; amount: number }[];
  transfers: Transfer[];
  webhooks: { event: string; reference: string; deliveries: { status: number }[] }[];
};

const BANK_CODES: Record<string, string> = {
  "Zenith Bank": "057",
  "Guaranty Trust Bank": "058",
  "Access Bank": "044",
};

const tell = (where: string, body?: object) =>
  json<{ status: number; answer: unknown }>(`${PAYSTACK}${where}`, {
    method: "POST",
    body: body && JSON.stringify(body),
  });

export const paystack = () => json<Desk>(PAYSTACK);

/** An account that exists at the bank, so its name can be looked up and money can reach it. */
export async function openBankAccount(account: Account) {
  await tell("/accounts", {
    bank_code: BANK_CODES[account.bank],
    account_number: account.number,
    account_name: account.name,
  });
}

/** Every transfer Cardvert has asked for, once there are this many. */
export async function transfersAsked(count: number): Promise<Transfer[]> {
  await expect
    .poll(async () => (await paystack()).transfers.length, { message: "transfers asked" })
    .toBe(count);
  return (await paystack()).transfers;
}

/** The bank's answer to one transfer, sent to Cardvert as Paystack sends it. */
export async function bankAnswers(transfer: Transfer, status: "success" | "failed" | "reversed") {
  const { status: answered } = await tell(`/transfers/${transfer.reference}`, { status });
  expect(answered, "Cardvert takes Paystack's webhook").toBe(200);
}

/** Paystack sends a webhook it already sent, byte for byte, as it does when unsure. */
export async function repeatWebhook(event: string, reference: string) {
  const { webhooks } = await paystack();
  const index = webhooks.findIndex((sent) => sent.event === event && sent.reference === reference);
  expect(index, `${event} for ${reference} was sent before`).toBeGreaterThanOrEqual(0);
  return tell(`/webhooks/${index}`);
}

// --- the clock ------------------------------------------------------------------------

const compose = (...args: string[]) =>
  execFileSync(
    "docker",
    [
      "compose",
      "--env-file",
      "/dev/null",
      "-p",
      PROJECT,
      "--profile",
      "full",
      "-f",
      "docker-compose.yml",
      "-f",
      "frontend/e2e/support/docker-compose.r59.yml",
      "-f",
      "frontend/e2e/support/docker-compose.journeys.yml",
      ...args,
    ],
    { cwd: ROOT, encoding: "utf8", stdio: "pipe" },
  );

/** Only GitHub's runners let the clock be moved. */
export const clockMoves = process.env.GITHUB_ACTIONS === "true";

/**
 * Moves the machine's clock forward, to `date`'s words in UTC, an hour behind Nigeria:
 * "next monday 07:59". The worker is started again, because it would first run every
 * five-minute job of the days between. Sign in again afterwards: the logins have expired.
 */
export function moveClock(to: string) {
  if (!clockMoves)
    throw new Error(`The journey goes on at ${to}: only GitHub's runners can move the clock.`);
  compose("stop", "worker");
  execFileSync(path.join(ROOT, "scripts/ci_move_clock.sh"), ["move", to], { stdio: "inherit" });
  compose("start", "worker");
}

const ROUND = 5 * 60_000;

/**
 * Cardvert's worker pays in rounds, every five minutes: what one round approves, the next
 * sends. Moves to just before the next round and sees it through.
 */
export async function nextPaymentRound() {
  const round = Math.ceil((Date.now() + 20_000) / ROUND) * ROUND;
  if (round - Date.now() > 40_000) moveClock(new Date(round - 20_000).toISOString());
  await new Promise((over) => setTimeout(over, round + 15_000 - Date.now()));
}

// --- the database, to read ----------------------------------------------------------------

/** The rows of one SELECT, in a transaction that can't write. */
export function read<T>(select: string): T[] {
  const sql = `BEGIN READ ONLY; SELECT coalesce(json_agg(r), '[]') FROM (${select}) r; COMMIT;`;
  const out = compose(
    "exec",
    "-T",
    "db",
    "psql",
    "-qXAt",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "mobility",
    "-c",
    sql,
  );
  return JSON.parse(out) as T[];
}
