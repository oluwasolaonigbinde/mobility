import Link from "next/link";
import type { ReactNode } from "react";
import { ActionDialog } from "@/components/staff/action-dialog";
import { RecordHeader } from "@/components/staff/record-header";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient, type ApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { STAFF_TOPIC, staffConversationStatus } from "@/lib/complaints/labels";
import { formatMoney, formatWhen } from "@/lib/format";
import { companyStatusText } from "@/lib/staff/companies";
import { DRIVER_STAGE_WORDS } from "@/lib/staff/driver-stages";
import { maskPhone } from "@/lib/staff/format";
import { setConversationStatusAction } from "./actions";
import { Composer } from "./composer";
import { viewHref, type InboxView } from "./query";
import { combined, complaintReads, type Summary } from "./sources";
import { TitleStatus } from "./status";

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
  const list = viewHref(view);
  return (
    <Conversation
      read={read}
      list={list}
      retry={viewHref(view, { open: id })}
      next={following ? viewHref(view, { open: following.id }) : list}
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
        // Active is the normal state.
        ...(data.login.company_status === "active"
          ? []
          : [{ label: "Status", value: companyStatusText(data.login) }]),
        {
          label: "Active campaigns",
          value: <span className="staff-num">{data.campaigns.active}</span>,
        },
        {
          label: "Owing",
          // As on the company's page: ₦0.00 when it owes nothing.
          value: (
            <span className="staff-num grid">
              {(data.owing.length ? data.owing : [{ amount: "0", currency: "NGN" }]).map((item) => (
                <span key={item.currency}>{formatMoney(item.amount, item.currency)}</span>
              ))}
            </span>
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

/** What a conversation is about, when the record gives it no name. */
const OPEN_ABOUT = {
  campaign: "open the campaign",
  trip: "open the driver's trips",
  payout: "open the driver's payments",
} as const;

function Conversation({
  read,
  list,
  retry,
  next,
  can,
}: {
  read: Read;
  /** The Inbox as it was left. */
  list: string;
  retry: string;
  next: string;
  can: { handle: boolean };
}) {
  const back = { label: "Inbox", href: list, fixed: true };
  if (read.state !== "ready")
    return (
      <>
        <RecordHeader back={back} title="Conversation" />
        <section className="staff-surface" aria-label="Conversation">
          {read.state === "missing" ? (
            <Empty>This conversation no longer exists.</Empty>
          ) : (
            <Unavailable what="this conversation" retryHref={retry} />
          )}
        </section>
      </>
    );

  const { detail, facts } = read;
  const about = aboutHref(detail);
  const topic = STAFF_TOPIC[detail.category];
  const what =
    detail.reference_label ?? (detail.reference_type ? OPEN_ABOUT[detail.reference_type] : "");
  return (
    <>
      <RecordHeader
        back={back}
        title={detail.party_name}
        titleHref={partyHref(detail)}
        status={<TitleStatus {...staffConversationStatus(detail)} />}
        sub={
          about ? (
            <>
              {topic}, <Link href={about}>{what}</Link>
            </>
          ) : detail.reference_label ? (
            `${topic}, ${detail.reference_label}`
          ) : (
            topic
          )
        }
        primary={can.handle ? <StatusAction detail={detail} next={next} /> : undefined}
      />
      <section className="staff-inbox-pane staff-surface" aria-label="Conversation">
        {facts ? (
          <div className="staff-inbox-facts">
            <Facts items={facts} narrow />
          </div>
        ) : null}
        <div className="min-w-0">
          <ol className="staff-thread" aria-label="Messages">
            {detail.messages.map((message) => (
              <li key={message.id} data-side={message.author_side}>
                <p className="staff-thread-meta">
                  <span>{message.author_name}</span>
                  <span className="staff-num">{formatWhen(message.sent_at)}</span>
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
        </div>
      </section>
    </>
  );
}

/** Reopen a closed conversation, or resolve one without a reply; Operations closes its own. */
function StatusAction({ detail, next }: { detail: Detail; next: string }) {
  if (detail.status === "resolved")
    return (
      <ActionDialog
        label="Reopen"
        variant="secondary"
        title="Reopen this conversation?"
        confirmLabel="Reopen"
        action={setConversationStatusAction}
        hidden={{ complaint_id: detail.id, status: "open" }}
      />
    );
  if (detail.with_operations) return null;
  return (
    <ActionDialog
      label="Resolve"
      variant="secondary"
      title="Resolve without replying?"
      confirmLabel="Resolve"
      action={setConversationStatusAction}
      hidden={{ complaint_id: detail.id, status: "resolved" }}
      next={next}
    />
  );
}
