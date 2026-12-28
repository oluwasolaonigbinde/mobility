import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import type { components } from "@/lib/api/schema";
import { PortalIcon } from "@/components/brand/portal-icon";
import { BackLink } from "@/components/ui/back-link";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { FirstRows } from "@/components/ui/first-rows";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { EmptyState } from "@/components/ui/empty-state";
import {
  followUpAdvertiserComplaintAction,
  followUpDriverComplaintAction,
  raiseAdvertiserComplaintAction,
  raiseDriverComplaintAction,
} from "@/lib/complaints/actions";
import {
  CATEGORY_LABELS,
  COMPLAINANT_STATUS,
  SENDER_LABELS,
  type ComplaintParty,
} from "@/lib/complaints/labels";
import { cx } from "@/lib/cx";
import { readComplaintApi } from "@/lib/complaints/read";
import { readOwnConversation } from "@/lib/complaints/conversation";
import { formatDate, formatDateTime } from "@/lib/format";
import { ComplaintMessageForm, HelpHeading } from "./forms";

type Summary = components["schemas"]["ComplaintSummaryRead"];

const BASE: Record<ComplaintParty, string> = {
  driver: "/driver/help",
  advertiser: "/advertiser/help",
};

function ComplaintRow({ party, item }: { party: ComplaintParty; item: Summary }) {
  const status = COMPLAINANT_STATUS[item.status];
  return (
    <li>
      <Link
        href={`${BASE[party]}/${item.id}`}
        className="hover:bg-raised/60 flex flex-wrap items-center justify-between gap-2 px-5 py-3.5"
      >
        <span>
          <span className="block text-sm font-medium">{CATEGORY_LABELS[item.category]}</span>
          <span className="text-muted flex flex-wrap gap-x-4 text-sm">
            {item.reference_label ? <span>{item.reference_label}</span> : null}
            <span>{formatDate(item.last_message_at)}</span>
          </span>
        </span>
        <StatusChip tone={status.tone}>{status.label}</StatusChip>
      </Link>
    </li>
  );
}

/** The complainant's Help page: their complaints and the form to raise one. */
export async function ComplaintHelpPage({
  party,
  driverPayText,
  notice,
}: {
  party: ComplaintParty;
  driverPayText?: string;
  /** What needs a message now, under the page's title. */
  notice?: ReactNode;
}) {
  const api = createApiClient(await getSessionToken());
  const [list, options] = await Promise.all([
    readComplaintApi(() =>
      party === "driver"
        ? api.GET("/api/v1/driver/complaints")
        : api.GET("/api/v1/advertiser/complaints"),
    ),
    readComplaintApi(() =>
      party === "driver"
        ? api.GET("/api/v1/driver/complaints/reference-options")
        : api.GET("/api/v1/advertiser/complaints/reference-options"),
    ),
  ]);
  if (list.state === "auth" || options.state === "auth") redirect("/login");

  return (
    <div className="animate-rise mx-auto flex max-w-3xl flex-col gap-5">
      <HelpHeading
        canSend={list.state !== "missing"}
        open={list.state === "ready" && list.data.items.length === 0}
        party={party}
        action={party === "driver" ? raiseDriverComplaintAction : raiseAdvertiserComplaintAction}
        references={options.state === "ready" ? options.data : null}
      />
      {notice}

      <Panel className="overflow-hidden">
        <div className="border-edge border-b px-5 py-3.5">
          <h2 className="font-display text-lg font-semibold">Your messages</h2>
        </div>
        {list.state === "ready" ? (
          list.data.items.length === 0 ? (
            <p className="text-muted px-5 py-5 text-sm">You haven&apos;t sent any messages.</p>
          ) : (
            <FirstRows
              shown={10}
              label="Show more"
              rows={list.data.items.map((item) => (
                <ComplaintRow key={item.id} party={party} item={item} />
              ))}
            />
          )
        ) : list.state === "missing" ? (
          <p className="text-muted px-5 py-6 text-sm">
            Help opens once your {party === "driver" ? "driver profile" : "company account"} is set
            up.
          </p>
        ) : (
          <DataUnavailable
            what="Your messages"
            reason="operational"
            retryHref={BASE[party]}
            className="p-5"
            plain
          />
        )}
      </Panel>
      {party === "driver" ? (
        <>
          <Panel className="p-5">
            <h2 className="font-display text-lg font-semibold">How you&apos;re paid</h2>
            <p className="mt-2 text-sm leading-6">{driverPayText}</p>
          </Panel>
          <Panel className="overflow-hidden">
            <Link
              href="/driver/capabilities"
              className="hover:bg-raised flex items-center gap-3 px-5 py-3.5 transition-colors"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-medium">Phone settings check</span>
                <span className="text-muted mt-0.5 block text-sm">
                  Add Cardvert to your Home Screen and keep it open while driving.
                </span>
              </span>
              <PortalIcon name="right" className="text-muted size-5 shrink-0" />
            </Link>
          </Panel>
        </>
      ) : null}
    </div>
  );
}

/** One complaint's conversation, for the driver or advertiser who owns it. */
export async function ComplaintConversationPage({
  party,
  complaintId,
}: {
  party: ComplaintParty;
  complaintId: string;
}) {
  const detail = await readOwnConversation(party, complaintId);
  if (detail.state === "auth") redirect("/login");

  const back = <BackLink href={BASE[party]}>Help</BackLink>;
  if (detail.state === "missing") {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {back}
        <EmptyState title="This conversation isn't on your account." />
      </div>
    );
  }
  if (detail.state !== "ready") {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {back}
        <DataUnavailable
          what="This conversation"
          reason="operational"
          retryHref={`${BASE[party]}/${complaintId}`}
        />
      </div>
    );
  }

  const complaint = detail.data;
  const status = COMPLAINANT_STATUS[complaint.status];
  return (
    <div className="animate-rise mx-auto flex max-w-3xl flex-col gap-4">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1
            className={`font-display font-semibold tracking-tight ${party === "driver" ? "text-2xl" : "text-3xl"}`}
          >
            {CATEGORY_LABELS[complaint.category]}
          </h1>
          {complaint.reference_label ? (
            <p className="text-muted mt-1 text-sm">
              {party === "advertiser" && complaint.reference_type === "campaign"
                ? "Campaign: "
                : ""}
              {complaint.reference_label}
            </p>
          ) : null}
        </div>
        <StatusChip tone={status.tone}>{status.label}</StatusChip>
      </div>

      <ol className="flex flex-col gap-3" aria-label="Conversation">
        {complaint.messages.map((message, index) => {
          const theirs = message.sender === "terrax_media";
          return (
            <li key={index} className={cx("max-w-[85%]", theirs ? "self-start" : "self-end")}>
              <p className="text-muted flex flex-wrap gap-x-3 text-xs">
                <span className="font-medium">{SENDER_LABELS[message.sender]}</span>
                <span>{formatDateTime(message.sent_at)}</span>
              </p>
              <p
                className={cx(
                  "mt-1 rounded-xl px-4 py-3 text-sm leading-6 break-words whitespace-pre-line",
                  theirs ? "bg-panel" : "bg-green/10",
                )}
              >
                {message.body}
              </p>
            </li>
          );
        })}
      </ol>

      <Panel className="p-5">
        {complaint.status === "resolved" ? (
          <p className="mb-3 text-sm">
            This is resolved. Reply if you still need help and it will reopen.
          </p>
        ) : null}
        <ComplaintMessageForm
          complaintId={complaint.id}
          action={
            party === "driver" ? followUpDriverComplaintAction : followUpAdvertiserComplaintAction
          }
        />
      </Panel>
    </div>
  );
}
