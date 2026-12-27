import { SESSION_COPY, SessionManager, type SessionHooks } from "../src/session/session";
import { BASE_URL, Clock, FakeBackend, MemorySecrets } from "./helpers/fake-backend";
import { captureLogs, settle } from "./helpers/harness";

const MINUTE = 60_000;

function setup(hooks: Partial<SessionHooks> = {}) {
  const clock = new Clock();
  const backend = new FakeBackend(clock);
  const secrets = new MemorySecrets();
  const removed: string[] = [];
  const allHooks: SessionHooks = {
    hasTripData: async () => false,
    removeDriverData: async (driverId) => {
      removed.push(driverId);
    },
    guardSignOut: (attempt) => attempt(null),
    ...hooks,
  };
  const create = () =>
    new SessionManager({ baseUrl: BASE_URL, secrets, hooks: allHooks, fetch: backend.fetch, now: clock.now });
  return { clock, backend, secrets, removed, create, session: create() };
}

const savedToken = (secrets: MemorySecrets) =>
  (JSON.parse(secrets.values.get("cardvert.session") ?? "null") as { token: string } | null)?.token;

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.restore());

describe("sign-in", () => {
  it("signs a driver in and keeps only the token, in secure storage", async () => {
    const { backend, secrets, session } = setup();
    const user = backend.addUser();
    await expect(session.login(`  ${user.email.toUpperCase()} `, user.password)).resolves.toEqual({ status: "signed_in" });
    expect(session.getState()).toEqual({
      status: "active",
      driverId: user.id,
      lapseReason: null,
      accountSwitchPending: false,
    });
    expect(session.canUpload()).toBe(true);
    const stored = [...secrets.values.entries()].map(([key, value]) => `${key}=${value}`).join("\n");
    expect(stored).toContain(savedToken(secrets));
    expect(stored).not.toContain(user.password);
    expect(stored).not.toContain(user.email);
    expect(JSON.parse(backend.calls[0]!.body)).toEqual({ email: user.email, password: user.password });
    expect(backend.calls[0]!.token).toBeNull();
  });

  it("validates the form as the website does, before any request", async () => {
    const { backend, session } = setup();
    await expect(session.login("not-an-email", "")).resolves.toEqual({
      status: "invalid",
      fieldErrors: { email: SESSION_COPY.emailInvalid, password: SESSION_COPY.passwordMissing },
    });
    expect(backend.calls).toHaveLength(0);
  });

  it("refuses a non-driver account and stores nothing", async () => {
    const { backend, secrets, session } = setup();
    const admin = backend.addUser({ role: "admin", email: "admin@example.com" });
    await expect(session.login(admin.email, admin.password)).resolves.toEqual({
      status: "failed",
      error: "This app is for Cardvert drivers.",
    });
    // Even if a session were issued for another role, the app would not keep it.
    backend.failNext("/auth/login", {
      body: { access_token: backend.issueToken(admin).token, expires_in: 3600, user: { id: admin.id, role: "admin", must_change_password: false } },
    });
    await expect(session.login(admin.email, admin.password)).resolves.toEqual({
      status: "failed",
      error: "This app is for Cardvert drivers.",
    });
    expect(secrets.values.size).toBe(0);
    expect(session.getState().status).toBe("signed_out");
  });

  it.each([
    [{ status: 401, code: "INVALID_CREDENTIALS" }, SESSION_COPY.invalidCredentials],
    [{ status: 403, code: "USER_NOT_ACTIVE" }, SESSION_COPY.invalidCredentials],
    [{ status: 503, code: "RATE_LIMIT_UNAVAILABLE" }, SESSION_COPY.signInUnavailable],
    ["network" as const, SESSION_COPY.unreachable],
    [{ body: null }, SESSION_COPY.signInUnavailable],
  ])("maps a failed sign-in %p to the website's wording", async (fault, message) => {
    const { backend, session } = setup();
    const user = backend.addUser();
    backend.failNext("/auth/login", fault);
    await expect(session.login(user.email, user.password)).resolves.toEqual({ status: "failed", error: message });
  });

  it("says how long to wait when sign-in is rate limited", async () => {
    const { backend, session } = setup();
    const user = backend.addUser();
    backend.fetch = async () =>
      new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "x", details: { retry_after_seconds: 42 } } }), { status: 429 });
    const limited = new SessionManager({ baseUrl: BASE_URL, secrets: new MemorySecrets(), hooks: { hasTripData: async () => false, removeDriverData: async () => undefined, guardSignOut: (attempt) => attempt(null) }, fetch: backend.fetch });
    await expect(limited.login(user.email, user.password)).resolves.toEqual({
      status: "failed",
      error: "Too many attempts. Try again in 1 minute.",
    });
    void session;
  });

  it("lands on Change password when the account must change it, and locks uploads", async () => {
    const { backend, session } = setup();
    const user = backend.addUser({ mustChangePassword: true });
    await expect(session.login(user.email, user.password)).resolves.toEqual({ status: "must_change_password" });
    expect(session.getState().status).toBe("must_change_password");
    expect(session.canUpload()).toBe(false);
  });

  it("restores the session in a new process", async () => {
    const { backend, session, create } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    const next = create();
    expect(next.getState().status).toBe("loading");
    await next.restore();
    expect(next.getState()).toMatchObject({ status: "active", driverId: user.id });
  });
});

