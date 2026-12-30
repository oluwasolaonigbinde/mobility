"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { BankPicker } from "@/components/driver/bank-picker";
import { DriverAgreement } from "@/components/driver/driver-agreement";
import { Panel } from "@/components/ui/panel";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { Field } from "@/components/ui/field";
import { FilePicker } from "@/components/ui/file-picker";
import { FormMessage } from "@/components/ui/form-message";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip } from "@/components/ui/status-chip";
import { fleetPapersText } from "@/lib/apply/application-rules";
import { onboardingResponseJson, uploadDriverDocument } from "@/lib/files/onboarding-upload";
import { useDocumentUploads } from "@/lib/files/use-document-uploads";
import {
  bankProblem,
  bankStatus,
  carsWithPapers,
  DOCUMENT_LABELS as labels,
  DOCUMENTS_LOAD_FAILED,
  DOCUMENTS_SEND_FAILED,
  DOCUMENTS_SENT,
  documentNotes,
  documentsLine,
  missingFileMessage,
  NO_CARS,
  OTHER_DOCUMENTS_STAY,
  personPausedLine,
  personRenewal,
  renewalDetails,
  renewalFileHint,
  sendLabel,
  uploadingMessage,
  vehicleApprovalLine,
  vehiclePausedLine,
  vehicleRenewal,
  type DriverDocuments,
  type PersonDocuments,
  type RenewalTarget,
  type VehicleDocuments,
} from "@/lib/driver/document-renewals";
import type { components } from "@/lib/api/schema";

function RenewalForm({
  driverId,
  target,
  fleetName,
  onSent,
}: {
  driverId: string;
  target: RenewalTarget;
  fleetName: string | null;
  onSent: () => Promise<void>;
}) {
  const { submissionId, vehicleId, kinds, replaceNin, replaceBank, needsAgreement } = target;
  const requestId = useRef(crypto.randomUUID());
  const uploads = useDocumentUploads();
  const generation = useRef(0);
  const context = JSON.stringify([driverId, submissionId, vehicleId ?? null]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uploadStatus, setUploadStatus] = useState("");
  function changed(event: FormEvent<HTMLFormElement>) {
    generation.current += 1;
    requestId.current = crypto.randomUUID();
    setError("");
    setUploadStatus("");
    if ((event.target as HTMLInputElement).type === "file")
      uploads.remove((event.target as HTMLInputElement).name);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const selectedGeneration = generation.current;
    const active = uploads.fence();
    const isCurrent = () => active() && selectedGeneration === generation.current;
    setBusy(true);
    setError("");
    try {
      const body = renewalDetails(target, {
        clientRequestId: requestId.current,
        agreementAccepted: form.get("agreement_accepted") === "on",
        agreementVersion: String(form.get("agreement_version")),
        value: (field) => String(form.get(field) ?? ""),
      });
      for (const kind of kinds) {
        const file = (formElement.elements.namedItem(kind) as HTMLInputElement).files?.[0];
        if (!(file instanceof File) || !file.size) throw new Error(missingFileMessage(kind));
        setUploadStatus(uploadingMessage(kind));
        body[`${kind}_file_id`] = await uploads.upload(kind, file, context, (id, progress) => {
          progress.onStatus = (message) => {
            if (isCurrent()) setUploadStatus(message);
          };
          return uploadDriverDocument(
            file,
            id,
            vehicleId ? "vehicle_evidence" : "driver_kyc",
            progress,
          );
        });
        if (!isCurrent()) return;
      }
      if (!isCurrent()) return;
      await onboardingResponseJson(
        await fetch(
          vehicleId
            ? `/api/driver/vehicles/${vehicleId}/documents`
            : "/api/driver/documents/person-payee",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
        ),
      );
      if (!isCurrent()) return;
      await onSent();
    } catch (e) {
      if (!isCurrent()) return;
      setError(e instanceof Error ? e.message : DOCUMENTS_SEND_FAILED);
    } finally {
      if (active()) setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} onChange={changed} className="mt-4 flex flex-col gap-4">
      {replaceNin ? (
        <div className="flex flex-col gap-4" data-feedback-private>
          <Field
            name="nin"
            label="NIN"
            inputMode="numeric"
            minLength={11}
            maxLength={11}
            required
            autoComplete="off"
          />
        </div>
      ) : null}
      {replaceBank ? (
        <div className="flex flex-col gap-4" data-feedback-private>
          <Field name="account_name" label="Bank account name" required />
          <Field
            name="account_number"
            label="Bank account number"
            inputMode="numeric"
            required
            autoComplete="off"
          />
          <BankPicker disabled={busy} />
          <p className="text-muted text-sm">
            If your bank is missing, contact Terrax Media to add it.
          </p>
        </div>
      ) : null}
      {fleetName && kinds.includes("registration") ? (
        <p className="text-sm">{fleetPapersText(fleetName)}</p>
      ) : null}
      {kinds.map((kind) => (
        <FilePicker
          key={kind}
          name={kind}
          label={labels[kind] ?? kind}
          reason={target.reasons[kind]}
          accept="application/pdf,image/jpeg,image/png,image/webp"
          required
          disabled={busy}
        />
      ))}
      {needsAgreement ? <DriverAgreement /> : null}
      {kinds.length ? (
        <p className="text-muted text-sm">
          {renewalFileHint(target)}
          {target.keepsOthers ? ` ${OTHER_DOCUMENTS_STAY}` : ""}
        </p>
      ) : null}
      <Button type="submit" disabled={busy}>
        {busy ? uploadStatus || "Sending…" : sendLabel(target)}
      </Button>
      <FormMessage>{error}</FormMessage>
    </form>
  );
}

