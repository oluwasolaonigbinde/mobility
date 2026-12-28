import type { Page } from "@playwright/test";

/** Presses End trip on Track and confirms the question it opens. */
export async function endTrip(page: Page) {
  await page.getByRole("button", { name: "End trip", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "End this trip?" })
    .getByRole("button", { name: "End trip", exact: true })
    .click();
}
