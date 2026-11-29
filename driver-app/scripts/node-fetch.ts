import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/**
 * A plain fetch over Node's own http/https, for the simulation runner. Under the
 * app's Jest preset `globalThis.fetch` is Expo's `expo/fetch`, whose native module
 * is stubbed, so it never reaches a real server.
 */
export const nodeFetch: typeof globalThis.fetch = async (input, init) => {
  const original = new Request(input, init);
  const url = new URL(original.url);
  const body = original.method === "GET" || original.method === "HEAD" ? undefined : Buffer.from(await original.arrayBuffer());
  const headers: Record<string, string> = {};
  original.headers.forEach((value, name) => {
    headers[name] = value;
  });
  if (body) headers["content-length"] = String(body.length);
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise<Response>((resolve, reject) => {
    const outgoing = send(original.url, { method: original.method, headers }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
      incoming.on("error", reject);
      incoming.on("end", () => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(incoming.headers))
          if (value !== undefined) responseHeaders.set(name, Array.isArray(value) ? value.join(", ") : value);
        const status = incoming.statusCode ?? 500;
        const noBody = status === 204 || status === 304 || original.method === "HEAD";
        resolve(new Response(noBody ? null : Buffer.concat(chunks), { status, headers: responseHeaders }));
      });
    });
    outgoing.on("error", (error) => reject(new TypeError(`fetch failed: ${error.message}`)));
    const abort = () => {
      outgoing.destroy();
      reject(original.signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    if (original.signal.aborted) abort();
    else original.signal.addEventListener("abort", abort, { once: true });
    outgoing.end(body);
  });
};
