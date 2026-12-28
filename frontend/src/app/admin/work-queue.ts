import { adminValueFailure } from "@/lib/api/admin-read";
import { cache } from "react";
import { createApiClient, type ApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { STAFF_TOPIC } from "@/lib/complaints/labels";
import { fittingLines, jobBlocker } from "@/lib/assignments/start-message";
import { alertDetail, alertLabel } from "@/lib/payouts/automatic";
import {
  changeDeadline,
  driverPayTotal,
  isCovered,
  priceWait,
  raiseLimit,
} from "@/lib/staff/campaign-changes";
import { plural } from "@/lib/staff/format";
import { financeAlertWords, paidTo, payReason } from "@/lib/staff/payouts";

export type QueueWords = { name: string; lines: string[]; late?: boolean; href: string };
export type QueueTask = {
  key: string;
  at: string;
  /** What happened at `at`, shown before its day: "Requested 3 Dec", "Since 3 Dec". */
  event: string;
  /** The money the row is about, when it has one. */
  amount?: { value: string; currency: string };
  /** Its name, what else to know (a line each) and where it opens. */
  describe: () => Promise<QueueWords>;
};
type Source = {
  id: string;
  read: (
    api: ApiClient,
    limit: number,
    offset: number,
  ) => Promise<{ items: QueueTask[]; total: number } | undefined>;
};
function present(value: string | null | undefined) {
  if (!value?.trim()) throw new Error("Incomplete queue context");
  return value;
}
function task(
  key: string,
  at: string | null | undefined,
  event: string,
  name: string,
  lines: string | string[],
  href: string,
  amount?: { value: string | null | undefined; currency: string | null | undefined },
  late?: boolean,
): QueueTask {
  if (!at || !Number.isFinite(Date.parse(at))) throw new Error("Incomplete queue date");
  return {
    key,
    at,
    event,
    ...(amount?.value && amount.currency
      ? { amount: { value: amount.value, currency: amount.currency } }
      : {}),
    describe: async () => ({
      name: present(name),
      lines: [lines].flat().filter(Boolean),
      href,
      ...(late ? { late } : {}),
    }),
  };
}
/** "From company" when the name shown does not already say who asked; otherwise nothing. */
const askedBy = (name: string, party: string) =>
  name.toLowerCase().includes(party.toLowerCase()) ? "" : `From ${party}`;
/** What, then the company, leaving the company out when the campaign's own name already says it. */
const forCompany = (what: string, name: string, company: string | null | undefined) => {
  const shown = present(company);
  return name.toLowerCase().includes(shown.toLowerCase()) ? [what] : [what, shown];
};

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** List rows keyed by something other than `id` get one, so duplicates are still caught. */
function keyed<T>(
  read: Promise<{ data?: { items: T[]; total?: number | null } }>,
  id: (row: T) => string,
) {
  return read.then(({ data }) => ({
    data: data && { ...data, items: data.items.map((row) => ({ ...row, id: id(row) })) },
  }));
}
const PAYOUTS = "/admin/finance/payouts";
const INBOX = "/admin/customer-service";
function source<T extends { id: string }>(
  id: string,
  read: (
    api: ApiClient,
    limit: number,
    offset: number,
  ) => Promise<{ data?: { items: T[]; total?: number | null } }>,
  project: (row: T) => QueueTask,
): Source {
  return {
    id,
    read: async (api, limit, offset) => {
      try {
        const { data } = await read(api, limit, offset);
        if (
          !data ||
          !Number.isInteger(data.total) ||
          data.total! < 0 ||
          data.items.length > limit ||
          new Set(data.items.map((row) => row.id)).size !== data.items.length
        )
          return undefined;
        return { items: data.items.map(project), total: data.total! };
      } catch (error) {
        adminValueFailure(error);
        return undefined;
      }
    },
  };
}
/** What a tracking check found, in staff words, counting the trips concerned now. */
export function trackingAlert({
  detail,
  live_count,
}: {
  detail: Record<string, unknown>;
  live_count?: number | null;
}) {
  const found = live_count ?? detail.count;
  const count =
    typeof found === "number" && Number.isSafeInteger(found) && found >= 0 ? found : undefined;
  const many = (one: string, other: string) =>
    count === undefined
      ? other
      : `${count >= 1000 ? "1,000+" : count} ${count === 1 ? one : other}`;
  switch (detail.check) {
    case "stale_trips":
      return {
        name: `${many("trip has", "trips have")} not ended properly`,
        reason: "No location for 30 minutes, or not closed after ending",
      };
    case "gps_telemetry_unavailable":
      return {
        name: "GPS check is not working",
        reason: "It could not read location updates, so GPS health is unknown",
      };
    case "gps_rejections":
      return {
        name: `${many("location update", "location updates")} refused`,
        reason: "A quarter or more of updates in 15 minutes",
      };
    default:
      return undefined;
  }
}

export const sources: Source[] = [
  source(
    "enquiries",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/campaign-enquiries", {
        params: { query: { status: "new", limit, offset } },
      }),
    (r) =>
      task(
        `enquiry:${r.id}`,
        r.created_at,
        "Received",
        r.company,
        `New enquiry from ${r.contact_name}`,
        `${INBOX}?type=enquiries`,
      ),
  ),
  source(
    "bank_checks",
    // Drivers and fleets, as the server's count: the oldest of both lists, read together.
    async (api, limit, offset) => {
      const query = { limit: offset + limit, offset: 0 };
      const [drivers, fleets] = await Promise.all([
        api.GET("/api/v1/admin/drivers", { params: { query: { review: "bank_check", ...query } } }),
        api.GET("/api/v1/admin/fleets", { params: { query: { bank_check: true, ...query } } }),
      ]);
      if (!drivers.data || !fleets.data) return {};
      const items = [
        ...drivers.data.items.map((r) => ({ id: r.id, since: r.waiting_since, name: r.full_name })),
        ...fleets.data.items.map((r) => ({
          id: r.id,
          since: r.bank_account_sent_at,
          name: r.name,
        })),
      ].sort((a, b) => Date.parse(a.since ?? "") - Date.parse(b.since ?? ""));
      return {
        data: {
          items: items.slice(offset, offset + limit),
          total: drivers.data.total + fleets.data.total,
        },
      };
    },
    (r) =>
      task(`bank:${r.id}`, r.since, "Since", r.name, "Bank check", `${PAYOUTS}?tab=bank-checks`),
  ),
  source(
    "budget_paused",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/campaigns", {
        params: { query: { status: "paused", pause: "budget", limit, offset, oldest_first: true } },
      }),
    (r) =>
      task(
        `budget_paused:${r.id}`,
        r.updated_at,
        "Paused",
        r.name,
        forCompany("Paused by budget", r.name, r.organization.name),
        `/admin/campaigns/${r.id}?tab=money`,
      ),
  ),
  source(
    "campaigns",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/campaigns/pending-review", {
        params: { query: { limit, offset, oldest_first: true } },
      }),
    (r) =>
      task(
        `campaign:${r.id}`,
        r.submitted_at ?? r.created_at,
        "Submitted",
        r.name,
        // The row's type already says what it is; the name is all it adds.
        "",
        `/admin/campaigns/${r.id}`,
      ),
  ),
  source(
    "to_pay",
    (api, limit, offset) =>
      keyed(
        api.GET("/api/v1/admin/payout-batches/eligible", {
          params: { query: { manual: true, limit, offset } },
        }),
        (r) => `${r.driver_profile_id}:${r.payee_subject_id}:${r.currency}`,
      ),
    (r) =>
      task(
        `to_pay:${r.id}`,
        r.oldest_at,
        "Since",
        paidTo(r),
        ["To pay", payReason(r)],
        `${PAYOUTS}?tab=to-pay&q=${encodeURIComponent(r.driver_name)}`,
        { value: r.amount, currency: r.currency },
      ),
  ),
  source(
    "failed_payments",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/payout-lines", {
        params: { query: { state: "failed", limit, offset } },
      }),
    (r) =>
      task(
        `failed:${r.id}`,
        r.failed_at,
        "Returned",
        paidTo(r),
        ["Payment failed", plural(r.trip_count, "trip", "trips")],
        `${PAYOUTS}?tab=problems`,
        { value: r.amount, currency: r.currency },
      ),
  ),
  ...(
    [
      ["payment_alerts", "finance"],
      ["tracking_alerts", "operations"],
    ] as const
  ).map(([id, department]) =>
    source(
      id,
      (api, limit, offset) =>
        api.GET("/api/v1/admin/payouts/automatic/alerts", {
          params: {
            query: { limit, offset, alert_status: "open", oldest_first: true, department },
          },
        }),
      (r) => {
        if (department === "operations") {
          const tracking = trackingAlert(r) ?? {
            name: alertLabel(r.kind),
            reason: alertDetail(r) ?? "",
          };
          return task(
            `alert:${r.id}`,
            r.created_at,
            "Raised",
            tracking.name,
            tracking.reason,
            "/admin/tracking",
          );
        }
        return task(
          `alert:${r.id}`,
          r.created_at,
          "Raised",
          r.driver_name ?? "Automatic payouts",
          financeAlertWords(r),
          `${PAYOUTS}?tab=problems#other-problems`,
          { value: r.amount, currency: r.currency },
        );
      },
    ),
  ),
  source(
    "corrections",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/payouts/correction-orders", {
        params: { query: { limit, offset, status: "draft", oldest_first: true } },
      }),
    (r) =>
      task(
        `correction:${r.id}`,
        r.created_at,
        "Created",
        present(r.driver_name),
        "Correction to apply",
        `${PAYOUTS}?tab=corrections`,
      ),
  ),
  source(
    "complaints",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/complaints", {
        params: { query: { limit, offset, queue: "needs_reply", oldest_first: true } },
      }),
    (r) =>
      task(
        `complaint:${r.id}`,
        r.created_at,
        "Raised",
        present(r.party_name),
        STAFF_TOPIC[r.category],
        `${INBOX}?open=${r.id}`,
      ),
  ),
  source(
    "cancellation_requests",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/complaints", {
        params: { query: { limit, offset, queue: "with_operations", oldest_first: true } },
      }),
    (r) =>
      task(
        `cancellation:${r.id}`,
        r.created_at,
        "Asked",
        present(r.reference_label ?? r.party_name),
        askedBy(present(r.reference_label ?? r.party_name), present(r.party_name)),
        `/admin/campaigns/${present(r.campaign_id)}?request=${r.id}`,
      ),
  ),
  source(
    "contacts",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/manual-driver-contact-tasks", {
        params: { query: { limit, offset, history: false, open_only: true, oldest_first: true } },
      }),
    (r) =>
      task(
        `contact:${r.id}`,
        r.created_at,
        "Requested",
        present(r.driver_name),
        "Driver contact task",
        `${INBOX}?type=contact`,
      ),
  ),
  source(
    "disputes",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/fraud-disputes", {
        params: { query: { limit, offset, status: "open", oldest_first: true } },
      }),
    (r) =>
      task(
        `dispute:${r.id}`,
        r.created_at,
        "Submitted",
        present(r.driver_name),
        "Disputes a trip review",
        `${INBOX}?type=disputes`,
      ),
  ),
  source(
    "changes",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/campaign-change-requests/pending", {
        params: { query: { limit, offset, status: "pending_admin" } },
      }),
    (r) =>
      task(
        `change:${r.id}`,
        r.created_at,
        "Requested",
        present(r.campaign_name),
        // The row's type already says what it is.
        "",
        `/admin/campaigns/${r.campaign_id}?tab=changes`,
      ),
  ),
  source(
    "changes_funding",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/campaign-change-requests/pending", {
        params: { query: { limit, offset, status: "pending_funding" } },
      }),
    (r) =>
      task(
        `change_funding:${r.id}`,
        r.reviewed_at ?? r.created_at,
        "Approved",
        present(r.campaign_name),
        [
          "Change waiting for funding",
          sentence(
            r.out_of_date
              ? "can no longer be applied"
              : isCovered(r)
                ? `covered now, Operations applies it ${changeDeadline(r)}`
                : r.driver_pay!.owing
                  ? `${priceWait(r.driver_pay!.owing, "NGN")} ${changeDeadline(r)}`
                  : `${driverPayTotal(r.driver_pay!, "NGN")}, ${raiseLimit(r.driver_pay!)} ${changeDeadline(r)}`,
          ),
        ],
        `/admin/campaigns/${r.campaign_id}?tab=money`,
      ),
  ),
  source(
    "designs_to_print",
    async (api, limit, offset) => {
      const { data } = await api.GET("/api/v1/admin/campaigns", {
        params: { query: { design_to_print: true, limit, offset, oldest_first: true } },
      });
      if (!data) return {};
      // A campaign has one unfinished new design at a time: its newest.
      const items = await Promise.all(
        data.items.map(async (campaign) => {
          const { data: changes } = await api.GET(
            "/api/v1/admin/campaigns/{campaign_id}/design-changes",
            { params: { path: { campaign_id: campaign.id } } },
          );
          return { ...campaign, asked_at: changes?.items[0]?.created_at };
        }),
      );
      return { data: { ...data, items } };
    },
    (r) =>
      task(
        `design:${r.id}`,
        r.asked_at,
        "Asked for",
        r.name,
        forCompany("Paid in full", r.name, r.organization.name),
        `/admin/campaigns/${r.id}?tab=artwork`,
      ),
  ),
  source(
    "jobs_to_fit",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/campaign-assignments", {
        params: { query: { limit, offset, attention: "jobs_to_fit" } },
      }),
    (r) =>
      task(
        `fit:${r.id}`,
        r.accepted_at,
        "Accepted",
        // The row opens the campaign's Cars, so the campaign is its name.
        present(r.campaign?.name),
        [
          present(r.driver_profile?.full_name),
          ...(r.fitting ? fittingLines(r.fitting, r.held_up_by) : []),
        ],
        `/admin/campaigns/${r.campaign_id}?tab=cars`,
        undefined,
        r.fitting?.late,
      ),
  ),
  source(
    "jobs_to_start",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/campaign-assignments", {
        params: { query: { limit, offset, attention: "jobs_to_start" } },
      }),
    (r) =>
      task(
        `job:${r.id}`,
        r.photos_approved_at ?? r.accepted_at ?? r.updated_at,
        r.photos_approved_at ? "Photos approved" : "Accepted",
        present(r.campaign?.name),
        [present(r.driver_profile?.full_name), jobBlocker(r.readiness, r.held_up_by)],
        `/admin/campaigns/${r.campaign_id}?tab=cars`,
      ),
  ),
  source(
    "quotes",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/quote-requests/open", {
        params: { query: { limit, offset, oldest_first: true } },
      }),
    (r) =>
      task(
        `quote:${r.id}`,
        r.requested_at,
        "Requested",
        r.campaign_name,
        forCompany("Quotation to send", r.campaign_name, r.organization_name),
        `/admin/campaigns/${r.campaign_id}?tab=money`,
      ),
  ),
  source(
    "designs_not_printed",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/invoices", {
        params: { query: { state: "design_not_printed", limit, offset } },
      }),
    (r) =>
      task(
        `design_not_printed:${r.id}`,
        r.issued_at,
        "Invoiced",
        r.campaign_name,
        forCompany("Paid design not printed", r.campaign_name, r.organization_name),
        `/admin/campaigns/${r.campaign_id}?tab=money&invoice=${r.id}`,
        { value: r.paid_amount, currency: r.currency },
      ),
  ),
  ...(
    [
      ["to_invoice", "Invoice to issue"],
      ["to_fund", "Funding to approve"],
      ["refunds_due", "Refund due"],
    ] as const
  ).map(([queue, reason]) =>
    source(
      queue,
      (api, limit, offset) =>
        keyed(
          api.GET("/api/v1/admin/money-queues", { params: { query: { queue, limit, offset } } }),
          (r) => r.commercial_terms_id ?? r.campaign_id,
        ),
      (r) =>
        task(
          `${queue}:${r.id}`,
          r.since,
          "Since",
          r.campaign_name,
          forCompany(reason, r.campaign_name, r.organization_name),
          `/admin/campaigns/${r.campaign_id}?tab=money`,
          { value: r.amount, currency: r.currency },
        ),
    ),
  ),
];
export const readQueueSource = cache(async (id: string, limit: number, offset = 0) =>
  sources.find((s) => s.id === id)?.read(createApiClient(await getSessionToken()), limit, offset),
);
/** The oldest rows across several sources, for a workspace's merged list. */
export async function readOldestAcross(ids: readonly string[], limit: number) {
  const reads = await Promise.all(ids.map((id) => readQueueSource(id, limit, 0)));
  return ids.map((id, index) => ({ id, read: reads[index] }));
}
