import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import { MoreMenu, type MoreItem } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient, type ApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import {
  STAFF_TOPIC,
  formatWat,
  staffConversationLabel,
  staffConversationStatus,
} from "@/lib/complaints/labels";
import { formatMoney } from "@/lib/format";
import { companyStatusText } from "@/lib/staff/companies";
import { DRIVER_STAGE_WORDS } from "@/lib/staff/driver-stages";
import { maskPhone } from "@/lib/staff/format";
import { setConversationStatusAction } from "./actions";
import { Composer } from "./composer";
import { viewHref, type InboxView } from "./query";
import { combined, complaintReads, type Summary } from "./sources";
import { STATUS_TONE } from "./status";

type Detail = components["schemas"]["StaffComplaintDetailRead"];

/**
 * One conversation, alone at every width, with a way back to the table it was opened from.
 * After Send and resolve it goes to the next complaint of that list (for All, the next
 * complaint of the same Status), or back to the table after the last.
 */
export async function OpenConversation({
  id,
  view,
  can,
}: {
  id: string;
  view: InboxView;
  can: { handle: boolean };
}) {
  const api = createApiClient(await getSessionToken());
  const [read, following] = await Promise.all([
    readConversation(api, id),
    readFollowing(api, view, id),
  ]);
  const back = viewHref(view);
  return (
    <Conversation
      read={read}
      back={back}
      retry={viewHref(view, { open: id })}
      next={following ? viewHref(view, { open: following.id }) : back}
      can={can}
    />
  );
}

/** The API's largest page. */
const WINDOW = 100;

/**
 * The complaint after the open one in the list it was opened from (the complaints of that
 * Type and Status; for All, the complaints of that Status), read on in that list's own order
 * until it is found. The first of the list when the open one is not in it; none when the open
 * one is the last, or the list can't be read.
 */
async function readFollowing(
  api: ApiClient,
  view: InboxView,
  id: string,
): Promise<Summary | undefined> {
  const reads = complaintReads(api, view);
  if (!reads.length) return undefined;
  const read = combined(reads, view.status === "closed");
  const rows: Summary[] = [];
  let index = -1;
  let total: number;
  do {
    const data = await read(WINDOW, rows.length);
    if (!data) return undefined;
    total = data.items.length ? data.total : rows.length;
    for (const item of data.items) if (item.kind === "complaint") rows.push(item.row);
    index = rows.findIndex((row) => row.id === id);
  } while (rows.length < total && (index < 0 || index === rows.length - 1));
  return index < 0 ? rows[0] : rows[index + 1];
}

type Read =
  | {
      state: "ready";
      detail: Detail;
      facts?: { label: string; value: ReactNode; private?: boolean }[];
    }
  | { state: "missing" }
  | { state: "failed" };

async function readConversation(api: ApiClient, id: string): Promise<Read> {
  let detail: Detail | undefined;
  try {
    detail = (
      await api.GET("/api/v1/admin/complaints/{complaint_id}", {
        params: { path: { complaint_id: id } },
      })
    ).data;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { state: "missing" };
    adminValueFailure(error);
    return { state: "failed" };
  }
  if (!detail || detail.id !== id) return { state: "failed" };
  return { state: "ready", detail, facts: await readFacts(api, detail) };
}

/** A few facts about who wrote, from their own record; none when it can't be read. */
async function readFacts(api: ApiClient, detail: Detail) {
  try {
    if (detail.party === "driver" && detail.driver_profile_id) {
      const { data } = await api.GET("/api/v1/admin/drivers/{driver_profile_id}", {
        params: { path: { driver_profile_id: detail.driver_profile_id } },
      });
      if (!data) return undefined;
      return [
        { label: "Stage", value: DRIVER_STAGE_WORDS[data.stage] },
        // Masked as Driver contact masks it.
        { label: "Phone", value: data.phone ? maskPhone(data.phone) : undefined, private: true },
        {
          label: "Current job",
          value: data.current_job ? (
            <Link href={`/admin/campaigns/${data.current_job.campaign_id}`} className="staff-link">
              {data.current_job.campaign_name}
            </Link>
          ) : (
            "None"
          ),
        },
      ];
    }
    if (detail.party === "advertiser" && detail.advertiser_organization_id) {
      const { data } = await api.GET("/api/v1/admin/advertiser-organizations/{organization_id}", {
        params: { path: { organization_id: detail.advertiser_organization_id } },
      });
      if (!data) return undefined;
      return [
        { label: "Status", value: companyStatusText(data.login) },
        {
          label: "Active campaigns",
          value: <span className="staff-num">{data.campaigns.active}</span>,
        },
        {
          label: "Owing",
          value: data.owing.length ? (
            <span className="staff-num">
              {data.owing.map((item) => formatMoney(item.amount, item.currency)).join(" · ")}
            </span>
          ) : (
            "Nothing"
          ),
        },
      ];
    }
  } catch (error) {
    adminValueFailure(error);
  }
  return undefined;
}

