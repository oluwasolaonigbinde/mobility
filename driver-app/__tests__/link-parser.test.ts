import {
  ACCOUNT_SETUP_LINK,
  APPLICATION_LINK,
  RESET_PASSWORD_LINK,
  parseEmailLink,
  takePastedLink,
} from "../src/session/link-parser";

const SITE = "https://app.cardvert.example";
const parse = (link: string, kind = RESET_PASSWORD_LINK, site = SITE) => parseEmailLink(link, site, kind);

describe("email link parser", () => {
  it("reads the token from a reset link on the configured site", () => {
    expect(parse(`${SITE}/reset-password#token=abc-123_x`)).toEqual({ ok: true, token: "abc-123_x" });
    expect(parse(`  ${SITE}/reset-password#token=abc%2D123\n`)).toEqual({ ok: true, token: "abc-123" });
    expect(parse("HTTPS://APP.Cardvert.Example:443/reset-password#token=t")).toEqual({ ok: true, token: "t" });
    expect(parse(`${SITE}/reset-password?#token=t`)).toEqual({ ok: true, token: "t" });
    expect(parse(`${SITE}/reset-password#other=1&token=t`)).toEqual({ ok: true, token: "t" });
    expect(parse("https://host.example:8443/reset-password#token=t", RESET_PASSWORD_LINK, "https://host.example:8443")).toEqual({ ok: true, token: "t" });
  });

  it.each([
    "",
    "reset my password",
    "app.cardvert.example/reset-password#token=t",
    `${SITE}/reset-password#token=a b`,
    "https:/app.cardvert.example/reset-password#token=t",
  ])("says %p is not a link", (text) => {
    expect(parse(text)).toEqual({ ok: false, problem: "not_a_link" });
  });

  it.each([
    "http://app.cardvert.example/reset-password#token=t",
    "cardvert://app.cardvert.example/reset-password#token=t",
    "https://evil.example/reset-password#token=t",
    "https://app.cardvert.example.evil.example/reset-password#token=t",
    "https://evil.example/app.cardvert.example/reset-password#token=t",
    "https://app.cardvert.example@evil.example/reset-password#token=t",
    "https://user:pw@app.cardvert.example/reset-password#token=t",
    "https://app.cardvert.example:8443/reset-password#token=t",
    "https://app.cardvert.example./reset-password#token=t",
    "https://аpp.cardvert.example/reset-password#token=t", // Cyrillic "а"
  ])("refuses the wrong site %p", (link) => {
    expect(parse(link)).toEqual({ ok: false, problem: "wrong_site" });
  });

  it.each([
    `${SITE}/reset-password/#token=t`,
    `${SITE}/reset-password/extra#token=t`,
    `${SITE}/Reset-Password#token=t`,
    `${SITE}/reset%2Dpassword#token=t`,
    `${SITE}/driver-account-setup#token=t`,
    `${SITE}/#token=t`,
    `${SITE}#token=t`,
    `${SITE}/reset-password?next=/x#token=t`,
    `${SITE}/reset-password#application_access_token=t`,
    `${SITE}/reset-password?token=query-token`,
    `${SITE}/reset-password#Token=t`,
  ])("refuses the wrong page or key %p", (link) => {
    expect(parse(link)).toEqual({ ok: false, problem: "wrong_page" });
  });

  it.each([
    `${SITE}/reset-password`,
    `${SITE}/reset-password#`,
    `${SITE}/reset-password#token=`,
    `${SITE}/reset-password#token`,
    `${SITE}/reset-password#token=a&token=b`,
    `${SITE}/reset-password#token=${"x".repeat(513)}`,
    `${SITE}/reset-password#token=a%00b`,
    `${SITE}/reset-password#token=a+b`,
    `${SITE}/reset-password#token=%E0%A4%A`,
  ])("says %p is incomplete", (link) => {
    expect(parse(link)).toEqual({ ok: false, problem: "incomplete" });
  });

  it("serves the application and account-setup links PR5 will add", () => {
    expect(parse(`${SITE}/apply?step=vehicle#application_access_token=tok`, APPLICATION_LINK)).toEqual({ ok: true, token: "tok" });
    expect(parse(`${SITE}/apply#application_access_token=tok`, APPLICATION_LINK)).toEqual({ ok: true, token: "tok" });
    expect(parse(`${SITE}/apply?step=vehicle#token=tok`, APPLICATION_LINK)).toEqual({ ok: false, problem: "wrong_page" });
    expect(parse(`${SITE}/driver-account-setup#token=tok`, ACCOUNT_SETUP_LINK)).toEqual({ ok: true, token: "tok" });
    expect(parse(`${SITE}/reset-password#token=tok`, ACCOUNT_SETUP_LINK)).toEqual({ ok: false, problem: "wrong_page" });
  });

  it("fails closed when the configured site is not an https origin", () => {
    expect(parse(`${SITE}/reset-password#token=t`, RESET_PASSWORD_LINK, "http://app.cardvert.example")).toEqual({ ok: false, problem: "not_a_link" });
    expect(parse(`${SITE}/reset-password#token=t`, RESET_PASSWORD_LINK, "")).toEqual({ ok: false, problem: "not_a_link" });
  });
});

describe("pasted link", () => {
  const link = `${SITE}/reset-password#token=secret-token`;
  const clipboardWith = (value: string) => {
    const state = { value };
    return {
      state,
      getString: async () => state.value,
      setString: async (next: string) => {
        state.value = next;
      },
    };
  };

  it("clears the clipboard when it still holds the link", async () => {
    const clipboard = clipboardWith(`${link}\n`);
    await expect(takePastedLink(link, SITE, RESET_PASSWORD_LINK, clipboard)).resolves.toEqual({ ok: true, token: "secret-token" });
    expect(clipboard.state.value).toBe("");
  });

  it("leaves the clipboard alone when it holds something else, or the link was refused", async () => {
    const other = clipboardWith("my shopping list");
    await takePastedLink(link, SITE, RESET_PASSWORD_LINK, other);
    expect(other.state.value).toBe("my shopping list");
    const bad = "https://evil.example/reset-password#token=t";
    const refused = clipboardWith(bad);
    await expect(takePastedLink(bad, SITE, RESET_PASSWORD_LINK, refused)).resolves.toEqual({ ok: false, problem: "wrong_site" });
    expect(refused.state.value).toBe(bad);
  });

  it("still returns the token when the clipboard can't be read, or there is none", async () => {
    const broken = {
      getString: async () => {
        throw new Error("denied");
      },
      setString: async () => undefined,
    };
    await expect(takePastedLink(link, SITE, RESET_PASSWORD_LINK, broken)).resolves.toEqual({ ok: true, token: "secret-token" });
    await expect(takePastedLink(link, SITE, RESET_PASSWORD_LINK)).resolves.toEqual({ ok: true, token: "secret-token" });
  });
});
