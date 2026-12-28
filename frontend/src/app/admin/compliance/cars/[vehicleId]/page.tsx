import type { Metadata } from "next";
import Link from "next/link";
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
import { receivedLine, shortDay } from "@/lib/staff/format";
import { complianceAccess } from "../../access";
import { EvidenceReview } from "../../evidence-review";
import { queuePlace } from "../../queue";
import { closedReason, NothingToReview } from "../../review-closed";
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
  if (!vehicle)
    return (
      <RecordUnavailable
        back={backFallback("cars_review", access.departments)}
        title="Car review"
        what="this car"
        retryHref={retry}
      />
    );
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
  const driverCars = `/admin/drivers/${vehicle.driver_profile_id}?tab=cars`;
  // A driver that couldn't be read is said: the fleet the papers must name would vanish.
  const driverUnread = (
    <>
      Unavailable.{" "}
      <Link href={retry} prefetch={false} className="staff-link">
        Try again
      </Link>
    </>
  );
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
        sub={
          waiting
            ? receivedLine(
                waiting.version && waiting.version > 1 ? "Car renewal" : "Car review",
                waiting.created_at,
              )
            : undefined
        }
      />
      {!documents ? (
        <Unavailable what="the car's documents" retryHref={retry} />
      ) : !documents.review_open ? (
        <NothingToReview
          reason={closedReason(driver?.stage === "not_approved")}
          href={driverCars}
          label="Open driver"
        />
      ) : !waiting ? (
        <NothingToReview
          reason="Nothing to review for this car."
          href={driverCars}
          label="Open driver"
        />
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
          facts={[
            { label: "Make and model", value: carName },
            { label: "Year", value: vehicle.year },
            { label: "Colour", value: vehicle.color },
            ...(!driver
              ? [{ label: "Papers must name", value: driverUnread }]
              : driver.fleet_name
                ? [{ label: "Papers must name", value: driver.fleet_name }]
                : []),
            {
              label: "Driver",
              value: (
                <Link href={`/admin/drivers/${vehicle.driver_profile_id}`} className="staff-link">
                  {vehicle.driver_profile.full_name}
                </Link>
              ),
            },
            {
              label: "Usual areas",
              value: driver ? areaNames(driver.usual_areas) || undefined : driverUnread,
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
