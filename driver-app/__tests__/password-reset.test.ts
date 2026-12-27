import { createApiClient } from "../src/api/client";
import {
  PasswordResetFlow,
  RESET_COPY,
  completePasswordReset,
  requestPasswordReset,
} from "../src/session/password-reset";
import { BASE_URL, Clock, FakeBackend, SITE_URL } from "./helpers/fake-backend";
import { captureLogs, settle } from "./helpers/harness";

function setup() {
  const backend = new FakeBackend(new Clock());
  const api = createApiClient({ baseUrl: BASE_URL, fetch: (input, init) => backend.fetch(input, init) });
  const user = backend.addUser();
  const link = (token: string, state: { used?: boolean; expired?: boolean } = {}) => {
    backend.resetTokens.set(token, { userId: user.id, used: false, expired: false, ...state });
    return `${SITE_URL}/reset-password#token=${token}`;
  };
  const clipboard = { value: "" };
  const flow = new PasswordResetFlow(api, SITE_URL, {
    getString: async () => clipboard.value,
    setString: async (value) => {
      clipboard.value = value;
    },
  });
  return { backend, api, user, link, clipboard, flow };
}

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.restore());

const GOOD = "a brand new password";

describe("forgot password", () => {
  it("gives the same answer whether or not the email has an account", async () => {
    const { api, backend } = setup();
    await expect(requestPasswordReset(api, " Someone@Example.com ")).resolves.toEqual({
      done: RESET_COPY.requestDone,
      email: "someone@example.com",
    });
    expect(JSON.parse(backend.calls[0]!.body)).toEqual({ email: "someone@example.com" });
    expect(backend.calls[0]!.token).toBeNull();
  });

  it("validates the email and maps refusals to the website's wording", async () => {
    const { api, backend } = setup();
    await expect(requestPasswordReset(api, "nope")).resolves.toEqual({
      emailError: RESET_COPY.emailInvalid,
      email: "nope",
    });
    expect(backend.calls).toHaveLength(0);
    for (const [code, message] of [
      ["EMAIL_NOT_CONFIGURED", RESET_COPY.requestNotConfigured],
      ["PASSWORD_RESET_RATE_LIMITED", RESET_COPY.requestRateLimited],
      ["RATE_LIMIT_UNAVAILABLE", RESET_COPY.requestUnavailable],
      ["ANYTHING_ELSE", RESET_COPY.requestUnavailable],
    ] as const) {
      backend.failNext("/password-reset/request", { status: 429, code });
      await expect(requestPasswordReset(api, "a@example.com")).resolves.toEqual({ error: message, email: "a@example.com" });
    }
    backend.failNext("/password-reset/request", "network");
    await expect(requestPasswordReset(api, "a@example.com")).resolves.toMatchObject({ error: RESET_COPY.requestUnavailable });
  });
});

