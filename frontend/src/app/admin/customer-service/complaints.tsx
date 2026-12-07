import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import { MoreMenu, type MoreItem } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { TableToolbar } from "@/components/staff/data-table";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient, type ApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { STAFF_STATUS, STAFF_TOPIC, formatWat } from "@/lib/complaints/labels";
import { formatMoney } from "@/lib/format";
import { companyStatusText } from "@/lib/staff/companies";
import { DRIVER_STAGE_WORDS } from "@/lib/staff/driver-stages";
import { maskPhone, waitingFor } from "@/lib/staff/format";
import { offsetOf, oneOf, searchOf } from "@/lib/staff/query";
import { setConversationStatusAction } from "./actions";
import { Composer } from "./composer";
import { COMPLAINT_QUEUES, inboxHref, type ComplaintQueue, type InboxQuery } from "./query";

type Summary = components["schemas"]["StaffComplaintSummaryRead"];
type Detail = components["schemas"]["StaffComplaintDetailRead"];
type Category = components["schemas"]["ComplaintCategory"];

const PAGE = 25;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value: string | undefined) => (value && UUID.test(value) ? value : undefined);
const TOPICS = Object.keys(STAFF_TOPIC) as Category[];

const EMPTY: Record<ComplaintQueue, string> = {
  needs_reply: "No conversations need a reply.",
  with_operations: "No cancellation requests with Operations.",
  waiting: "No conversations waiting on them.",
  resolved: "No resolved conversations.",
};

/**
 * Complaints: the list beside the open conversation. Wide screens open the oldest
 * waiting one at once; narrow screens show the list, then the conversation alone.
 */
export async function Complaints({ query, can }: { query: InboxQuery; can: { handle: boolean } }) {
  const queue =
    oneOf(
      COMPLAINT_QUEUES.map((item) => item.value),
      query.queue,
    ) ?? "needs_reply";
  const party = oneOf(["driver", "advertiser"] as const, query.from);
  const topic = oneOf(TOPICS, query.topic);
  const q = searchOf(query.q);
  const user = uuid(query.user);
  const company = uuid(query.company);
  const offset = offsetOf(query.offset);
  const filters: InboxQuery = { queue, from: party, topic, q, user, company };
  const api = createApiClient(await getSessionToken());

  const list = await api
    .GET("/api/v1/admin/complaints", {
      params: {
        query: {
          queue,
          party,
          category: topic,
          q,
          user_id: user,
          organization_id: company,
          oldest_first: queue !== "resolved",
          limit: PAGE,
          offset,
        },
      },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);

  const explicit = uuid(query.open);
  const openId = explicit ?? list?.items[0]?.id;
  const conversation = openId ? await readConversation(api, openId) : undefined;
  const filtered = Boolean(party || topic || q || user || company || queue !== "needs_reply");
  const here = (changes: InboxQuery) =>
    inboxHref({ ...filters, offset: String(offset), ...changes });

  // After Send and resolve: the next one in this list, or the list itself.
  const rows = list?.items ?? [];
  const index = rows.findIndex((row) => row.id === openId);
  const following = rows[index + 1] ?? rows[index - 1];
  const next = following ? here({ open: following.id }) : here({ open: undefined });

  return (
    <>
      <TableToolbar
        label="Find conversations"
        q={q ?? ""}
        placeholder="Driver or company name"
        hidden={{ ...(user ? { user } : {}), ...(company ? { company } : {}) }}
        filters={[
          {
            name: "queue",
            label: "Status",
            value: queue === "needs_reply" ? "" : queue,
            options: COMPLAINT_QUEUES.map((item) => ({
              value: item.value === "needs_reply" ? "" : item.value,
              label: item.label,
            })),
          },
          {
            name: "from",
            label: "From",
            phone: "more",
            value: party ?? "",
            options: [
              { value: "", label: "All" },
              { value: "driver", label: "Drivers" },
              { value: "advertiser", label: "Companies" },
            ],
          },
          {
            name: "topic",
            label: "Topic",
            phone: "more",
            value: topic ?? "",
            options: [
              { value: "", label: "All" },
              ...TOPICS.map((value) => ({ value, label: STAFF_TOPIC[value] })),
            ],
          },
        ]}
        clearHref={filtered ? inboxHref({}) : undefined}
      />
      <div
        className="staff-inbox"
        data-open={explicit ? "chosen" : conversation ? "first" : "none"}
      >
        <section className="staff-inbox-list staff-surface" aria-label="Conversations">
          {!list ? (
            <Unavailable retryHref={here({})} />
          ) : !rows.length ? (
            <Empty>{q ? `No match for "${q}".` : EMPTY[queue]}</Empty>
          ) : (
            <ul className="staff-list">
              {rows.map((row) => (
                <ConversationRow
                  key={row.id}
                  row={row}
                  href={here({ open: row.id })}
                  current={row.id === openId}
                />
              ))}
            </ul>
          )}
          {list && list.total > PAGE ? (
            <div className="px-4 pb-4">
              <Pagination
                total={list.total}
                limit={PAGE}
                offset={offset}
                hrefFor={(value) => inboxHref({ ...filters, offset: String(value) })}
              />
            </div>
          ) : null}
        </section>
        {openId ? (
          <Conversation
            read={conversation!}
            back={here({ open: undefined })}
            retry={here({ open: openId })}
            next={next}
            can={can}
          />
        ) : null}
      </div>
    </>
  );
}

/**
 * One conversation: who wrote (driver or company), how long ago, the topic, and two lines of
 * the latest message. Every row looks the same; one waiting on a reply has a heavier name
 * and says so to screen readers.
 */
function ConversationRow({ row, href, current }: { row: Summary; href: string; current: boolean }) {
  const waiting = row.status === "open" && !row.with_operations;
  return (
    <li>
      <Link
        href={href}
        className="staff-row staff-inbox-row"
        aria-current={current ? "true" : undefined}
      >
        <span className="staff-inbox-who">
          <span className="staff-row-title" data-strong={waiting ? "" : undefined}>
            {row.party_name}
          </span>
          <span className="staff-inbox-tag">{row.party === "driver" ? "Driver" : "Company"}</span>
          {waiting ? <span className="sr-only">Needs a reply</span> : null}
        </span>
        <span className="staff-row-wait">
          {row.with_operations ? (
            "With Operations"
          ) : (
            <>
              <PortalIcon name="clock" />
              {waitingFor(row.last_message_at)}
            </>
          )}
        </span>
        <span className="staff-inbox-topic">{STAFF_TOPIC[row.category]}</span>
        {row.preview ? <span className="staff-inbox-preview">{row.preview}</span> : null}
      </Link>
    </li>
  );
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
          <Unavailable retryHref={retry} />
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
            <Chip tone={detail.with_operations ? "gold" : resolved ? "green" : undefined}>
              {detail.with_operations ? "With Operations" : STAFF_STATUS[detail.status]}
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
