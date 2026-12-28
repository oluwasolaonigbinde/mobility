import type { Metadata } from "next";
import Link from "next/link";
import { Chip } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { ListFoot } from "@/components/staff/list-foot";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { formatDate } from "@/lib/format";
import { getSessionToken } from "@/lib/auth/session";
import { requireStaff } from "@/lib/staff/access";
import { carLook, carWords } from "@/lib/staff/car-states";
import { shortDay } from "@/lib/staff/format";
import { NamedActions } from "@/lib/staff/named-actions";
import { NONE } from "@/lib/staff/none";
import { noMatch } from "@/lib/staff/query";
import { carStatusAction } from "../fleet-actions";

export const metadata: Metadata = { title: "Cars" };

type Car = components["schemas"]["AdminVehicleListResponse"]["items"][number];

const PAGE = 25;
/** The Status choices, in menu order: car statuses and two approval windows. */
const CHOICES: { value: string; label: string; empty: string }[] = [
  { value: "", label: "All", empty: "No cars yet." },
  { value: "active", label: "Active", empty: "No cars with this status." },
  { value: "pending", label: "In review", empty: "No cars with this status." },
  {
    value: "expiring",
    label: "Approval ends in 14 days",
    empty: "No approvals end in the next 14 days.",
  },
  { value: "expired", label: "Approval expired", empty: "No car's approval has expired." },
  { value: "suspended", label: "Suspended", empty: "No cars with this status." },
  { value: "inactive", label: "Retired", empty: "No cars with this status." },
];

function listQuery(status: string | undefined) {
  if (status === "expiring") return { approval_ends_within_days: 14 };
  if (status === "expired") return { approval_expired: true };
  return { status: status as components["schemas"]["VehicleStatus"] | undefined };
}

export default async function CarsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; offset?: string }>;
}) {
  const access = await requireStaff();
  const canManage = access.can("drivers.manage");
  const params = await searchParams;
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const q = params.q?.trim().slice(0, 120) || undefined;
  const chosen = CHOICES.find((choice) => choice.value && choice.value === params.status);
  const status = chosen?.value;
  const api = createApiClient(await getSessionToken());
  const page = await api
    .GET("/api/v1/admin/vehicles", {
      params: { query: { q, ...listQuery(status), limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  // The In review filter (and Reviews > Cars) lists only pending cars ready for review: the
  // latest submission awaits review and the driver is not refused. The row does not carry that,
  // so a page showing pending cars outside that filter reads the ready list once to match it.
  const pendingShown = status !== "pending" && page?.items.some((car) => car.status === "pending");
  const ready = pendingShown
    ? await api
        .GET("/api/v1/admin/vehicles", {
          params: { query: { q, status: "pending", limit: 100, offset: 0 } },
        })
        .then(({ data }) => data)
        .catch(adminValueFailure)
    : undefined;
  const readyIds = new Set(ready?.items.map((car) => car.id));
  /** Whether a pending car's documents are with Compliance; undefined when not known. */
  const inReview = (car: Car) =>
    status === "pending" || readyIds.has(car.id)
      ? true
      : ready && ready.total <= ready.items.length
        ? false
        : undefined;
  const query = (next: number) => {
    const search = new URLSearchParams();
    if (q) search.set("q", q);
    if (status) search.set("status", status);
    if (next) search.set("offset", String(next));
    return search.size ? `/admin/cars?${search}` : "/admin/cars";
  };
  const now = new Date();

  return (
    <>
      <header className="staff-head">
        <h1>Cars</h1>
      </header>
      <TableToolbar
        label="Search cars"
        q={q ?? ""}
        searchLabel="Plate, make or model"
        autoApply
        filters={[
          {
            name: "status",
            label: "Status",
            value: status,
            options: CHOICES.map(({ value, label }) => ({ value, label })),
          },
        ]}
        clearHref={q || status ? "/admin/cars" : undefined}
      />
      <section className="staff-surface" aria-label={chosen?.label ?? "All cars"}>
        {!page ? (
          <Unavailable what="cars" retryHref={query(offset)} />
        ) : (
          <>
            <DataTable<Car>
              caption="Cars"
              rows={page.items}
              rowKey={(car) => car.id}
              stack="rows"
              empty={<Empty>{q ? noMatch(q) : (chosen?.empty ?? CHOICES[0]!.empty)}</Empty>}
              columns={[
                {
                  key: "car",
                  header: "Car",
                  cell: (car) => (
                    <>
                      <Link
                        href={`/admin/drivers/${car.driver_profile_id}?tab=cars`}
                        className="staff-row-link font-medium whitespace-nowrap"
                      >
                        {car.plate_number}
                      </Link>
                      <span className="staff-sub">{carWords(car)}</span>
                    </>
                  ),
                },
                {
                  key: "driver",
                  header: "Driver",
                  cell: (car) => car.driver_profile.full_name ?? NONE,
                },
                {
                  key: "campaign",
                  header: "Campaign",
                  cell: (car) =>
                    car.current_job ? (
                      <>
                        <Link
                          href={`/admin/campaigns/${car.current_job.campaign_id}?tab=cars`}
                          className="staff-link"
                        >
                          {car.current_job.campaign_name}
                        </Link>
                        <span className="staff-sub">
                          {car.current_job.started_at
                            ? `Since ${shortDay(car.current_job.started_at)}`
                            : "Not started"}
                        </span>
                      </>
                    ) : (
                      NONE
                    ),
                },
                {
                  key: "status",
                  header: "Status",
                  phone: "amount",
                  cell: (car) => {
                    const look = carLook(car, inReview(car), now);
                    return (
                      <span className={look.tone === "quiet" ? "max-sm:hidden" : undefined}>
                        <Chip tone={look.tone}>{look.label}</Chip>
                      </span>
                    );
                  },
                },
                {
                  key: "until",
                  header: "Approved until",
                  cell: (car) =>
                    car.approval_valid_until ? (
                      <span className="staff-num">
                        <span className="sm:hidden">Approved until </span>
                        {formatDate(car.approval_valid_until)}
                      </span>
                    ) : (
                      NONE
                    ),
                },
                ...(canManage
                  ? [
                      {
                        key: "actions",
                        header: "Action",
                        align: "end" as const,
                        // A restored car is active again or waits for documents (D219).
                        cell: (car: Car) =>
                          car.status === "suspended" || car.status === "inactive" ? (
                            <NamedActions
                              links
                              name={car.plate_number}
                              items={[
                                {
                                  kind: "dialog",
                                  label: "Restore",
                                  title: `Restore ${car.plate_number}?`,
                                  confirmLabel: "Restore",
                                  tone: "primary",
                                  action: carStatusAction,
                                  hidden: {
                                    vehicle_id: car.id,
                                    status: "active",
                                    plate: car.plate_number,
                                  },
                                },
                              ]}
                            />
                          ) : null,
                      },
                    ]
                  : []),
              ]}
            />
            <ListFoot total={page.total} limit={PAGE} offset={offset} hrefFor={query} />
          </>
        )}
      </section>
    </>
  );
}
