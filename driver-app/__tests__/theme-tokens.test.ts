import { readFileSync } from "node:fs";
import { join } from "node:path";
import { colors, cssVariableFor } from "../src/theme/tokens";

describe("theme tokens", () => {
  const css = readFileSync(join(__dirname, "../../frontend/src/app/globals.css"), "utf8");

  it.each(Object.keys(colors) as (keyof typeof colors)[])("%s matches the website CSS", (token) => {
    const variable = cssVariableFor[token];
    const match = new RegExp(`${variable}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
    expect(match?.[1]?.toLowerCase()).toBe(colors[token]);
  });

  it("keeps the driver portal's 1.25rem panel radius", () => {
    expect(css).toMatch(/\.driver-portal\s*\{[^}]*--radius-panel:\s*1\.25rem/);
  });
});
