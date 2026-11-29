import { nodeFetch } from "./node-fetch";
import { simulateTrip } from "./simulate-trip";

/**
 * Runner for `npm run simulate`. Jest is used only because it already knows how to
 * load the app's TypeScript and the shared web modules; nothing here is mocked.
 */
it("runs a whole trip against the configured API", async () => {
  const { SIM_API_BASE_URL, SIM_EMAIL, SIM_PASSWORD, SIM_NATIVE_HEADER } = process.env;
  if (!SIM_API_BASE_URL || !SIM_EMAIL || !SIM_PASSWORD)
    throw new Error("Set SIM_API_BASE_URL, SIM_EMAIL and SIM_PASSWORD (see README, Trip simulation)");
  const lines: string[] = [];
  let result;
  try {
    result = await simulateTrip({
      apiBaseUrl: SIM_API_BASE_URL,
      email: SIM_EMAIL,
      password: SIM_PASSWORD,
      nativeHeader: SIM_NATIVE_HEADER !== "0",
      fetch: nodeFetch,
      print: (line) => lines.push(line),
    });
  } finally {
    process.stdout.write(`${lines.join("\n")}\n`);
  }
  expect(result.ok).toBe(true);
}, 180_000);