/** What stands with one set of papers: nothing to do in one line, or each that needs a word. */
function DocumentStatus({
  papers,
  target,
}: {
  papers: PersonDocuments | VehicleDocuments;
  target: RenewalTarget | null;
}) {
  const line = documentsLine(papers);
  const notes = documentNotes(papers, target);
  if (line) return <p className="mt-3 text-sm">{line}</p>;
  if (!notes.length) return null;
  return (
    <ul className="mt-3 flex flex-col gap-2 text-sm">
      {notes.map((note) => (
        <li key={note.kind} className="flex justify-between gap-3">
          <span>{note.label}</span>
          <span className={note.problem ? "text-coral text-right" : "text-muted text-right"}>
            {note.text}
          </span>
        </li>
      ))}
    </ul>
  );
}

type Owner = {
  driverId: string;
  fleetName: string | null;
  vehicles: components["schemas"]["VehicleRead"][];
  /** Every car on the account, when the list above is only its first ones. */
  carCount: number;
  /** Suspended or not approved: Profile says why, and sending papers won't change it. */
  closed: boolean;
};

export function DocumentRenewals(owner: Owner) {
  return <OwnedDocumentRenewals key={owner.driverId} {...owner} />;
}

function OwnedDocumentRenewals({ driverId, fleetName, vehicles, carCount, closed }: Owner) {
  const router = useRouter();
  const [documents, setDocuments] = useState<DriverDocuments>();
  const [error, setError] = useState("");
  /** What was sent just now: a car's id, or "person". */
  const [sentFor, setSentFor] = useState<string>();
  const generation = useRef(0);
  const mounted = useRef(true);
  const loggedOut = useRef(false);
  async function refresh() {
    const selectedGeneration = generation.current;
    setError("");
    const data = await onboardingResponseJson<DriverDocuments>(
      await fetch("/api/driver/documents", { cache: "no-store" }),
    );
    if (!mounted.current || loggedOut.current || selectedGeneration !== generation.current) return;
    setDocuments(data);
  }
  useEffect(() => {
    mounted.current = true;
    let active = true;
    const selectedGeneration = generation.current;
    const logout = () => {
      loggedOut.current = true;
      generation.current += 1;
      setDocuments(undefined);
    };
    window.addEventListener("cardvert-driver-logout", logout);
    fetch("/api/driver/documents", { cache: "no-store" })
      .then(onboardingResponseJson<DriverDocuments>)
      .then((data) => {
        if (active && !loggedOut.current && selectedGeneration === generation.current)
          setDocuments(data);
      })
      .catch(() => {
        if (active && !loggedOut.current && selectedGeneration === generation.current)
          setError(DOCUMENTS_LOAD_FAILED);
      });
    return () => {
      active = false;
      mounted.current = false;
      generation.current += 1;
      window.removeEventListener("cardvert-driver-logout", logout);
    };
  }, [driverId]);
  const sent = async (what: string) => {
    const selectedGeneration = generation.current;
    await refresh();
    if (!mounted.current || loggedOut.current || selectedGeneration !== generation.current) return;
    setSentFor(what);
    router.refresh();
  };
  const person = documents?.person_payee;
  const cars = carsWithPapers(vehicles, documents?.vehicles ?? []);
  return (
    <div id="documents" className="flex scroll-mt-20 flex-col gap-4">
      <Panel className="p-5">
        <h2 className="font-display text-lg font-semibold">Your documents</h2>
        {error ? (
          <>
            <FormMessage className="mt-3">{error}</FormMessage>
            <Button
              variant="ghost"
              className="mt-3"
              onClick={() => refresh().catch(() => setError(DOCUMENTS_LOAD_FAILED))}
            >
              Try again
            </Button>
          </>
        ) : !person ? (
          <div role="status" aria-label="Loading your documents" className="mt-3">
            <Skeleton className="h-12" />
          </div>
        ) : (
          <PersonDocumentsPart
            person={person}
            driverId={driverId}
            fleetName={fleetName}
            closed={closed}
            sent={sentFor === "person"}
            onSent={() => sent("person")}
          />
        )}
      </Panel>
      <Panel className="p-5">
        <h2 className="font-display text-lg font-semibold">
          {cars.length > 1 ? "Your cars" : "Your car"}
        </h2>
        {cars.length === 0 ? <p className="text-muted mt-3 text-sm">{NO_CARS}</p> : null}
        {cars.map((car, index) => (
          <section
            key={car.id}
            aria-label={car.plate}
            className={index ? "border-edge/60 mt-5 border-t pt-5" : "mt-3"}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="font-medium">{car.plate}</h3>
                {car.description ? <p className="text-muted text-sm">{car.description}</p> : null}
              </div>
              {car.badge ? <StatusChip>{car.badge}</StatusChip> : null}
            </div>
            {person && car.papers ? (
              <CarPapers
                driverId={driverId}
                fleetName={fleetName}
                papers={car.papers}
                paused={closed ? null : vehiclePausedLine(person, car.papers, car.hasOther)}
                sent={sentFor === car.id}
                onSent={() => sent(car.id)}
              />
            ) : null}
          </section>
        ))}
        {carCount > cars.length ? (
          <p className="border-edge/60 text-muted mt-5 border-t pt-4 text-sm">
            Showing {cars.length} of {carCount} cars.
          </p>
        ) : null}
      </Panel>
    </div>
  );
}