describe("reset password", () => {
  it("validates the passwords before any request", async () => {
    const { api, backend } = setup();
    await expect(completePasswordReset(api, { token: "t", newPassword: "short", confirmPassword: "short" })).resolves.toEqual({
      fieldErrors: { newPassword: RESET_COPY.passwordShort },
    });
    await expect(completePasswordReset(api, { token: "t", newPassword: GOOD, confirmPassword: "other" })).resolves.toEqual({
      fieldErrors: { confirmPassword: RESET_COPY.passwordsDiffer },
    });
    await expect(completePasswordReset(api, { token: " ", newPassword: GOOD, confirmPassword: GOOD })).resolves.toMatchObject({ error: expect.any(String) });
    expect(backend.calls).toHaveLength(0);
  });

  it("resets with a pasted link, clears the clipboard and forgets the link", async () => {
    const { backend, user, link, clipboard, flow } = setup();
    const pasted = link("fresh-token");
    clipboard.value = pasted;
    const seen: boolean[] = [];
    const stop = flow.subscribe((state) => seen.push(state.pending));
    await expect(flow.pasteLink(pasted)).resolves.toBe(true);
    expect(clipboard.value).toBe("");
    expect(flow.getState()).toEqual({ hasLink: true, pending: false });
    await flow.complete(GOOD, GOOD);
    expect(flow.getState()).toEqual({ hasLink: false, pending: false, done: RESET_COPY.resetDone });
    expect(seen).toContain(true);
    stop();
    expect(user.password).toBe(GOOD);
    expect(JSON.parse(backend.callsTo("/password-reset/complete")[0]!.body)).toEqual({ token: "fresh-token", new_password: GOOD });
    // The token is gone: a second submit does nothing.
    await flow.complete(GOOD, GOOD);
    expect(backend.callsTo("/password-reset/complete")).toHaveLength(1);
    expect(JSON.stringify(logs.entries)).not.toContain("fresh-token");
  });

  it.each([
    ["an expired link", { expired: true }],
    ["a used link", { used: true }],
  ])("refuses %s and offers a new one", async (_name, state) => {
    const { link, flow } = setup();
    await flow.pasteLink(link("old-token", state));
    await flow.complete(GOOD, GOOD);
    expect(flow.getState()).toEqual({
      hasLink: false,
      pending: false,
      error: RESET_COPY.linkInvalid,
      requestNewLink: true,
    });
  });

  it("keeps the link for another try after a password the server refuses", async () => {
    const { backend, link, flow } = setup();
    await flow.pasteLink(link("good-token"));
    backend.failNext("/password-reset/complete", { status: 400, code: "PASSWORD_TOO_SHORT" });
    await flow.complete(GOOD, GOOD);
    expect(flow.getState()).toEqual({
      hasLink: true,
      pending: false,
      fieldErrors: { newPassword: RESET_COPY.passwordShort },
    });
    backend.failNext("/password-reset/complete", "network");
    await flow.complete(GOOD, GOOD);
    expect(flow.getState()).toEqual({ hasLink: true, pending: false, error: RESET_COPY.resetFailed });
    await flow.complete(GOOD, "mismatch");
    expect(flow.getState().fieldErrors?.confirmPassword).toBe(RESET_COPY.passwordsDiffer);
    await flow.complete(GOOD, GOOD);
    expect(flow.getState().done).toBe(RESET_COPY.resetDone);
  });

  it("explains a link that is not a reset link from this site", async () => {
    const { flow } = setup();
    for (const [text, message] of [
      ["hello", RESET_COPY.notALink],
      ["https://evil.example/reset-password#token=t", RESET_COPY.wrongSite],
      [`${SITE_URL}/apply#application_access_token=t`, RESET_COPY.wrongPage],
      [`${SITE_URL}/reset-password`, RESET_COPY.linkIncomplete],
    ] as const) {
      await expect(flow.pasteLink(text)).resolves.toBe(false);
      expect(flow.getState()).toEqual({ hasLink: false, pending: false, error: message });
    }
    await flow.complete(GOOD, GOOD); // no link: nothing happens
    expect(flow.getState().done).toBeUndefined();
  });

  it("lets a new link replace one that is still being checked, ignoring the old answer", async () => {
    const { backend, user, link, flow } = setup();
    const expired = link("expired-token", { expired: true });
    const fresh = link("fresh-token");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const realFetch = backend.fetch;
    let held = false;
    backend.fetch = async (input, init) => {
      const response = await realFetch(input, init);
      if (!held) {
        held = true;
        await gate; // the first (expired) answer is slow to arrive
      }
      return response;
    };
    await flow.pasteLink(expired);
    const stale = flow.complete(GOOD, GOOD);
    await settle();
    expect(flow.getState().pending).toBe(true);
    await flow.pasteLink(fresh);
    release();
    await stale;
    // The old link's "expired" did not land on the new link.
    expect(flow.getState()).toEqual({ hasLink: true, pending: false });
    await flow.complete(GOOD, GOOD);
    expect(flow.getState().done).toBe(RESET_COPY.resetDone);
    expect(user.password).toBe(GOOD);
  });

  it("forgets everything when the screen closes", async () => {
    const { backend, link, flow } = setup();
    await flow.pasteLink(link("some-token"));
    flow.clear();
    expect(flow.getState()).toEqual({ hasLink: false, pending: false });
    await flow.complete(GOOD, GOOD);
    expect(backend.callsTo("/password-reset/complete")).toHaveLength(0);
  });
});
