import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionDialog, DialogField, MoreMenu } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { RecordHeader } from "@/components/staff/record-header";
import {
  ActionBar,
  Facts,
  Panel,
  QueuePosition,
  ReviewLayout,
} from "@/components/staff/review-layout";
import { Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatDateTime } from "@/lib/format";
import { moneyFigure, shortDay } from "@/lib/staff/format";
import { replyFraudDisputeAction } from "../../../fraud/actions";
import { matchedTripIds, tripReviewLines } from "../../../fraud/evidence";
import { complianceAccess } from "../../access";
import { decideTripAction, recordSpotCheckAction } from "../../actions";
import { queuePlace } from "../../queue";
import { readTripContext } from "../reads";
import { RecordedRouteMap } from "../route-map";
import { backFallback } from "@/lib/staff/back-trail";

export const metadata: Metadata = { title: "Trip review" };

/** The Clear pop-up's words (REQ-359 C, second amendments; a correction keeps its release time). */
const CLEAR_WORDS =
  "The trip's pay is released once no other review on this trip is open or confirmed as a problem, and its figures are up to date. Pay from a reviewed trip is never sent automatically: Finance pays it by hand. A release time already set for a pay correction on this trip still applies.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS: Record<string, { label: string; tone: "gold" | "green" | "red" }> = {
  open: { label: "In review", tone: "gold" },
  confirmed: { label: "Problem confirmed", tone: "red" },
  dismissed: { label: "Cleared", tone: "green" },
};

