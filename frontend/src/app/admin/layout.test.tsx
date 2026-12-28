import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  shell: vi.fn(),
  get: vi.fn(),
}));
vi.mock("@/lib/auth/current-user", () => ({ requireRole: mocks.guard }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "compliance" }) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/components/staff/staff-shell", () => ({
  StaffShell: (props: { children: ReactNode }) => {
    mocks.shell(props);
    return <div>{props.children}</div>;
  },
}));
import AdminLayout from "./layout";

const staff = (departments: string[]) => ({
  user: { id: "u1", role: "admin", full_name: "Hauwa Sani" },
  staff: { departments, capabilities: [] },
});
const counts = () => mocks.shell.mock.calls[0]![0].counts as Promise<unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue({ data: { source_counts: { quotes: 2 } } });
});

it("renders the page inside the staff shell with this request's waiting counts", async () => {
  mocks.guard.mockResolvedValue(staff(["finance"]));
  render(await AdminLayout({ children: <p>Hub content</p> }));
  expect(screen.getByText("Hub content")).toBeVisible();
  expect(mocks.guard).toHaveBeenCalledWith("admin");
  expect(mocks.shell.mock.calls[0]![0].access.departments).toEqual(["finance"]);
  await expect(counts()).resolves.toEqual({ quotes: 2 });
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/admin/badge-summary");
});

it("shows the no-workspace state and reads nothing for staff without a department", async () => {
  mocks.guard.mockResolvedValue(staff([]));
  render(await AdminLayout({ children: <p>Hub content</p> }));
  expect(screen.queryByText("Hub content")).toBeNull();
  expect(screen.getByText("You aren't in a department yet")).toBeVisible();
  await expect(counts()).resolves.toBeUndefined();
  expect(mocks.get).not.toHaveBeenCalled();
});

it("keeps a failed count read unavailable and sends an expired session to sign in", async () => {
  mocks.guard.mockResolvedValue(staff(["operations"]));
  mocks.get.mockRejectedValueOnce(new ApiError(503, { code: "UNAVAILABLE", message: "down" }));
  render(await AdminLayout({ children: <p>Hub content</p> }));
  await expect(counts()).resolves.toBeUndefined();

  mocks.shell.mockClear();
  mocks.get.mockRejectedValueOnce(
    new ApiError(401, { code: "UNAUTHENTICATED", message: "expired" }),
  );
  render(await AdminLayout({ children: <p>Hub content</p> }));
  await expect(counts()).rejects.toThrow("redirect:/login");
});