describe("refresh", () => {
  it("refreshes under 20 minutes left, shares one request between callers, and at most every 5 minutes", async () => {
    const { backend, clock, secrets, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    const first = savedToken(secrets);
    clock.advance(39 * MINUTE);
    await expect(session.refreshIfNeeded()).resolves.toBe("fresh");
    clock.advance(2 * MINUTE);
    // The screens and the background task ask at the same moment: one request.
    await expect(Promise.all([session.refreshIfNeeded(), session.refreshIfNeeded(), session.refreshIfNeeded()])).resolves.toEqual(["refreshed", "refreshed", "refreshed"]);
    expect(backend.callsTo("/auth/refresh")).toHaveLength(1);
    expect(savedToken(secrets)).not.toBe(first);
    expect(session.getState().status).toBe("active");
    await expect(session.refreshIfNeeded()).resolves.toBe("fresh");
  });

  it("keeps the token when the network fails, and waits 5 minutes before trying again", async () => {
    const { backend, clock, secrets, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    const token = savedToken(secrets);
    clock.advance(45 * MINUTE);
    backend.failNext("/auth/refresh", "network");
    await expect(session.refreshIfNeeded()).resolves.toBe("unreachable");
    expect(savedToken(secrets)).toBe(token);
    expect(session.getState().status).toBe("active");
    await expect(session.refreshIfNeeded()).resolves.toBe("throttled");
    clock.advance(4 * MINUTE);
    await expect(session.refreshIfNeeded()).resolves.toBe("throttled");
    expect(backend.callsTo("/auth/refresh")).toHaveLength(1);
    clock.advance(MINUTE);
    backend.failNext("/auth/refresh", { status: 503, code: "DOWN" });
    await expect(session.refreshIfNeeded()).resolves.toBe("failed");
    expect(savedToken(secrets)).toBe(token);
    clock.advance(5 * MINUTE);
    await expect(session.refreshIfNeeded()).resolves.toBe("refreshed");
  });

  it("clears the token into the lapse state when the session was revoked", async () => {
    const { backend, clock, secrets, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    user.sessionVersion += 1; // signed out everywhere from another device
    clock.advance(45 * MINUTE);
    await expect(session.refreshIfNeeded()).resolves.toBe("revoked");
    expect(savedToken(secrets)).toBeUndefined();
    expect(session.getState()).toEqual({
      status: "lapsed",
      driverId: user.id,
      lapseReason: "revoked",
      accountSwitchPending: false,
    });
    await expect(session.refreshIfNeeded()).resolves.toBe("no_session");
  });

  it("stops refreshing once the 12-hour cap leaves nothing to gain, then lapses at the cap", async () => {
    const { backend, clock, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    // Refresh through the day; each new token is clamped to the cap.
    for (let minutes = 45; minutes <= 11 * 60 + 15; minutes += 45) {
      clock.advance(45 * MINUTE);
      await expect(session.refreshIfNeeded()).resolves.toBe("refreshed");
    }
    const refreshes = backend.callsTo("/auth/refresh").length;
    // 11 h 15 min in, the last refresh was clamped to the cap. At 11 h 45 min there are
    // 15 minutes left and nothing a refresh could add.
    clock.advance(30 * MINUTE);
    await expect(session.refreshIfNeeded()).resolves.toBe("capped");
    expect(backend.callsTo("/auth/refresh")).toHaveLength(refreshes);
    expect(session.getState().status).toBe("active");
    clock.advance(15 * MINUTE);
    await expect(session.refreshIfNeeded()).resolves.toBe("expired");
    expect(session.getState()).toMatchObject({ status: "lapsed", lapseReason: "expired", driverId: user.id });
    expect(backend.callsTo("/auth/refresh")).toHaveLength(refreshes);
  });

  it("notices the cap on the next start, without a request", async () => {
    const { backend, clock, session, create } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    clock.advance(12 * 60 * MINUTE + 1);
    const next = create();
    await next.restore();
    expect(next.getState()).toMatchObject({ status: "lapsed", lapseReason: "expired" });
    expect(backend.calls).toHaveLength(1);
  });

  it("drops a refresh reply that arrives after the driver signed out", async () => {
    const { backend, clock, secrets, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    clock.advance(45 * MINUTE);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const realFetch = backend.fetch;
    backend.fetch = async (input, init) => {
      const response = await realFetch(input, init);
      if (String((input as Request).url).endsWith("/auth/refresh")) await gate;
      return response;
    };
    const slow = new SessionManager({ baseUrl: BASE_URL, secrets, hooks: { hasTripData: async () => false, removeDriverData: async () => undefined, guardSignOut: (attempt) => attempt(null) }, fetch: backend.fetch, now: clock.now });
    await slow.restore();
    const refreshing = slow.refreshIfNeeded();
    await settle();
    await expect(slow.logout()).resolves.toEqual({ status: "signed_out", everywhere: true });
    release();
    await expect(refreshing).resolves.toBe("superseded");
    expect(savedToken(secrets)).toBeUndefined();
    expect(slow.getState().status).toBe("signed_out");
  });
});

describe("a dead session, seen on any call", () => {
  it("lapses on a 401 for the current token, but ignores one for a token already replaced", async () => {
    const { backend, clock, secrets } = setup();
    const user = backend.addUser();
    // A background upload is on its way with the old token while the password changes.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (request.url.endsWith("/driver/trips/current")) await gate;
      return backend.fetch(request);
    };
    const session = new SessionManager({
      baseUrl: BASE_URL,
      secrets,
      hooks: { hasTripData: async () => false, removeDriverData: async () => undefined, guardSignOut: (attempt) => attempt(null) },
      fetch,
      now: clock.now,
    });
    await session.login(user.email, user.password);
    const old = savedToken(secrets)!;
    const inFlight = session.api.GET("/api/v1/driver/trips/current").catch((error: { status?: number }) => error.status);
    await settle();
    await session.changePassword({ currentPassword: user.password, newPassword: "a brand new password", confirmPassword: "a brand new password" });
    const current = savedToken(secrets)!;
    expect(current).not.toBe(old);
    release();
    // The old token is refused, but that says nothing about the new session.
    await expect(inFlight).resolves.toBe(401);
    expect(backend.callsTo("/driver/trips/current")[0]!.token).toBe(old);
    await settle();
    expect(savedToken(secrets)).toBe(current);
    expect(session.getState().status).toBe("active");

    // A 401 for the token in use does end the session.
    user.sessionVersion += 1;
    release();
    await session.api.GET("/api/v1/driver/trips/current").catch(() => undefined);
    await settle();
    expect(session.getState()).toMatchObject({ status: "lapsed", lapseReason: "revoked" });
  });

  it("routes PASSWORD_CHANGE_REQUIRED from any call to Change password", async () => {
    const { backend, session, create } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    user.mustChangePassword = true; // set by staff while the driver is signed in
    await session.api.GET("/api/v1/driver/trips/current").catch(() => undefined);
    await settle();
    expect(session.getState().status).toBe("must_change_password");
    expect(session.canUpload()).toBe(false);
    // Also after a cold start.
    const next = create();
    await next.restore();
    expect(next.getState().status).toBe("must_change_password");
    await expect(
      next.changePassword({ currentPassword: user.password, newPassword: "a brand new password", confirmPassword: "a brand new password" }),
    ).resolves.toEqual({ status: "changed" });
    expect(next.getState().status).toBe("active");
    expect(next.canUpload()).toBe(true);
  });

  it("does not lock the new session on a late PASSWORD_CHANGE_REQUIRED for the old token", async () => {
    const { backend, clock, secrets } = setup();
    const user = backend.addUser({ mustChangePassword: true });
    // The server answers the old token's call before the change; the reply arrives after.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const response = await backend.fetch(request);
      if (request.url.endsWith("/driver/trips/current")) await gate;
      return response;
    };
    const session = new SessionManager({
      baseUrl: BASE_URL,
      secrets,
      hooks: { hasTripData: async () => false, removeDriverData: async () => undefined, guardSignOut: (attempt) => attempt(null) },
      fetch,
      now: clock.now,
    });
    await session.login(user.email, user.password);
    const late = session.api.GET("/api/v1/driver/trips/current").catch((error: { code?: string }) => error.code);
    await settle();
    await session.changePassword({ currentPassword: user.password, newPassword: "a brand new password", confirmPassword: "a brand new password" });
    expect(session.getState().status).toBe("active");
    release();
    await expect(late).resolves.toBe("PASSWORD_CHANGE_REQUIRED");
    await settle();
    expect(session.getState().status).toBe("active");
    expect(JSON.parse(secrets.values.get("cardvert.session")!).mustChangePassword).toBe(false);
  });

  it("treats a suspended account and the cap as the end of the session", async () => {
    const { backend, clock, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    user.status = "suspended";
    await expect(session.check()).resolves.toBe("revoked");
    expect(session.getState().status).toBe("lapsed");

    const second = setup();
    const other = second.backend.addUser();
    await second.session.login(other.email, other.password);
    second.backend.failNext("/me", { status: 401, code: "SESSION_EXPIRED" });
    await expect(second.session.check()).resolves.toBe("revoked");
    expect(second.session.getState().lapseReason).toBe("expired");
    void clock;
  });

  it("checks the session with the server: valid, unavailable, missing, and a changed role", async () => {
    const { backend, clock, session } = setup();
    await expect(session.check()).resolves.toBe("missing");
    const user = backend.addUser();
    await session.login(user.email, user.password);
    await expect(session.check()).resolves.toBe("valid");
    backend.failNext("/me", "network");
    await expect(session.check()).resolves.toBe("unavailable");
    backend.failNext("/me", { status: 500, code: "X" });
    await expect(session.check()).resolves.toBe("unavailable");
    backend.failNext("/me", { body: null });
    await expect(session.check()).resolves.toBe("unavailable");
    expect(session.getState().status).toBe("active");
    // The check also refreshes a token that is due.
    clock.advance(45 * MINUTE);
    await expect(session.check()).resolves.toBe("valid");
    expect(backend.callsTo("/auth/refresh")).toHaveLength(1);
    user.mustChangePassword = true;
    await session.check();
    expect(session.getState().status).toBe("must_change_password");
    backend.failNext("/me", { body: { user: { id: user.id, role: "admin", must_change_password: false } } });
    await expect(session.check()).resolves.toBe("wrong-role");
    expect(session.getState()).toMatchObject({ status: "lapsed", lapseReason: "not_driver" });
  });

  it("handles DRIVER_APP_ONLY on any signed-in call as a non-driver refusal", async () => {
    // On a background call: the token is dropped and the screen can say why.
    const first = setup();
    const user = first.backend.addUser();
    await first.session.login(user.email, user.password);
    user.role = "advertiser";
    await first.session.api.GET("/api/v1/driver/trips/current").catch(() => undefined);
    await settle();
    expect(first.session.getState()).toMatchObject({ status: "lapsed", lapseReason: "not_driver" });
    expect(first.secrets.values.has("cardvert.session")).toBe(false);
    expect(SESSION_COPY.driversOnly).toBe("This app is for Cardvert drivers.");

    // On the session check and on refresh.
    const second = setup();
    const other = second.backend.addUser();
    await second.session.login(other.email, other.password);
    other.role = "admin";
    await expect(second.session.check()).resolves.toBe("wrong-role");
    expect(second.session.getState().lapseReason).toBe("not_driver");

    const third = setup();
    const another = third.backend.addUser();
    await third.session.login(another.email, another.password);
    another.role = "admin";
    third.clock.advance(45 * MINUTE);
    await expect(third.session.refreshIfNeeded()).resolves.toBe("revoked");
    expect(third.session.getState().lapseReason).toBe("not_driver");

    const fourth = setup();
    const last = fourth.backend.addUser();
    await fourth.session.login(last.email, last.password);
    fourth.clock.advance(45 * MINUTE);
    fourth.backend.failNext("/auth/refresh", {
      body: { access_token: "x.y.z", expires_in: 60, user: { id: last.id, role: "admin", must_change_password: false } },
    });
    await expect(fourth.session.refreshIfNeeded()).resolves.toBe("revoked");
    expect(fourth.session.getState().lapseReason).toBe("not_driver");
  });
});

describe("sign-out", () => {
  it("signs out everywhere on a confirmed reply and deletes the token", async () => {
    const { backend, secrets, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    const second = backend.issueToken(user).token; // the same driver on the website
    await expect(session.logout()).resolves.toEqual({ status: "signed_out", everywhere: true });
    expect(savedToken(secrets)).toBeUndefined();
    expect(session.getState()).toMatchObject({ status: "signed_out", driverId: user.id });
    // The confirmed sign-out revoked the other bearer too.
    const reply = await backend.fetch(new Request(`${BASE_URL}/api/v1/me`, { headers: { Authorization: `Bearer ${second}` } }));
    expect(reply.status).toBe(401);
    await expect(session.logout()).resolves.toEqual({ status: "signed_out", everywhere: false });
  });

  it.each([["network" as const], [{ status: 500, code: "X" }]])(
    "says so and keeps the session when sign-out can't be confirmed (%p)",
    async (fault) => {
      const { backend, secrets, session } = setup();
      const user = backend.addUser();
      await session.login(user.email, user.password);
      const token = savedToken(secrets);
      backend.failNext("/auth/logout", fault);
      await expect(session.logout()).resolves.toEqual({ status: "failed", error: SESSION_COPY.signOutUnconfirmed });
      expect(savedToken(secrets)).toBe(token);
      expect(session.getState().status).toBe("active");
    },
  );

  it("drops a token the server already considers dead, without claiming more", async () => {
    const { backend, secrets, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    user.sessionVersion += 1;
    await expect(session.logout()).resolves.toEqual({ status: "signed_out", everywhere: false });
    expect(savedToken(secrets)).toBeUndefined();
  });

  it.each([
    ["trip" as const, SESSION_COPY.signOutDuringTrip],
    ["starting" as const, SESSION_COPY.signOutWhileStarting],
    ["unsent" as const, SESSION_COPY.signOutWithUnsent],
  ])("is blocked during a %s", async (reason, error) => {
    const { backend, session } = setup({ guardSignOut: (attempt) => attempt(reason) });
    const user = backend.addUser();
    await session.login(user.email, user.password);
    await expect(session.logout()).resolves.toEqual({ status: "blocked", reason, error });
    expect(backend.callsTo("/auth/logout")).toHaveLength(0);
    expect(session.getState().status).toBe("active");
  });
});

describe("change password", () => {
  const next = { newPassword: "a brand new password", confirmPassword: "a brand new password" };

  it("validates as the website does", async () => {
    const { backend, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    await expect(session.changePassword({ currentPassword: "", newPassword: "short", confirmPassword: "" })).resolves.toEqual({
      status: "invalid",
      fieldErrors: {
        currentPassword: SESSION_COPY.currentPasswordMissing,
        newPassword: SESSION_COPY.newPasswordShort,
        confirmPassword: SESSION_COPY.confirmPasswordMissing,
      },
    });
    await expect(session.changePassword({ currentPassword: "x", newPassword: next.newPassword, confirmPassword: "different entry" })).resolves.toMatchObject({
      status: "invalid",
      fieldErrors: { confirmPassword: SESSION_COPY.passwordsDiffer },
    });
    expect(backend.callsTo("/change-password")).toHaveLength(0);
  });

  it("replaces the session with the new one the server issues", async () => {
    const { backend, secrets, session } = setup();
    const user = backend.addUser({ mustChangePassword: true });
    await session.login(user.email, user.password);
    const before = savedToken(secrets);
    await expect(session.changePassword({ currentPassword: user.password, ...next })).resolves.toEqual({ status: "changed" });
    expect(savedToken(secrets)).not.toBe(before);
    expect(session.getState().status).toBe("active");
    await expect(session.check()).resolves.toBe("valid");
    expect([...secrets.values.values()].join("")).not.toContain(next.newPassword);
  });

  it.each([
    [{ status: 400, code: "CURRENT_PASSWORD_INCORRECT" }, { status: "invalid", fieldErrors: { currentPassword: SESSION_COPY.currentPasswordWrong } }],
    [{ status: 429, code: "RATE_LIMITED" }, { status: "failed", error: SESSION_COPY.changeTooManyAttempts }],
    [{ status: 400, code: "PASSWORD_REUSE" }, { status: "failed", error: "That didn't work. Try again." }],
    ["network" as const, { status: "failed", error: SESSION_COPY.changeUnconfirmed }],
    [{ body: null }, { status: "failed", error: SESSION_COPY.changeUnconfirmed }],
  ])("maps a refusal %p to the website's wording and keeps the session", async (fault, expected) => {
    const { backend, secrets, session } = setup();
    const user = backend.addUser();
    await session.login(user.email, user.password);
    const token = savedToken(secrets);
    backend.failNext("/change-password", fault);
    await expect(session.changePassword({ currentPassword: user.password, ...next })).resolves.toEqual(expected);
    expect(savedToken(secrets)).toBe(token);
  });

  it("is refused when signed out, and lapses when the session died meanwhile", async () => {
    const { backend, session } = setup();
    await expect(session.changePassword({ currentPassword: "x", ...next })).resolves.toEqual({ status: "failed", error: SESSION_COPY.signedOut });
    const user = backend.addUser();
    await session.login(user.email, user.password);
    user.sessionVersion += 1;
    await expect(session.changePassword({ currentPassword: user.password, ...next })).resolves.toMatchObject({ status: "failed" });
    await settle();
    expect(session.getState().status).toBe("lapsed");
  });
});

describe("another account on the same phone", () => {
  it("switches silently when the previous driver left nothing behind", async () => {
    const { backend, removed, session } = setup();
    const first = backend.addUser();
    const second = backend.addUser();
    await session.login(first.email, first.password);
    await session.logout();
    await expect(session.login(second.email, second.password)).resolves.toEqual({ status: "signed_in" });
    expect(removed).toEqual([first.id]);
    expect(session.getState().driverId).toBe(second.id);
  });

  it("needs an explicit yes before removing the other driver's unsent trip", async () => {
    const { backend, secrets, removed, session } = setup({ hasTripData: async () => true });
    const first = backend.addUser();
    const second = backend.addUser();
    await session.login(first.email, first.password);
    first.sessionVersion += 1;
    await session.check(); // lapsed mid-trip
    await expect(session.login(second.email, second.password)).resolves.toEqual({ status: "confirm_removal" });
    // Nothing is stored and nothing is removed until the driver confirms.
    expect(session.getState()).toMatchObject({ status: "lapsed", driverId: first.id, accountSwitchPending: true });
    expect(savedToken(secrets)).toBeUndefined();
    expect(removed).toEqual([]);

    await session.cancelAccountSwitch();
    expect(session.getState()).toMatchObject({ status: "lapsed", driverId: first.id, accountSwitchPending: false });
    await expect(session.confirmAccountSwitch()).resolves.toMatchObject({ status: "failed" });

    await session.login(second.email, second.password);
    await expect(session.confirmAccountSwitch()).resolves.toEqual({ status: "signed_in" });
    expect(removed).toEqual([first.id]);
    expect(session.getState()).toMatchObject({ status: "active", driverId: second.id, accountSwitchPending: false });
  });

  it("lets the same driver back in after a lapse without any prompt", async () => {
    const { backend, removed, session } = setup({ hasTripData: async () => true });
    const user = backend.addUser();
    await session.login(user.email, user.password);
    user.sessionVersion += 1;
    await session.check();
    await expect(session.login(user.email, user.password)).resolves.toEqual({ status: "signed_in" });
    expect(removed).toEqual([]);
    expect(session.getState()).toMatchObject({ status: "active", lapseReason: null });
  });
});

it("ignores damaged stored values instead of crashing", async () => {
  const { secrets, create } = setup();
  secrets.values.set("cardvert.session", "{not json");
  secrets.values.set("cardvert.device-owner", JSON.stringify({ driverId: "d", lapsed: null }));
  const session = create();
  await session.restore();
  expect(session.getState()).toMatchObject({ status: "signed_out", driverId: "d" });
  secrets.values.set("cardvert.session", JSON.stringify({ token: 5 }));
  const again = create();
  await again.restore();
  expect(again.getState().status).toBe("signed_out");
  const seen: string[] = [];
  const stop = again.subscribe((state) => seen.push(state.status));
  stop();
});
