import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import AgreementPage from "./page";

it("renders the current agreement and its trip-only GPS terms", async () => {
  render(await AgreementPage({ params: Promise.resolve({ version: "2" }) }));
  expect(screen.getByRole("heading", { name: "Driver agreement" })).toBeInTheDocument();
  expect(screen.getByText("Terrax Media · Version 2")).toBeInTheDocument();
  expect(screen.getByText(/GPS is tracked only while you are on a trip/)).toBeInTheDocument();
  // The owner's extension rule, word for word (REQ-397).
  expect(
    screen.getByText(
      /If the campaign is extended, your job continues to the new end date at the same weekly pay\. We'll tell you the new date\. You can stop on your earlier date instead: tell us in the app by that date, or within 48 hours of our message if that is later\./,
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/draft|placeholder/i)).toBeNull();
});

it.each(["1", "3", "constructor", "__proto__"])(
  "returns not found for unsupported version %s",
  async (version) => {
    await expect(AgreementPage({ params: Promise.resolve({ version }) })).rejects.toThrow(
      "NOT_FOUND",
    );
  },
);
