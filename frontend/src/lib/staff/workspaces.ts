/**
 * The one staff workspace definition: menus, homes and work lists per department.
 * Plain data, safe for server and client. The API stays the access gate; this only
 * decides what the signed-in person is shown.
 */

export const DEPARTMENTS = [
  "super_admin",
  "operations",
  "compliance",
  "finance",
  "customer_service",
] as const;
export type Department = (typeof DEPARTMENTS)[number];

export const DEPARTMENT_LABELS: Record<Department, string> = {
  super_admin: "Super Admin",
  operations: "Operations",
  compliance: "Compliance",
  finance: "Finance",
  customer_service: "Customer Service",
};

export type StaffIconName =
  | "overview"
  | "operations"
  | "compliance"
  | "finance"
  | "customer_service"
  | "administration"
  | "inbox"
  | "drivers"
  | "campaigns"
  | "trips"
  | "money"
  | "support"
  | "enquiries"
  | "companies"
  | "today"
  | "cars"
  | "reviews";

export type WorkspaceId =
  "overview" | "operations" | "compliance" | "finance" | "customer_service" | "administration";

export interface WorkspaceItem {
  label: string;
  href: string;
  icon: StaffIconName;
  /** Work-source ids whose waiting counts add up on this item. */
  sources?: readonly string[];
  /** Only this exact path marks the item current. */
  exact?: boolean;
}

export interface Workspace {
  id: WorkspaceId;
  label: string;
  home: string;
  icon: StaffIconName;
  /** Departments that may open the workspace (Super Admin opens every one). */
  departments: readonly Department[];
  /** The department a refusal names ("This belongs to …"). */
  owner: Department;
  /** Work sources owned by this workspace, in the order its home lists them. */
  sources: readonly string[];
  items: readonly WorkspaceItem[];
  /** Shared record pages this workspace opens from its own work without a menu item. */
  records?: readonly string[];
}

export interface WorkSource {
  id: string;
  label: string;
  /** Where its list opens. */
  href: string;
  /** True when the workspace home lists it; otherwise href is the existing page. */
  listed: boolean;
}

/** Every work source the server counts, with the name staff see. */
const listed = (
  id: string,
  label: string,
  home: string,
  href = `${home}?source=${id}`,
): WorkSource => ({
  id,
  label,
  href,
  listed: true,
});
const elsewhere = (id: string, label: string, href: string): WorkSource => ({
  id,
  label,
  href,
  listed: false,
});

/**
 * Every work source the server counts, with the name staff see and where its list is:
 * on the owning workspace's home, or (no list read yet) the existing page that holds it.
 */
export const WORK_SOURCES: Record<string, WorkSource> = Object.fromEntries(
  [
    listed("campaigns", "Campaigns to decide", "/admin/operations"),
    listed("changes", "Change requests", "/admin/operations"),
    // Its exact list is the Cars tab; Today's rows still merge it with the others.
    listed("jobs_to_start", "Jobs to start", "/admin/operations", "/admin/cars?tab=start"),
    listed("tracking_alerts", "Tracking alerts", "/admin/operations"),
    elsewhere("people", "Drivers to review", "/admin/compliance?kind=drivers"),
    elsewhere("cars", "Cars to review", "/admin/compliance?kind=cars"),
    elsewhere("artwork", "Artwork to review", "/admin/compliance?kind=artwork"),
    elsewhere("photos", "Installations to review", "/admin/compliance?kind=installations"),
    elsewhere("trips", "Suspicious trips", "/admin/compliance?kind=trips"),
    listed("payment_alerts", "Payment problems", "/admin/finance"),
    listed("batches", "Payment runs", "/admin/finance"),
    listed("bank_checks", "Bank checks", "/admin/finance"),
    listed("quotes", "Quotes to send", "/admin/finance"),
    listed("corrections", "Pay corrections", "/admin/finance"),
    listed("budget_paused", "Budget pauses", "/admin/finance"),
    listed("changes_funding", "Changes waiting for funding", "/admin/finance"),
    listed("complaints", "Complaints", "/admin/customer-service"),
    listed("disputes", "Trip disputes", "/admin/customer-service"),
    listed("contacts", "Driver contact", "/admin/customer-service"),
    listed("enquiries", "New enquiries", "/admin/customer-service"),
    elsewhere("system_alerts", "System health alerts", "/admin/administration/system"),
  ].map((source) => [source.id, source]),
);

const STAFF: readonly Department[] = ["operations", "compliance", "finance", "customer_service"];

