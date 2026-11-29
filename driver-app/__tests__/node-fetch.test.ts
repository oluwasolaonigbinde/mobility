import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { nodeFetch } from "../scripts/node-fetch";

/**
 * `npm run simulate` runs under this same Jest preset, where `globalThis.fetch` is a
 * stubbed `expo/fetch` that never reaches a server. The runner's fetch must.
 */
describe("simulation runner fetch", () => {
  let server: Server;
  let origin: string;
  const seen: { method?: string; header?: string; body?: string }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        seen.push({ method: req.method, header: req.headers["x-cardvert-native-client"] as string, body });
        if (req.url === "/empty") {
          res.writeHead(204).end();
          return;
        }
        res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ echoed: body }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("sends method, headers and body to a real server and returns its reply", async () => {
    const response = await nodeFetch(`${origin}/pings`, {
      method: "POST",
      headers: { "X-Cardvert-Native-Client": "1", "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ echoed: '{"a":1}' });
    expect(seen.at(-1)).toEqual({ method: "POST", header: "1", body: '{"a":1}' });
  });

  it("handles an empty reply and a request object", async () => {
    const response = await nodeFetch(new Request(`${origin}/empty`, { method: "DELETE" }));
    expect(response.status).toBe(204);
    expect(seen.at(-1)?.method).toBe("DELETE");
  });

  it("fails like fetch when nothing listens, and honours abort", async () => {
    await expect(nodeFetch("http://127.0.0.1:1/")).rejects.toBeInstanceOf(TypeError);
    const controller = new AbortController();
    controller.abort();
    await expect(nodeFetch(`${origin}/x`, { signal: controller.signal })).rejects.toBeDefined();
  });

  it("is not the preset's global fetch", async () => {
    // The reason the runner needs its own: this would not reach the server.
    const viaGlobal = await globalThis.fetch(`${origin}/x`).catch(() => undefined);
    expect(viaGlobal?.status).not.toBe(201);
  });
});
