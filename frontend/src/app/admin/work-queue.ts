import { adminValueFailure } from "@/lib/api/admin-read";
import { cache } from "react";
import { createApiClient, type ApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatDate } from "@/lib/format";
import { CATEGORY_LABELS } from "@/lib/complaints/labels";
import { jobBlocker } from "@/lib/assignments/start-message";
import { alertDetail, alertLabel } from "@/lib/payouts/automatic";

export type QueueTask = {
  key: string;
  at: string;
  event: string;
  describe: () => Promise<{ name: string; reason: string; href: string }>;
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
        `/admin/enquiries/${r.id}`,
      ),
  ),
  source(
    "bank_checks",
    (api, limit, offset) =>
      api.GET("/api/v1/admin/drivers", {
        params: { query: { review: "bank_check", limit, offset } },
      }),
    (r) =>
      task(
        `bank:${r.id}`,
        r.waiting_since,
        "Waiting since",
        r.full_name,
        "Bank details to check",
        `/admin/drivers/${r.id}`,
      ),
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
        `Paused for budget · ${present(r.organization.name)}`,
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
        "Campaign to decide",
        `/admin/campaigns/${r.id}`,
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
            "/admin/cars?tab=tracking",
          );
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
        `/admin/compliance/trips/${r.fraud_flag_id}`,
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
        "Change request",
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
        "Change waiting for funding",
        `/admin/campaigns/${r.campaign_id}?tab=money`,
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
        `${present(r.driver_profile?.full_name)} · ${present(r.campaign?.name)}`,
        jobBlocker(r.readiness),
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
        `Quote requested by ${present(r.organization_name)}`,
        `/admin/campaigns/${r.campaign_id}?tab=money`,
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