function partyHref(detail: Detail) {
  if (detail.party === "driver" && detail.driver_profile_id)
    return `/admin/drivers/${detail.driver_profile_id}`;
  if (detail.advertiser_organization_id)
    return `/admin/companies/${detail.advertiser_organization_id}`;
  return undefined;
}

/** The record a conversation is about: a campaign, or the driver's trips or payments. */
function aboutHref(detail: Detail) {
  if (!detail.reference_type || !detail.reference_id) return undefined;
  if (detail.reference_type === "campaign") return `/admin/campaigns/${detail.reference_id}`;
  if (!detail.driver_profile_id) return undefined;
  const tab = detail.reference_type === "payout" ? "payments" : "trips";
  return `/admin/drivers/${detail.driver_profile_id}?tab=${tab}`;
}

function Conversation({
  read,
  back,
  retry,
  next,
  can,
}: {
  read: Read;
  back: string;
  retry: string;
  next: string;
  can: { handle: boolean };
}) {
  const backLink = (
    <Link href={back} className="staff-link staff-inbox-back">
      <PortalIcon name="arrow" className="rotate-180" />
      Inbox
    </Link>
  );
  if (read.state !== "ready")
    return (
      <section className="staff-inbox-pane staff-surface" aria-label="Conversation">
        {backLink}
        {read.state === "missing" ? (
          <Empty>This conversation no longer exists.</Empty>
        ) : (
          <Unavailable what="this conversation" retryHref={retry} />
        )}
      </section>
    );

  const { detail, facts } = read;
  const party = partyHref(detail);
  const about = aboutHref(detail);
  const resolved = detail.status === "resolved";
  const more: MoreItem[] = !can.handle
    ? []
    : resolved
      ? [
          {
            kind: "dialog",
            label: "Reopen",
            title: "Reopen this conversation?",
            confirmLabel: "Reopen",
            action: setConversationStatusAction,
            hidden: { complaint_id: detail.id, status: "open" },
          },
        ]
      : detail.with_operations
        ? []
        : [
            {
              kind: "dialog",
              label: "Resolve",
              title: "Resolve without replying?",
              confirmLabel: "Resolve",
              action: setConversationStatusAction,
              hidden: { complaint_id: detail.id, status: "resolved" },
              next,
            },
          ];

  return (
    <section className="staff-inbox-pane staff-surface" aria-labelledby="conversation-title">
      {backLink}
      <header className="staff-inbox-head">
        <div className="min-w-0">
          <h2 id="conversation-title" className="staff-inbox-name">
            {party ? (
              <Link href={party} className="staff-row-link">
                {detail.party_name}
              </Link>
            ) : (
              detail.party_name
            )}
          </h2>
          <p className="staff-inbox-meta">
            <Chip tone={STATUS_TONE[staffConversationStatus(detail).word]}>
              {staffConversationLabel(detail)}
            </Chip>
            <span>{STAFF_TOPIC[detail.category]}</span>
            {about ? (
              <Link href={about} className="staff-link">
                {detail.reference_label ?? "About"}
              </Link>
            ) : detail.reference_label ? (
              <span>{detail.reference_label}</span>
            ) : null}
          </p>
        </div>
        <MoreMenu items={more} />
      </header>
      {facts ? (
        <div className="staff-inbox-facts">
          <Facts items={facts} narrow />
        </div>
      ) : null}
      <ol className="staff-thread" aria-label="Messages">
        {detail.messages.map((message) => (
          <li key={message.id} data-side={message.author_side}>
            <p className="staff-thread-meta">
              {message.author_name} · {formatWat(message.sent_at)}
            </p>
            <p className="staff-thread-body">{message.body}</p>
          </li>
        ))}
      </ol>
      {detail.with_operations && detail.campaign_id ? (
        // The header already links the campaign.
        <p className="staff-inbox-note">Operations cancels this campaign.</p>
      ) : null}
      {can.handle ? (
        <Composer
          key={detail.id}
          complaintId={detail.id}
          canResolve={!detail.with_operations}
          next={next}
        />
      ) : null}
    </section>
  );
}
