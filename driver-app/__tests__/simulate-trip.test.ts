import { simulateTrip } from "../scripts/simulate-trip";
import { Clock, FakeBackend } from "./helpers/fake-backend";

/**
 * The headless simulation itself, run against the fake API so that its first run
 * against a real backend is not also its first run.
 */
describe("trip simulation script", () => {
  it("drives a whole trip and reports matching hashes and a verified, sealed manifest", async () => {
    const clock = new Clock(Date.now());
    const backend = new FakeBackend(clock);
    const user = backend.addUser();
    const lines: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      clock.ms = Date.now();
      const request = new Request(input, init);
      const url = new URL(request.url);
      expect(url.origin).toBe("http://127.0.0.1:8000");
      expect(request.headers.get("x-cardvert-native-client")).toBe("1");
      if (url.pathname === "/api/v1/driver/current-job")
        return new Response(
          JSON.stringify({ assignment: { id: "3f0c2b1e-8d4a-4c1f-9b7e-5a6d7c8e9f01" }, photo_status: "ready", counts: {} }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      const response = await backend.fetch(request);
      // The real API reports the manifest root and when it was verified.
      const trip = [...backend.trips.values()][0];
      if (request.method === "GET" && trip && url.pathname === `/api/v1/driver/trips/${trip.id}`) {
        const body = (await response.json()) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            ...body,
            evidence_manifest_root_sha256: trip.manifest?.root_sha256 ?? null,
            evidence_manifest_verified_at: trip.status === "sealed" ? new Date().toISOString() : null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return response;
    };
    const result = await simulateTrip({
      apiBaseUrl: "http://127.0.0.1:8000/",
      email: user.email,
      password: user.password,
      fetch,
      print: (line) => lines.push(line),
    });
    expect(result).toMatchObject({
      ok: true,
      sealed: true,
      manifestVerified: true,
      retryWasIdentical: true,
      lostReplyWasDuplicate: true,
      secondPhoneHeldBack: true,
      secondPhoneSent: 0,
      lateBatches: 0,
    });
    expect(result.batches.length).toBeGreaterThan(4);
    expect(result.batches.every((batch) => batch.match && batch.webHash === batch.serverHash)).toBe(true);
    expect(result.batches.map((batch) => batch.sequence)).toEqual(result.batches.map((_, index) => index));
    // Every point the server holds came from the phone that started the trip, before
    // the trip ended, and it was ended there as complete.
    const trip = [...backend.trips.values()][0]!;
    expect(trip.batches.every((batch) => batch.scope === "manifest")).toBe(true);
    expect(trip.batches.reduce((sum, batch) => sum + batch.submitted, 0)).toBe(35);
    expect(trip.manifest).toMatchObject({ complete: true });
    expect(lines.join("\n")).toContain("phone B sent 0 trip requests, 0 including after a restart");
    expect(lines.at(-1)).toBe("RESULT: PASS");
    expect(lines.join("\n")).toContain("This trip is being recorded on another device");
  }, 60_000);

  it("stops with a plain reason when the driver can't sign in or has no job", async () => {
    const backend = new FakeBackend(new Clock(Date.now()));
    const user = backend.addUser();
    const quiet = () => undefined;
    await expect(
      simulateTrip({ apiBaseUrl: "http://127.0.0.1:8000", email: user.email, password: "wrong", fetch: backend.fetch, print: quiet }),
    ).rejects.toThrow(/sign-in returned "failed"/);
    const noJob: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === "/api/v1/driver/current-job")
        return new Response(JSON.stringify({ assignment: null, photo_status: "unavailable", counts: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      return backend.fetch(request);
    };
    await expect(
      simulateTrip({ apiBaseUrl: "http://127.0.0.1:8000", email: user.email, password: user.password, fetch: noJob, print: quiet, nativeHeader: false }),
    ).rejects.toThrow(/no active job/);
  });
});
