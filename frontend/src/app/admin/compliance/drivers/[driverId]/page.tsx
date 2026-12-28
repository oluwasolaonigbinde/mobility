import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RecordHeader } from "@/components/staff/record-header";
import { RecordUnavailable } from "@/components/staff/record-unavailable";
import { QueuePosition } from "@/components/staff/review-layout";
import { Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { documentKinds } from "@/lib/staff/documents";
import { NOT_APPROVED_WORDS } from "@/lib/staff/driver-stages";
import { receivedLine, shortDay } from "@/lib/staff/format";
import { driverStatusAction } from "../../../drivers/actions";
import { complianceAccess } from "../../access";
import { EvidenceReview } from "../../evidence-review";
import { queuePlace } from "../../queue";
import { closedReason, NothingToReview } from "../../review-closed";
import { backFallback } from "@/lib/staff/back-trail";
import { areaNames } from "@/lib/driver/usual-areas";

export const metadata: Metadata = { title: "Driver review" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function DriverReviewPage({
  params,
}: {
  params: Promise<{ driverId: string }>;
}) {
  const { access, refusal } = await complianceAccess();
  if (refusal) return refusal;
  const { driverId } = await params;
  if (!UUID.test(driverId)) notFound();
  const api = createApiClient(await getSessionToken());
  const missing = (error: unknown) => {
    if (error instanceof ApiError && [404, 422].includes(error.status)) notFound();
    return adminValueFailure(error);
  };
  const [driver, documents, place] = await Promise.all([
    api
      .GET("/api/v1/admin/drivers/{driver_profile_id}", {
        params: { path: { driver_profile_id: driverId } },
      })
      .then(({ data }) => data)
      .catch(missing),
    api
      .GET("/api/v1/admin/drivers/{driver_profile_id}/documents", {
        params: { path: { driver_profile_id: driverId } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    queuePlace("drivers", driverId),
  ]);
  const retry = `/admin/compliance/drivers/${driverId}`;
  if (!driver)
    return (
      <RecordUnavailable
        back={backFallback("drivers_review", access.departments)}
        title="Driver review"
        what="this driver"
        retryHref={retry}
      />
    );
  const person = documents?.person_payee;
  const applying = driver.stage === "applied";
  const waiting =
    documents?.review_open && person?.status === "pending_review" && person.submission_id;

  return (
    <>
      <RecordHeader
        back={backFallback("drivers_review", access.departments)}
        aside={
          place.index && place.total ? (
            <QueuePosition
              index={place.index}
              total={place.total}
              previous={place.previous}
              next={place.next}
            />
          ) : undefined
        }
        title={driver.full_name}
        sub={
          waiting
            ? receivedLine(applying ? "Driver application" : "Driver renewal", person.created_at)
            : undefined
        }
      />
      {!documents ? (
        <Unavailable what="the driver's documents" retryHref={retry} />
      ) : !documents.review_open ? (
        <NothingToReview
          reason={closedReason(driver.stage === "not_approved")}
          href={`/admin/drivers/${driverId}`}
          label="Open driver"
        />
      ) : !waiting ||
        !person ||
        (person.bank_account_version_id && !person.bank_account_verified) ? (
        <NothingToReview
          // The queue holds a person only once Finance has checked the bank account, and the
          // server refuses a decision before then.
          reason={
            waiting ? "Waiting for Finance's bank check." : "Nothing to review for this driver."
          }
          href={`/admin/drivers/${driverId}`}
          label="Open driver"
        />
      ) : (
        <EvidenceReview
          mode="person"
          name={driver.full_name}
          driverId={driverId}
          submissionId={person.submission_id!}
          bankVersionId={person.bank_account_version_id}
          bankChecked={person.bank_account_verified}
          agreementRecorded={Boolean(person.agreement_accepted_at)}
          maskedNin={person.masked_nin}
          documents={documentKinds(person.document_file_ids).map((kind) => ({
            kind,
            fileId: person.document_file_ids![kind]!,
          }))}
          person={[
            { label: "Phone", value: driver.phone },
            { label: "Email", value: <span className="break-all">{driver.email}</span> },
            { label: "Usual areas", value: areaNames(driver.usual_areas) || undefined },
            ...(driver.fleet_name ? [{ label: "Fleet", value: driver.fleet_name }] : []),
            {
              label: "Driver agreement",
              value: person.agreement_accepted_at ? (
                `Accepted ${shortDay(person.agreement_accepted_at)}${person.agreement_version ? ` (version ${person.agreement_version})` : ""}`
              ) : (
                <span className="text-coral">Not recorded</span>
              ),
            },
          ]}
          requestIds={{ approve: crypto.randomUUID(), changes: crypto.randomUUID() }}
          after={place.after}
          canDecide={access.can("identity.decide")}
          more={
            applying && access.can("drivers.status")
              ? [
                  {
                    kind: "dialog",
                    label: "Don't approve",
                    title: `Don't approve ${driver.full_name}?`,
                    description: NOT_APPROVED_WORDS,
                    confirmLabel: "Don't approve",
                    tone: "danger",
                    action: driverStatusAction,
                    hidden: { driver_id: driverId, status: "rejected", name: driver.full_name },
                    next: place.after,
                  },
                ]
              : undefined
          }
        />
      )}
    </>
  );
}
