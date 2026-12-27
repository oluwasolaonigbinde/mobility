import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Chip } from "@/components/staff/chips";
import { RecordHeader } from "@/components/staff/record-header";
import { QueuePosition } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { documentKinds } from "@/lib/staff/documents";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { complianceAccess } from "../../access";
import { EvidenceReview } from "../../evidence-review";
import { queuePlace } from "../../queue";
import { ReviewClosed } from "../../review-closed";
import { backFallback } from "@/lib/staff/back-trail";
import { areaNames } from "@/lib/driver/usual-areas";

export const metadata: Metadata = { title: "Car review" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CarReviewPage({
  params,
}: {
  params: Promise<{ vehicleId: string }>;
}) {
  const { access, refusal } = await complianceAccess();
  if (refusal) return refusal;
  const { vehicleId } = await params;
  if (!UUID.test(vehicleId)) notFound();
  const api = createApiClient(await getSessionToken());
  const retry = `/admin/compliance/cars/${vehicleId}`;
  const [vehicle, place] = await Promise.all([
    api
      .GET("/api/v1/admin/vehicles/{vehicle_id}", { params: { path: { vehicle_id: vehicleId } } })
      .then(({ data }) => data)
      .catch((error: unknown) => {
        if (error instanceof ApiError && [404, 422].includes(error.status)) notFound();
        return adminValueFailure(error);
      }),
    queuePlace("cars", vehicleId),
  ]);
  if (!vehicle) return <Unavailable what="this car" retryHref={retry} />;
  const [documents, driver] = await Promise.all([
    api
      .GET("/api/v1/admin/drivers/{driver_profile_id}/documents", {
        params: { path: { driver_profile_id: vehicle.driver_profile_id } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/drivers/{driver_profile_id}", {
        params: { path: { driver_profile_id: vehicle.driver_profile_id } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
  ]);
  const stage = documents?.vehicles?.find((row) => row.vehicle_id === vehicleId);
  const waiting =
    documents?.review_open && stage?.status === "pending_review" && stage.submission_id
      ? stage
      : undefined;
  const person = documents?.person_payee;
  const carName = [vehicle.make, vehicle.model].filter(Boolean).join(" ");

  return (
    <>
      <RecordHeader
        back={backFallback("cars_review", access.departments)}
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
        title={vehicle.plate_number}
        status={
          waiting ? (
            <>
              <Chip tone="gold">Car</Chip>
              {waiting.created_at ? (
                <span className="text-muted text-sm">
                  {waiting.version && waiting.version > 1 ? "Renewal · " : ""}Waiting{" "}
                  {waitingFor(waiting.created_at)?.toLowerCase()}
                </span>
              ) : null}
            </>
          ) : undefined
        }
      />
      {!documents ? (
        <Unavailable what="the car's documents" retryHref={retry} />
      ) : !documents.review_open ? (
        <ReviewClosed
          turnedDown={driver?.stage === "not_approved"}
          driverHref={`/admin/drivers/${vehicle.driver_profile_id}?tab=cars`}
        />
      ) : !waiting ? (
        <section className="staff-surface">
          <Empty>
            Nothing to review for this car.{" "}
            <Link
              href={`/admin/drivers/${vehicle.driver_profile_id}?tab=cars`}
              className="staff-link"
            >
              Open driver
            </Link>
          </Empty>
        </section>
      ) : (
        <EvidenceReview
          mode="car"
          plate={vehicle.plate_number}
          driverId={vehicle.driver_profile_id}
          vehicleId={vehicleId}
          submissionId={waiting.submission_id!}
          documents={documentKinds(waiting.document_file_ids).map((kind) => ({
            kind,
            fileId: waiting.document_file_ids![kind]!,
          }))}
          car={[
            { label: "Make and model", value: carName },
            { label: "Year", value: vehicle.year },
            { label: "Colour", value: vehicle.color },
            ...(driver?.fleet_name
              ? [{ label: "Check", value: `Papers name ${driver.fleet_name}` }]
              : []),
          ]}
          driver={[
            {
              label: "Name",
              value: (
                <Link href={`/admin/drivers/${vehicle.driver_profile_id}`} className="staff-link">
                  {vehicle.driver_profile.full_name}
                </Link>
              ),
            },
            {
              label: "Usual areas",
              value: driver ? areaNames(driver.usual_areas) || undefined : undefined,
            },
            {
              label: "Identity",
              value:
                person?.status === "approved"
                  ? `Approved ${shortDay(person.decided_at) ?? ""}`.trim()
                  : person?.status === "pending_review"
                    ? "In review"
                    : "Not approved",
            },
          ]}
          requestIds={{ approve: crypto.randomUUID(), changes: crypto.randomUUID() }}
          after={place.after}
          canDecide={access.can("vehicle_documents.decide")}
        />
      )}
    </>
  );
}
