import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ workspaces: [] as { home: string; label: string }[] }));
vi.mock("@/lib/staff/access", () => ({ requireStaff: async () => access }));

import StaffNotFound from "./not-found";

it("says the page isn't there and leads to the person's own first page", async () => {
  access.workspaces = [{ home: "/admin/finance", label: "Finance" }];
  render(await StaffNotFound());
  expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to Finance" })).toHaveAttribute(
    "href",
    "/admin/finance",
  );
});

it("offers no way on to staff without a department", async () => {
  access.workspaces = [];
  render(await StaffNotFound());
  expect(screen.queryByRole("link")).toBeNull();
});
