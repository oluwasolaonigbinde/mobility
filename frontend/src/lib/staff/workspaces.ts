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
  | "bill"
  | "wallet"
  | "companies"
  | "today"
  | "cars"
  | "jobs"
  | "tracking"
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
  /** Where the item opens while its count shows, when that is another page. */
  countHref?: string;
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
  /** The list that shows exactly what the count counts. */
  href: string;
}

const source = (id: string, label: string, href: string): WorkSource => ({ id, label, href });

const PAYOUTS = "/admin/finance/payouts";
const PAYMENTS = "/admin/finance/payments";
const FUNDING = `${PAYMENTS}?tab=funding`;

/** Every work source the server counts, with the name staff see and the list it opens. */
export const WORK_SOURCES: Record<string, WorkSource> = Object.fromEntries(
  [
    // Approvals only: Campaigns > To decide also holds changes and cancellations.
    source("campaigns", "Campaigns to approve", "/admin/operations?source=campaigns"),
    source("changes", "Change requests", "/admin/operations?source=changes"),
    // Their exact lists are the Jobs page's own filters; the Dashboard still merges them.
    source("jobs_to_fit", "Jobs to fit", "/admin/jobs?status=to_fit"),
    source("jobs_to_start", "Jobs ready to start", "/admin/jobs?status=to_start"),
    source("designs_to_print", "New designs to print", "/admin/campaigns?status=design_to_print"),
    // Tracking lists every open tracking alert; its menu item counts them.
    source("tracking_alerts", "Tracking alerts", "/admin/tracking"),
    source(
      "cancellation_requests",
      "Cancellation requests",
      "/admin/operations?source=cancellation_requests",
    ),
    source("people", "Drivers to review", "/admin/compliance?kind=drivers"),
    source("cars", "Cars to review", "/admin/compliance?kind=cars"),
    source("artwork", "Artwork to review", "/admin/compliance?kind=artwork"),
    source("photos", "Installations to review", "/admin/compliance?kind=installations"),
    source("trips", "Trips to review", "/admin/compliance?kind=trips"),
    source("to_pay", "Drivers to pay", `${PAYOUTS}?tab=to-pay`),
    source("failed_payments", "Failed driver payments", `${PAYOUTS}?tab=problems`),
    // Problems lists both kinds on one page, as Failed payments and Other problems.
    source("payment_alerts", "Other payout problems", `${PAYOUTS}?tab=problems#other-problems`),
    source("bank_checks", "Bank checks", `${PAYOUTS}?tab=bank-checks`),
    source("corrections", "Pay corrections", `${PAYOUTS}?tab=corrections`),
    source("quotes", "Quotations to send", `${PAYMENTS}?tab=quotations`),
    source("to_invoice", "Invoices to issue", `${PAYMENTS}?tab=invoices&show=to-issue`),
    source("to_fund", "Funding to approve", `${FUNDING}&show=to-fund`),
    source(
      "designs_not_printed",
      "Paid designs not printed",
      `${PAYMENTS}?tab=invoices&state=design_not_printed`,
    ),
    source("refunds_due", "Refunds due", `${PAYMENTS}?tab=refunds`),
    source("budget_paused", "Paused by budget", `${FUNDING}&show=budget-paused`),
    source("changes_funding", "Changes waiting for funding", `${FUNDING}&show=changes-funding`),
    // Conversations with drivers and companies: a question or request, not only a complaint.
    source("complaints", "Messages", "/admin/customer-service?type=complaints"),
    source("disputes", "Trip disputes", "/admin/customer-service?type=disputes"),
    source("contacts", "Driver contact", "/admin/customer-service?type=contact"),
    source("enquiries", "New enquiries", "/admin/customer-service?type=enquiries"),
    source("invites", "Needs an invite", "/admin/companies?login=needs_invite"),
    source("system_alerts", "System health alerts", "/admin/administration/system"),
  ].map((item) => [item.id, item]),
);

