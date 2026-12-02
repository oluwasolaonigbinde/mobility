import { beforeEach, expect, it, vi } from "vitest";
const guard = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/current-user", () => ({ requireRole: guard }));
import type { MeResponse } from "@/lib/auth/current-user";
import { accessFor, requireStaff, staffContext } from "./access";

const me = (staff: unknown) =>
  ({ user: { id: "u1", role: "admin" }, staff }) as unknown as MeResponse;
beforeEach(() => guard.mockReset());

it("reads departments and capabilities and drops anything unknown", () => {
  expect(
    staffContext(me({ departments: ["finance", "boss", 4], capabilities: ["staff.manage", 1] })),
  ).toEqual({ departments: ["finance"], capabilities: ["staff.manage"] });
  expect(staffContext(me(null))).toEqual({ departments: [], capabilities: [] });
  expect(staffContext(me({ departments: "finance" }))).toEqual({
    departments: [],
    capabilities: [],
  });
});

it("offers the workspaces and capabilities the server granted", () => {
  const access = accessFor(me({ departments: ["finance"], capabilities: ["audit.read_all"] }));
  expect(access.workspaces.map((w) => w.id)).toEqual(["finance"]);
  expect(access.can("audit.read_all")).toBe(true);
  expect(access.can("staff.manage")).toBe(false);
});

it("requires a staff login", async () => {
  guard.mockResolvedValue(me({ departments: ["super_admin"], capabilities: [] }));
  const access = await requireStaff();
  expect(guard).toHaveBeenCalledWith("admin");
  expect(access.workspaces).toHaveLength(6);
});