export const WORKSPACES: readonly Workspace[] = [
  {
    id: "overview",
    label: "Overview",
    home: "/admin",
    icon: "overview",
    departments: [],
    owner: "super_admin",
    sources: [],
    items: [{ label: "Overview", href: "/admin", icon: "overview", exact: true }],
  },
  {
    id: "operations",
    label: "Operations",
    home: "/admin/operations",
    icon: "operations",
    departments: ["operations"],
    owner: "operations",
    sources: ["campaigns", "changes", "jobs_to_start", "tracking_alerts"],
    items: [
      {
        label: "Today",
        href: "/admin/operations",
        icon: "today",
        sources: ["campaigns", "changes", "jobs_to_start", "tracking_alerts"],
      },
      { label: "Campaigns", href: "/admin/campaigns", icon: "campaigns" },
      { label: "Drivers", href: "/admin/drivers", icon: "drivers" },
      { label: "Cars", href: "/admin/cars", icon: "cars" },
    ],
  },
  {
    id: "compliance",
    label: "Compliance",
    home: "/admin/compliance",
    icon: "compliance",
    departments: ["compliance"],
    owner: "compliance",
    sources: ["people", "cars", "artwork", "photos", "trips"],
    items: [
      {
        label: "Reviews",
        href: "/admin/compliance",
        icon: "reviews",
        sources: ["people", "cars", "artwork", "photos", "trips"],
      },
    ],
    records: ["/admin/drivers", "/admin/campaigns", "/admin/cars"],
  },
  {
    id: "finance",
    label: "Finance",
    home: "/admin/finance",
    icon: "finance",
    departments: ["finance"],
    owner: "finance",
    sources: [
      "payment_alerts",
      "batches",
      "bank_checks",
      "quotes",
      "corrections",
      "budget_paused",
      "changes_funding",
    ],
    items: [
      {
        label: "Waiting",
        href: "/admin/finance",
        icon: "inbox",
        sources: [
          "payment_alerts",
          "batches",
          "bank_checks",
          "quotes",
          "corrections",
          "budget_paused",
          "changes_funding",
        ],
      },
      { label: "Money", href: "/admin/money", icon: "money" },
      { label: "Campaigns", href: "/admin/campaigns", icon: "campaigns" },
    ],
    records: ["/admin/drivers", "/admin/cars"],
  },
  {
    id: "customer_service",
    label: "Customer Service",
    home: "/admin/customer-service",
    icon: "customer_service",
    departments: ["customer_service"],
    owner: "customer_service",
    sources: ["complaints", "disputes", "contacts", "enquiries"],
    items: [
      {
        label: "Waiting",
        href: "/admin/customer-service",
        icon: "inbox",
        sources: ["complaints", "disputes", "contacts", "enquiries"],
      },
      { label: "Support", href: "/admin/support", icon: "support" },
      { label: "Enquiries", href: "/admin/enquiries", icon: "enquiries" },
      { label: "Advertisers", href: "/admin/advertisers", icon: "companies" },
    ],
    records: ["/admin/drivers", "/admin/campaigns", "/admin/cars", "/admin/compliance/trips"],
  },
  {
    id: "administration",
    label: "Administration",
    home: "/admin/administration",
    icon: "administration",
    departments: [],
    owner: "super_admin",
    sources: ["system_alerts"],
    items: [
      {
        label: "Administration",
        href: "/admin/administration",
        icon: "administration",
        sources: ["system_alerts"],
      },
    ],
  },
];

export const STAFF_DEPARTMENTS = STAFF;

export function isDepartment(value: unknown): value is Department {
  return typeof value === "string" && (DEPARTMENTS as readonly string[]).includes(value);
}

export function workspaceById(id: WorkspaceId): Workspace {
  return WORKSPACES.find((workspace) => workspace.id === id)!;
}

/** The workspaces a person may open, in menu order. */
export function workspacesFor(departments: readonly Department[]): Workspace[] {
  if (departments.includes("super_admin")) return [...WORKSPACES];
  return WORKSPACES.filter((workspace) =>
    workspace.departments.some((department) => departments.includes(department)),
  );
}

export function canOpen(workspace: Workspace, departments: readonly Department[]): boolean {
  return workspacesFor(departments).some((allowed) => allowed.id === workspace.id);
}

function matches(href: string, pathname: string, exact = false): boolean {
  const path = href.split(/[?#]/)[0]!;
  return exact ? pathname === path : pathname === path || pathname.startsWith(`${path}/`);
}

export function itemIsCurrent(item: WorkspaceItem, pathname: string): boolean {
  return matches(item.href, pathname, item.exact);
}

/**
 * The workspace a path belongs to among those offered. A page shared by two
 * workspaces (Drivers, Campaigns) stays in `preferred` when that one lists it.
 */
export function workspaceForPath(
  pathname: string,
  offered: readonly Workspace[] = WORKSPACES,
  preferred?: WorkspaceId,
): Workspace | undefined {
  const owns = (workspace: Workspace) =>
    matches(workspace.home, pathname, workspace.id === "overview") ||
    workspace.items.some((item) => itemIsCurrent(item, pathname));
  const kept = offered.find((workspace) => workspace.id === preferred);
  // A record page opened from this workspace's own work keeps its menu.
  if (kept && (owns(kept) || kept.records?.some((path) => matches(path, pathname)))) return kept;
  return offered.find(owns);
}

/** Sum the counted sources (uncounted ones are skipped); undefined for any invalid count, never a false zero. */
export function sumSources(
  counts: Readonly<Record<string, number>> | undefined,
  sources: readonly string[],
): number | undefined {
  if (!counts) return undefined;
  let total = 0;
  for (const source of sources) {
    const value = counts[source];
    if (value === undefined) continue;
    if (!Number.isSafeInteger(value) || value < 0) return undefined;
    total += value;
  }
  return total;
}

/** Departments named in a refusal, as one phrase: "Finance" or "Finance or Compliance". */
export function departmentPhrase(departments: readonly Department[]): string {
  const named = departments.filter((department) => department !== "super_admin");
  const labels = (named.length ? named : departments).map((d) => DEPARTMENT_LABELS[d]);
  if (labels.length <= 1) return labels[0] ?? DEPARTMENT_LABELS.super_admin;
  return `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
}
