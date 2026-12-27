import { expect, it } from "vitest";
import { safePagePath } from "./page-label";

it.each([
  "//evil.example",
  "/\\evil.example",
  "https://evil.example",
  "/a?b=1",
  "/a#x",
  "/a\u0000b",
  "relative",
])("refuses an off-site or unsafe page path: %s", (path) => expect(safePagePath(path)).toBeNull());

it("keeps same-site paths", () => expect(safePagePath("/driver/track")).toBe("/driver/track"));
