import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ version: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("./actions", () => ({ bankVersionAction: mocks.version }));
vi.mock("../../drivers/actions", () => ({ checkBankAction: vi.fn() }));
vi.mock("../../drivers/[driverId]/bank-check-fields", () => ({
  BankCheckFields: ({ versionId }: { versionId: string }) => <p>Details for {versionId}</p>,
}));

import { BankCheckButton } from "./bank-check-button";

beforeEach(() => mocks.version.mockReset());

describe("BankCheckButton", () => {
  it("reads the latest details, then opens the check for them", async () => {
    let answer: (value: { versionId?: string; error?: string }) => void = () => undefined;
    mocks.version.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<BankCheckButton driverId="d1" name="Emeka Nwankwo" />);
    fireEvent.click(screen.getByRole("button", { name: "Check bank details for Emeka Nwankwo" }));
    expect(await screen.findByText("Opening…")).toBeVisible();
    expect(mocks.version).toHaveBeenCalledWith("d1");
    answer({ versionId: "v7" });
    expect(
      await screen.findByRole("dialog", { name: "Check bank details for Emeka Nwankwo" }),
    ).toBeVisible();
    expect(screen.getByText("Details for v7")).toBeVisible();
    expect(screen.getByRole("button", { name: "Mark as checked" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why when the details can't be opened, and opens no dialog", async () => {
    // Already checked, or the driver changed the details since the list was read.
    mocks.version.mockResolvedValue({
      error: "This changed since you opened it. Reload the page.",
    });
    render(<BankCheckButton driverId="d1" name="Emeka Nwankwo" />);
    fireEvent.click(screen.getByRole("button", { name: "Check bank details for Emeka Nwankwo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This changed since you opened it. Reload the page.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
