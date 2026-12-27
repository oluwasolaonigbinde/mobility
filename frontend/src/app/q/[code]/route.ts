import { COMPANY } from "@/lib/marketing/site";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
const headers = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

/** A page a phone camera can open: one sentence and the way to the website, with no script or style. */
function message(method: "GET" | "HEAD", status: number, retryAfter?: string | null) {
  const text =
    status === 404
      ? "This advert link doesn't work."
      : "This advert link isn't working right now. Try again later.";
  const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${COMPANY}</title>
</head>
<body>
<p>${text}</p>
<p><a href="/">${COMPANY}</a></p>
</body>
</html>`;
  return new Response(method === "HEAD" ? null : page, {
    status,
    headers: {
      ...headers,
      "content-type": "text/html; charset=utf-8",
      ...(retryAfter ? { "retry-after": retryAfter } : {}),
    },
  });
}

async function scan(method: "GET" | "HEAD", code: string) {
  if (!/^[a-f0-9]{32}$/.test(code)) return message(method, 404);
  try {
    // No cookies, IP, user agent, query or referrer are relayed to the scan counter.
    const response = await fetch(`${env().API_BASE_URL}/api/v1/qr/${code}`, {
      method,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    const location = response.headers.get("location");
    if (response.status === 302 && location && new URL(location).protocol === "https:")
      return new Response(null, { status: 302, headers: { ...headers, location } });
    return message(
      method,
      [404, 429].includes(response.status) ? response.status : 503,
      response.headers.get("retry-after"),
    );
  } catch {
    return message(method, 503);
  }
}
export async function GET(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  return scan("GET", (await params).code);
}
export async function HEAD(_request: Request, { params }: { params: Promise<{ code: string }> }) {
  return scan("HEAD", (await params).code);
}
