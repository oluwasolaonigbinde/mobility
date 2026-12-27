import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StaffShell } from "@/components/staff/staff-shell";
import { accessFor } from "@/lib/staff/access";
import { AdvertiserShell } from "@/components/shell/advertiser-shell";
import type { MeResponse } from "@/lib/auth/current-user";
import DriverPortalLayout from "@/app/driver/(portal)/layout";

const mocks = vi.hoisted(() => ({ requireRole: vi.fn() }));

vi.mock("@/components/notifications/notification-center", () => ({
  NotificationCenter: ({
    canManageAdvertiserPreferences,
    compact,
  }: {
    canManageAdvertiserPreferences?: boolean;
    compact?: boolean;
  }) => (
    <div
      data-testid="notification-centre"
      data-compact={String(Boolean(compact))}
      data-can-manage-preferences={String(Boolean(canManageAdvertiserPreferences))}
    />
  ),
}));
vi.mock("@/lib/auth/actions", () => ({ signOutAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/lib/auth/current-user", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/app/admin/global-search", () => ({ GlobalSearch: () => <input aria-label="Search" /> }));
vi.mock("@/lib/auth/change-password-action", () => ({ changePasswordAction: vi.fn() }));
vi.mock("@/components/driver/tab-bar", () => ({ TabBar: () => <div /> }));
vi.mock("@/components/driver/sw-register", () => ({ ServiceWorkerRegister: () => null }));
vi.mock("@/components/shell/advertiser-navigation", () => ({
  AdvertiserSidebar: () => <nav />,
  AdvertiserMenu: () => <button type="button">Open menu</button>,
}));

function me(role: "admin" | "advertiser" | "driver", membershipRole?: "advertiser") {
  return {
    user: { full_name: "Avery User", role },
    advertiser_organization:
      role === "advertiser"
        ? { id: "org", name: "Acme", currency: "NGN", membership_role: membershipRole }
        : null,
  } as MeResponse;
}

describe("notification shell placement", () => {
  it("mounts the common centre in both standard role shells", () => {
    const { rerender } = render(
      <StaffShell
        access={accessFor(me("admin"))}
        counts={Promise.resolve(undefined)}
        trailKey="staff-trail:u1:abc"
      >
        <p>Admin content</p>
      </StaffShell>,
    );
    expect(screen.getByTestId("notification-centre")).toHaveAttribute(
      "data-can-manage-preferences",
      "false",
    );
    expect(screen.getByTestId("notification-centre")).toHaveAttribute("data-compact", "true");

    rerender(
      <AdvertiserShell me={me("advertiser", "advertiser")}>
        <p>Advertiser content</p>
      </AdvertiserShell>,
    );
    expect(screen.getByTestId("notification-centre")).toHaveAttribute(
      "data-can-manage-preferences",
      "true",
    );
    expect(screen.getByTestId("notification-centre")).toHaveAttribute("data-compact", "true");
  });

  it("mounts the same centre in the driver portal without advertiser preferences", async () => {
    mocks.requireRole.mockResolvedValue(me("driver"));
    render(await DriverPortalLayout({ children: <p>Driver content</p> }));
    expect(screen.getByTestId("notification-centre")).toHaveAttribute("data-compact", "true");
    expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
    expect(screen.getByTestId("notification-centre")).toHaveAttribute(
      "data-can-manage-preferences",
      "false",
    );
  });
});
