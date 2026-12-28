"use client";

import { DriverAgreement } from "@/components/driver/driver-agreement";
import {
  ApplicationBankDetails,
  bankField,
  checkedBankDetails,
} from "@/components/driver/application-bank-details";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FilePicker } from "@/components/ui/file-picker";
import { FormMessage } from "@/components/ui/form-message";
import { PasswordField } from "@/components/ui/password-field";
import { onboardingResponseJson, uploadOnboardingFile } from "@/lib/files/onboarding-upload";
import { ninProblem } from "@/lib/apply/application-rules";
import { detailsCopy } from "@/lib/apply/continuation";
import { useUploadStates } from "./upload-states";
import { useDocumentUploads } from "@/lib/files/use-document-uploads";

const FILES = ["license", "photo"] as const;
/** The part of the form a message belongs to; `send` is the answer to sending it all. */
type Problem = { part: "nin" | "bank" | "files" | "agreement" | "send"; message: string };

/**
 * A fleet's driver is asked for no bank details: the fleet is paid for their jobs.
 * `onSent` runs once the server has the details; the journey then shows the next step.
 */
export function PersonPayeeForm({
  accessToken,
  fleetName,
  onSent,
}: {
  accessToken: string;
  fleetName: string | null;
  onSent: () => void;
}) {
  const copy = detailsCopy(fleetName);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const uploads = useUploadStates(FILES);
  const submissionRequestId = useRef(crypto.randomUUID());
  const fileUploads = useDocumentUploads();
  const generation = useRef(0);

  function changed() {
    generation.current += 1;
    submissionRequestId.current = crypto.randomUUID();
  }

  function fileChanged(key: (typeof FILES)[number]) {
    fileUploads.remove(key);
    uploads.set(key, "idle");
    changed();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const selectedGeneration = generation.current;
    const active = fileUploads.fence();
    const isCurrent = () => active() && selectedGeneration === generation.current;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const input = (name: string) => formElement.elements.namedItem(name) as HTMLInputElement;
    // Checked from the top down; the first thing wrong says so beside itself and takes the focus.
    const refuse = (part: Problem["part"], message: string, field: HTMLElement | null) => {
      setProblem({ part, message });
      field?.focus();
    };
    setProblem(undefined);
    const nin = String(form.get("nin") ?? "");
    const wrongNin = ninProblem(nin);
    if (wrongNin) return refuse("nin", wrongNin, input("nin"));
    let bank = {};
    try {
      if (!fleetName) bank = checkedBankDetails(form);
    } catch (caught) {
      return refuse("bank", (caught as Error).message, bankField(formElement));
    }
    const license = input("driver_license").files?.[0];
    const photo = input("driver_photo").files?.[0];
    if (!license || !photo)
      return refuse(
        "files",
        "Add your driving licence and a photo of you.",
        input(license ? "driver_photo" : "driver_license"),
      );
    if (form.get("agreement_accepted") !== "on")
      return refuse(
        "agreement",
        "Read and agree to the driver agreement.",
        input("agreement_accepted"),
      );
    setPending(true);
    const track = uploads.tracker(isCurrent);
    try {
      const [licenseId, photoId] = await Promise.all([
        track(
          "license",
          fileUploads.upload("license", license, accessToken, (id, progress) => {
            progress.onStatus = uploads.onStatus("license", isCurrent);
            return uploadOnboardingFile(accessToken, license, id, "driver_kyc", progress);
          }),
        ),
        track(
          "photo",
          fileUploads.upload("photo", photo, accessToken, (id, progress) => {
            progress.onStatus = uploads.onStatus("photo", isCurrent);
            return uploadOnboardingFile(accessToken, photo, id, "driver_kyc", progress);
          }),
        ),
      ]);
      if (!isCurrent()) return;
      const response = await fetch("/api/apply/onboarding/person-payee", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          application_access_token: accessToken,
          client_request_id: submissionRequestId.current,
          nin,
          driver_license_file_id: licenseId,
          driver_photo_file_id: photoId,
          agreement_version: String(form.get("agreement_version")),
          agreement_accepted: form.get("agreement_accepted") === "on",
          ...bank,
        }),
      });
      await onboardingResponseJson(response);
      if (!isCurrent()) return;
      fileUploads.clear();
      onSent();
    } catch (caught) {
      if (!isCurrent()) return;
      setProblem({
        part: "send",
        message: caught instanceof Error ? caught.message : "Something went wrong. Try again.",
      });
    } finally {
      if (fileUploads.alive()) {
        if (!isCurrent()) uploads.clearUploading();
        setPending(false);
      }
    }
  }

  const said = (part: Problem["part"]) =>
    problem?.part === part ? <FormMessage>{problem.message}</FormMessage> : null;
  return (
    <>
      <h2 className="sr-only">{copy.title}</h2>
      <p className="text-muted mb-5 text-sm">{copy.intro}</p>
      <form onSubmit={submit} onChange={changed} className="grid grid-cols-1 gap-5" noValidate>
        <div data-feedback-private>
          <PasswordField
            label="NIN (11 digits)"
            secret="NIN"
            name="nin"
            inputMode="numeric"
            // Not a password: the browser must not offer to save it.
            autoComplete="off"
            minLength={11}
            maxLength={11}
            required
            error={problem?.part === "nin" ? problem.message : undefined}
          />
        </div>
        {fleetName ? null : <ApplicationBankDetails accessToken={accessToken} />}
        {said("bank")}
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <FilePicker
            label="Driving licence"
            name="driver_license"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            required
            state={uploads.states.license}
            onFile={() => fileChanged("license")}
          />
          <FilePicker
            label="Photo of you"
            name="driver_photo"
            accept="image/jpeg,image/png,image/webp"
            required
            state={uploads.states.photo}
            onFile={() => fileChanged("photo")}
          />
        </div>
        {said("files")}
        <DriverAgreement />
        {said("agreement")}
        {said("send")}
        <Button type="submit" disabled={pending}>
          {pending ? "Sending…" : "Send my details"}
        </Button>
      </form>
    </>
  );
}