export default async function TripReviewPage({ params }: { params: Promise<{ flagId: string }> }) {
  // Customer Service opens it too, to answer the driver's dispute.
  const { access, refusal } = await complianceAccess("disputes.reply");
  if (refusal) return refusal;
  const { flagId } = await params;
  if (!UUID.test(flagId)) notFound();
  const api = createApiClient(await getSessionToken());
  const retry = `/admin/compliance/trips/${flagId}`;
  const flag = await api
    .GET("/api/v1/admin/fraud-flags", { params: { query: { flag_id: flagId, limit: 1 } } })
    .then(({ data }) =>
      data ? (data.items.find((item) => item.id === flagId) ?? null) : undefined,
    )
    .catch(adminValueFailure);
  if (flag === undefined) return <Unavailable what="this review" retryHref={retry} />;
  if (flag === null) notFound();
  const canRoute = access.can("routes.view");
  // The queue (its place and arrows) is Compliance's; Customer Service opens one trip.
  const inQueue = access.workspaces.some((workspace) => workspace.id === "compliance");
  const [context, route, disputes, checks, place] = await Promise.all([
    readTripContext(api, flag.trip_session_id, {
      driver_profile_id: flag.driver_profile_id,
      campaign_id: flag.campaign_id,
    }).catch(adminValueFailure),
    canRoute
      ? api
          .GET("/api/v1/admin/fraud-flags/{flag_id}/route", {
            params: { path: { flag_id: flagId }, query: { limit: 500, offset: 0 } },
          })
          .then(({ data }) => (data?.flag_id === flagId ? data : undefined))
          .catch(adminValueFailure)
      : undefined,
    api
      .GET("/api/v1/admin/fraud-disputes", {
        params: { query: { flag_id: [flagId], limit: 5 } },
      })
      .then(({ data }) => data?.items.filter((item) => item.fraud_flag_id === flagId))
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/evidence-verifications", {
        params: {
          query: {
            trip_session_id: flag.trip_session_id,
            verification_type: "physical_spot_check",
            limit: 10,
          },
        },
      })
      .then(({ data }) => data?.items)
      .catch(adminValueFailure),
    inQueue ? queuePlace("trips", flagId) : undefined,
  ]);
  const matched =
    flag.flag_type === "route_replay"
      ? await Promise.all(
          matchedTripIds(flag.evidence).map(async (id) => ({
            id,
            context: await readTripContext(api, id).catch(adminValueFailure),
          })),
        )
      : [];
  const open = flag.status === "open";
  const name = context?.name ?? flag.driver_name ?? "Driver";
  const held = flag.money_effect.held_currency
    ? moneyFigure(flag.money_effect.held_pending_net, flag.money_effect.held_currency)
    : undefined;
  const now = new Date();
  const late = Date.parse(flag.review_due_at) < now.getTime();
  const status = STATUS[flag.status];
  const reasons = tripReviewLines(flag.flag_type, flag.evidence);
  // The trip's other open flags: the read counts this one too while it is open.
  const others = Math.max(0, (flag.problem_count ?? 0) - (open ? 1 : 0));

  return (
    <>
      <RecordHeader
        back={backFallback("trips_review", access.departments)}
        aside={
          place?.index && place.total ? (
            <QueuePosition
              index={place.index}
              total={place.total}
              previous={place.previous}
              next={place.next}
            />
          ) : undefined
        }
        title={name}
        titleHref={`/admin/drivers/${flag.driver_profile_id}`}
        status={
          <>
            <Chip>Trip review</Chip>
            {status ? <Chip tone={status.tone}>{status.label}</Chip> : null}
          </>
        }
      />
      {others ? (
        <p className="staff-request-note" role="note">
          <Chip tone="gold">
            {others} more {others === 1 ? "review" : "reviews"} on this trip
          </Chip>
          <span>
            {others === 1 ? "It shows" : "They show"} in Reviews once this one is decided.
          </span>
        </p>
      ) : null}
      <ReviewLayout
        evidence={
          <>
            {canRoute ? (
              <Panel title="Route">
                {route ? (
                  <RecordedRouteMap points={route.items} />
                ) : (
                  <Unavailable what="the route" retryHref={retry} />
                )}
              </Panel>
            ) : null}
            <Panel title="Why it was flagged">
              <ul className="staff-history">
                {reasons.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </Panel>
            {matched.length ? (
              <Panel title="Same route as">
                <ul className="staff-history">
                  {matched.map(({ id, context: other }) => (
                    <li key={id}>
                      {other ? (
                        <>
                          <span className="font-medium">{other.name}</span>
                          <span className="text-muted">
                            {formatDateTime(other.date)} · {other.plate} · {other.campaign}
                          </span>
                        </>
                      ) : (
                        <span className="text-muted">Couldn&apos;t load this trip.</span>
                      )}
                    </li>
                  ))}
                </ul>
              </Panel>
            ) : null}
            {checks?.length ? (
              <Panel title="In-person checks">
                <ul className="staff-history">
                  {checks.map((check) => (
                    <li key={check.id}>
                      <span className="font-medium">
                        {check.status === "passed"
                          ? "Passed"
                          : check.status === "failed"
                            ? "Failed"
                            : "Waiting"}
                      </span>
                      {check.result_note ? <span>{check.result_note}</span> : null}
                      <time dateTime={check.issued_at}>{shortDay(check.issued_at)}</time>
                    </li>
                  ))}
                </ul>
              </Panel>
            ) : null}
          </>
        }
        decision={
          <>
            <Panel title="Trip">
              <Facts
                stack
                items={[
                  {
                    label: "Started",
                    value:
                      (context?.date ?? flag.trip_started_at)
                        ? formatDateTime((context?.date ?? flag.trip_started_at)!)
                        : undefined,
                  },
                  { label: "Car", value: context?.plate ?? flag.vehicle_plate },
                  {
                    label: "Campaign",
                    value: (
                      <Link href={`/admin/campaigns/${flag.campaign_id}`} className="staff-link">
                        {context?.campaign ?? flag.campaign_name ?? "Campaign"}
                      </Link>
                    ),
                  },
                  {
                    label: "Pay on hold",
                    value: held ? <span className="staff-num">{held}</span> : "None",
                  },
                  ...(open
                    ? [
                        {
                          label: "Review by",
                          value: (
                            <span className="staff-due staff-num" data-late={late ? "" : undefined}>
                              {shortDay(flag.review_due_at)}
                            </span>
                          ),
                        },
                      ]
                    : [
                        {
                          label: "Decided",
                          value: [shortDay(flag.reviewed_at), flag.resolution_note]
                            .filter(Boolean)
                            .join(" · "),
                        },
                      ]),
                ]}
              />
            </Panel>
            {disputes?.length ? (
              <Panel title="Driver's dispute">
                <ul className="staff-history">
                  {disputes.map((dispute) => (
                    <li key={dispute.id}>
                      <span>{dispute.message}</span>
                      <time dateTime={dispute.created_at}>{shortDay(dispute.created_at)}</time>
                      {dispute.reply ? (
                        <span className="text-muted mt-2">Reply: {dispute.reply}</span>
                      ) : access.can("disputes.reply") ? (
                        <span className="mt-2">
                          <ActionDialog
                            label="Reply"
                            variant="link"
                            title="Reply to driver"
                            confirmLabel="Send reply"
                            action={replyFraudDisputeAction}
                            hidden={{ dispute_id: dispute.id }}
                          >
                            <DialogField label="Reply">
                              <textarea name="reply" required maxLength={2000} />
                            </DialogField>
                          </ActionDialog>
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </Panel>
            ) : null}
          </>
        }
      />
      {open && access.can("trip_checks.decide") ? (
        <ActionBar>
          <MoreMenu
            items={[
              {
                kind: "dialog",
                label: "Record in-person check",
                title: "Record in-person check",
                confirmLabel: "Record",
                action: recordSpotCheckAction,
                hidden: {
                  assignment_id: flag.assignment_id,
                  trip_session_id: flag.trip_session_id,
                  client_request_id: crypto.randomUUID(),
                },
                children: (
                  <>
                    <fieldset className="staff-fieldset">
                      <legend>Result</legend>
                      <div className="staff-checks">
                        <label className="staff-check">
                          <input type="radio" name="outcome" value="passed" required />
                          Passed
                        </label>
                        <label className="staff-check">
                          <input type="radio" name="outcome" value="failed" />
                          Failed
                        </label>
                      </div>
                    </fieldset>
                    <DialogField label="What was seen">
                      <textarea name="note" required maxLength={2000} />
                    </DialogField>
                  </>
                ),
              },
            ]}
          />
          <ActionDialog
            label="Clear trip"
            variant="secondary"
            title="Clear this trip?"
            // Only what is certain: no payment is promised, and no time.
            description={CLEAR_WORDS}
            confirmLabel="Clear trip"
            action={decideTripAction}
            hidden={{ flag_id: flagId, intent: "clear" }}
            next={place?.after}
          >
            <DialogField label="Decision note">
              <textarea name="note" required maxLength={2000} />
            </DialogField>
          </ActionDialog>
          <ActionDialog
            label="Confirm problem"
            variant="danger"
            tone="danger"
            title="Confirm problem?"
            description={held ? `${held} stays on hold.` : undefined}
            confirmLabel="Confirm problem"
            action={decideTripAction}
            hidden={{ flag_id: flagId, intent: "confirm" }}
            next={place?.after}
          >
            <DialogField label="Decision note">
              <textarea name="note" required maxLength={2000} />
            </DialogField>
          </ActionDialog>
        </ActionBar>
      ) : null}
    </>
  );
}
