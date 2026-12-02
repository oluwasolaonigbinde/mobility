import { adminValueFailure } from "@/lib/api/admin-read";
import { cache } from "react";
import { createApiClient, type ApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatDate, formatMoneyExact } from "@/lib/format";
import { CATEGORY_LABELS } from "@/lib/complaints/labels";
import { alertDetail, alertLabel } from "@/lib/payouts/automatic";

export type QueueTask = {
  key: string;
  at: string;
  event: string;
  describe: () => Promise<{ name: string; reason: string; href: string }>;
  /** An open alert its owning workspace follows up in place. */
  alertId?: string;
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
  reason: string,
  href: string,
): QueueTask {
  if (!at || !Number.isFinite(Date.parse(at))) throw new Error("Incomplete queue date");
  return { key, at, event, describe: async () => ({ name: present(name), reason, href }) };
}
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
/** What a tracking check found, in staff words; no existing list shows exactly the trips. */
export function trackingAlert(detail: Record<string, unknown>) {
  const count =
    typeof detail.count === "number" && Number.isSafeInteger(detail.count) && detail.count > 0
      ? detail.count
      : undefined;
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
        `/admin/enquiries/${r.id}`,
      ),
  ),
  source(
    "applications",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/driver-applications", {
        params: { query: { limit, offset, oldest_first: true } },
      }),
    (r) =>
      task(
        `application:${r.id}`,
        r.created_at,
        "Created",
        r.full_name,
        "New application",
        `/admin/drivers/${r.driver_profile_id}?application=${r.id}#documents`,
      ),
  ),
  source(
    "bank_checks",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/driver-applications", {
        params: { query: { limit, offset, oldest_first: true, bank_check_waiting: true } },
      }),
    (r) =>
      task(
        `bank:${r.id}`,
        r.created_at,
        "Applied",
        r.full_name,
        "Bank details to check",
        `/admin/drivers/${r.driver_profile_id}?application=${r.id}#documents`,
      ),
  ),
  ...(
    [
      ["paused", "other", "Paused"],
      ["budget_paused", "budget", "Paused for budget"],
    ] as const
  ).map(([id, pause, reason]) =>
    source(
      id,
      (api, limit, offset) =>
        api.GET("/api/v1/admin/campaigns", {
          params: { query: { status: "paused", pause, limit, offset, oldest_first: true } },
        }),
      (r) =>
        task(
          `${id}:${r.id}`,
          r.updated_at,
          "Paused",
          r.name,
          `${reason} · ${present(r.organization.name)}`,
          `/admin/campaigns/${r.id}#overview`,
        ),
    ),
  ),
  source(
    "cars",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/vehicles", {
        params: { query: { limit, offset, status: "pending", oldest_first: true } },
      }),
    (r) =>
      task(
        `vehicle:${r.id}`,
        r.created_at,
        "Created",
        `${present(r.driver_profile.full_name)} · ${present(r.plate_number)}`,
        "Car to approve",
        `/admin/drivers/${r.driver_profile_id}#cars`,
      ),
  ),
  source(
    "trips",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/fraud-flags", {
        params: {
          query: { limit, offset, unresolved_only: true, group_by_trip: true, oldest_first: true },
        },
      }),
    (r) =>
      task(
        `trip:${r.trip_session_id}`,
        r.detected_at,
        "Detected",
        present(r.driver_name),
        `Trip on ${formatDate(r.trip_started_at)}: ${r.problem_count} ${r.problem_count === 1 ? "problem" : "problems"} · ${r.money_effect.held_currency ? `${formatMoneyExact(r.money_effect.held_pending_net, r.money_effect.held_currency)} held` : "no pay held"}`,
        `/admin/trip-checks?flag=${r.id}`,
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
        r.created_at,
        "Created",
        r.name,
        "Campaign for review",
        `/admin/campaigns/${r.id}#overview`,
      ),
  ),
  source(
    "artwork",
    (api, limit, offset) =>
      api
        .GET("/api/v1/admin/creatives/pending-review", { params: { query: { limit, offset } } })
        .then(({ data }) => ({
          data: data
            ? { ...data, items: data.items.map((r) => ({ ...r, id: r.creative.id })) }
            : undefined,
        })),
    (r) =>
      task(
        `artwork:${r.id}`,
        r.creative.created_at,
        "Created",
        r.campaign_name,
        `Artwork for review · ${r.creative.name}`,
        `/admin/campaigns/${r.creative.campaign_id}#artwork`,
      ),
  ),
  source(
    "photos",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/installation-evidence/pending", {
        params: { query: { limit, offset } },
      }),
    (r) =>
      task(
        `photos:${r.id}`,
        r.submitted_at,
        "Submitted",
        present(r.driver_name),
        `Installation photos for ${present(r.campaign_name)}`,
        `/admin/campaigns/${r.campaign_id}?drawer=job&job=${r.assignment_id}#drivers`,
      ),
  ),
  source(
    "batches",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/payout-batches/summaries", {
        params: { query: { limit, offset, needs_attention: true, oldest_first: true } },
      }),
    (r) =>
      task(
        `run:${r.id}`,
        r.created_at,
        "Created",
        `Payment run ${formatDate(r.created_at)}`,
        [
          r.status === "reserved" && r.approval_mode === "manual" && !r.approved_at
            ? "Waiting for approval"
            : null,
          (r.outcomes.failed ?? 0) > 0 ? "Has failed payments" : null,
        ]
          .filter(Boolean)
          .join(" · "),
        `/admin/money?tab=runs&batch=${r.id}`,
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
          const tracking = trackingAlert(r.detail) ?? {
            name: alertLabel(r.kind),
            reason: alertDetail(r) ?? "",
          };
          return {
            ...task(
              `alert:${r.id}`,
              r.created_at,
              "Raised",
              tracking.name,
              tracking.reason,
              "/admin/operations?source=tracking_alerts",
            ),
            alertId: r.id,
          };
        }
        return task(
          `alert:${r.id}`,
          r.created_at,
          "Raised",
          r.driver_name ?? alertLabel(r.kind),
          r.driver_name ? alertLabel(r.kind) : (alertDetail(r) ?? alertLabel(r.kind)),
          r.batch_id
            ? `/admin/money?tab=automatic&batch=${r.batch_id}`
            : "/admin/money?tab=automatic#problems",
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
        present(r.campaign_name),
        "Pay correction to approve",
        `/admin/money?tab=corrections&correction=${r.id}`,
      ),
  ),
  source(
    "complaints",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/complaints", {
        params: { query: { limit, offset, status: "open", oldest_first: true } },
      }),
    (r) =>
      task(
        `complaint:${r.id}`,
        r.last_message_at,
        "Last message",
        present(r.party_name),
        `Complaint · ${CATEGORY_LABELS[r.category]}`,
        `/admin/support?tab=complaints&complaint=${r.id}`,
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
        `/admin/support?tab=contact&driver_profile_id=${r.driver_profile_id}&task=${r.id}`,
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
        `/admin/trip-checks?flag=${r.fraud_flag_id}`,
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
        "Change request for review",
        `/admin/campaigns/${r.campaign_id}#overview`,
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
        `Quote requested by ${present(r.organization_name)}`,
        // The billing section lives on the campaign page; /admin/billing has no route.
        `/admin/campaigns/${r.campaign_id}#money`,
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