const OPERATIONS_SOURCES = [
  "campaigns",
  "changes",
  "designs_to_print",
  "jobs_to_fit",
  "jobs_to_start",
  "tracking_alerts",
  "cancellation_requests",
] as const;
const DRIVER_PAYOUT_SOURCES = [
  "to_pay",
  "failed_payments",
  "payment_alerts",
  "corrections",
  "bank_checks",
] as const;
/** Advertiser payments' Funding tab: the three kinds of funding work. */
export const FUNDING_SOURCES = ["to_fund", "budget_paused", "changes_funding"] as const;
const ADVERTISER_PAYMENT_SOURCES = [
  "quotes",
  "to_invoice",
  ...FUNDING_SOURCES,
  "designs_not_printed",
  "refunds_due",
] as const;
const INBOX_SOURCES = ["complaints", "disputes", "contacts", "enquiries"] as const;
const COMPANY_SOURCES = ["invites"] as const;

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
    sources: OPERATIONS_SOURCES,
    items: [
      {
        label: "Dashboard",
        href: "/admin/operations",
        icon: "today",
        sources: OPERATIONS_SOURCES.filter((id) => id !== "tracking_alerts"),
      },
      { label: "Campaigns", href: "/admin/campaigns", icon: "campaigns" },
      { label: "Drivers", href: "/admin/drivers", icon: "drivers" },
      { label: "Cars", href: "/admin/cars", icon: "cars" },
      { label: "Jobs", href: "/admin/jobs", icon: "jobs" },
      // Open tracking alerts count here, on the page that lists them, not on the Dashboard.
      {
        label: "Tracking",
        href: "/admin/tracking",
        icon: "tracking",
        sources: ["tracking_alerts"],
      },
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
    // Drivers (suspend and restore) and Cars (cars whose approval expired) are pages it already works in.
    items: [
      {
        label: "Reviews",
        href: "/admin/compliance",
        icon: "reviews",
        sources: ["people", "cars", "artwork", "photos", "trips"],
      },
      { label: "Drivers", href: "/admin/drivers", icon: "drivers" },
      { label: "Cars", href: "/admin/cars?status=expired", icon: "cars" },
    ],
    records: ["/admin/campaigns"],
  },
  {
    id: "finance",
    label: "Finance",
    home: "/admin/finance",
    icon: "finance",
    departments: ["finance"],
    owner: "finance",
    sources: [...DRIVER_PAYOUT_SOURCES, ...ADVERTISER_PAYMENT_SOURCES],
    items: [
      // The Dashboard repeats what the two lists count, so it shows no number of its own.
      { label: "Dashboard", href: "/admin/finance", icon: "today", exact: true },
      {
        label: "Advertiser payments",
        href: PAYMENTS,
        icon: "bill",
        sources: ADVERTISER_PAYMENT_SOURCES,
      },
      { label: "Driver payouts", href: PAYOUTS, icon: "wallet", sources: DRIVER_PAYOUT_SOURCES },
    ],
    records: ["/admin/drivers", "/admin/campaigns", "/admin/cars", "/admin/companies"],
  },
  {
    id: "customer_service",
    label: "Customer Service",
    home: "/admin/customer-service",
    icon: "customer_service",
    departments: ["customer_service"],
    owner: "customer_service",
    sources: [...INBOX_SOURCES, ...COMPANY_SOURCES],
    items: [
      { label: "Inbox", href: "/admin/customer-service", icon: "inbox", sources: INBOX_SOURCES },
      {
        label: "Companies",
        href: "/admin/companies",
        icon: "companies",
        sources: COMPANY_SOURCES,
        // While companies need an invite, the number opens exactly those companies.
        countHref: WORK_SOURCES.invites!.href,
      },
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
        // The number counts system alerts: it opens the System tab, which lists them.
        countHref: "/admin/administration/system",
      },
    ],
  },
];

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

/** Every kind counted on a workspace's menu items: its department number is their sum. */
export function departmentSources(workspace: Workspace): string[] {
  return workspace.items.flatMap((item) => item.sources ?? []);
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