function PersonDocumentsPart({
  person,
  driverId,
  fleetName,
  closed,
  sent,
  onSent,
}: {
  person: PersonDocuments;
  driverId: string;
  fleetName: string | null;
  closed: boolean;
  sent: boolean;
  onSent: () => Promise<void>;
}) {
  const target = personRenewal(person);
  const bankLine = bankStatus(person, fleetName);
  const bankAsk = bankProblem(person);
  const paused = closed ? null : personPausedLine(person);
  return (
    <>
      {bankAsk ? <p className="text-coral mt-3 text-sm">{bankAsk}</p> : null}
      <DocumentStatus papers={person} target={target} />
      {bankLine ? <p className="mt-3 text-sm">{bankLine}</p> : null}
      {sent ? <Done className="mt-3">{DOCUMENTS_SENT}</Done> : null}
      {paused ? <p className="text-muted mt-3 text-sm">{paused}</p> : null}
      {person.purged_at ? (
        <p className="mt-3 text-sm">
          Your previous documents and saved details have been removed. Send a new set for Terrax
          Media to review.
        </p>
      ) : null}
      {person.replace_nin && !person.purged_at ? (
        <p className="text-coral mt-3 text-sm">
          Identity details did not match. Enter your corrected NIN.
        </p>
      ) : null}
      {target ? (
        <RenewalForm
          key={`${driverId}:${target.submissionId}`}
          driverId={driverId}
          target={target}
          fleetName={fleetName}
          onSent={onSent}
        />
      ) : null}
    </>
  );
}

function CarPapers({
  driverId,
  fleetName,
  papers,
  paused,
  sent,
  onSent,
}: {
  driverId: string;
  fleetName: string | null;
  papers: VehicleDocuments;
  paused: string | null;
  sent: boolean;
  onSent: () => Promise<void>;
}) {
  const target = vehicleRenewal(papers);
  const approval = vehicleApprovalLine(papers);
  return (
    <>
      <DocumentStatus papers={papers} target={target} />
      {approval ? <p className="mt-3 text-sm">{approval}</p> : null}
      {sent ? <Done className="mt-3">{DOCUMENTS_SENT}</Done> : null}
      {paused ? <p className="text-muted mt-3 text-sm">{paused}</p> : null}
      {target ? (
        <RenewalForm
          key={`${driverId}:${target.vehicleId}:${target.submissionId}`}
          driverId={driverId}
          target={target}
          fleetName={fleetName}
          onSent={onSent}
        />
      ) : null}
    </>
  );
}
