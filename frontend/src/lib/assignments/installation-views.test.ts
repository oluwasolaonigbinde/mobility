import { describe, expect, it } from "vitest";
import { installationViewLabel } from "./installation-views";

describe("installationViewLabel", () => {
  it("names the client's five views and falls back to words for other codes", () => {
    expect(["front", "back", "left", "right", "close_up"].map(installationViewLabel)).toEqual([
      "Front",
      "Back",
      "Left side",
      "Right side",
      "Close-up of the branding",
    ]);
    expect(installationViewLabel("rear_window")).toBe("Rear window");
  });
});
