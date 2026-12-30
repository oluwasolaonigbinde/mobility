"use client";

import { DriverAgreement } from "@/components/driver/driver-agreement";
import {
  ApplicationBankDetails,
  bankField,
  checkedBankDetails,
} from "@/components/driver/application-bank-details";
import { useCallback, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FilePicker } from "@/components/ui/file-picker";
import { FormMessage } from "@/components/ui/form-message";
import { PasswordField } from "@/components/ui/password-field";
import { onboardingResponseJson, uploadOnboardingFile } from "@/lib/files/onboarding-upload";
import { idFilesNeeded, ninProblem, problemAfterChange } from "@/lib/apply/application-rules";
import { detailsStep, type DetailsToSend } from "@/lib/apply/continuation";
import { useUploadStates } from "./upload-states";
import { useDocumentUploads } from "@/lib/files/use-document-uploads";

const FILES = ["driver_license", "driver_photo"] as const;
const PICKERS = {
  driver_license: {
    label: "Driving licence",
    accept: "application/pdf,image/jpeg,image/png,image/webp",
  },
  driver_photo: { label: "Photo of you", accept: "image/jpeg,image/png,image/webp" },
};
/** The part of the form a message belongs to; `send` is the answer to sending it all. */
type Problem = { part: "nin" | "bank" | "files" | "agreement" | "send"; message: string };

/** The part each field belongs to; the bank's are all the others. */
const PARTS: Record<string, Problem["part"]> = {
  nin: "nin",
  driver_license: "files",
  driver_photo: "files",
  agreement_accepted: "agreement",
};

/**
 * A fleet's driver is asked for no bank details: the fleet is paid for their jobs.
 * When staff asked for changes, only the parts in `toSend` are asked for.
 * `onSent` runs once the server has the details; the journey then shows the next step.
 */
export function PersonPayeeForm({
  accessToken,
  fleetName,
  toSend,
  onSent,
}: {
  accessToken: string;
  fleetName: string | null;
  toSend: DetailsToSend | null;
  onSent: () => void;
}) {
  const { asked, ...copy } = detailsStep(fleetName, toSend);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const uploads = useUploadStates(FILES);
  const submissionRequestId = useRef(crypto.randomUUID());
  const fileUploads = useDocumentUploads();
  const generation = useRef(0);

  const clear = useCallback(
    (part: Problem["part"]) => setProblem((current) => problemAfterChange(current, part)),
    [],
  );
  const bankChanged = useCallback(() => clear("bank"), [clear]);

  function changed(part: Problem["part"]) {
    generation.current += 1;
    submissionRequestId.current = crypto.randomUUID();
    clear(part);
  }

  function fileChanged(key: (typeof FILES)[number]) {
    fileUploads.remove(key);
    uploads.set(key, "idle");
    changed("files");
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
    if (asked.nin && wrongNin) return refuse("nin", wrongNin, input("nin"));
    let bank = {};
    try {
      if (asked.bank) bank = checkedBankDetails(form);
    } catch (caught) {
      return refuse("bank", (caught as Error).message, bankField(formElement));
    }
    const files = asked.documents.map((kind) => ({ kind, file: input(kind).files?.[0] }));
    const missing = files.find(({ file }) => !file);
    if (missing) return refuse("files", idFilesNeeded(asked.documents), input(missing.kind));
    if (asked.agreement && form.get("agreement_accepted") !== "on")
      return refuse(
        "agreement",
        "Read and agree to the driver agreement.",
        input("agreement_accepted"),
      );
    setPending(true);
    const track = uploads.tracker(isCurrent);
    try {
      const fileIds = await Promise.all(
        files.map(async ({ kind, file }) => [
          `${kind}_file_id`,
          await track(
            kind,
            fileUploads.upload(kind, file!, accessToken, (id, progress) => {
              progress.onStatus = uploads.onStatus(kind, isCurrent);
              return uploadOnboardingFile(accessToken, file!, id, "driver_kyc", progress);
            }),
          ),
        ]),
      );
      if (!isCurrent()) return;
      const response = await fetch("/api/apply/onboarding/person-payee", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          application_access_token: accessToken,
          client_request_id: submissionRequestId.current,
          ...(asked.nin ? { nin } : {}),
          ...Object.fromEntries(fileIds),
          ...(asked.agreement
            ? {
                agreement_version: String(form.get("agreement_version")),
                agreement_accepted: true,
              }
            : {}),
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
      <form
        onSubmit={submit}
        onChange={(event) => changed(PARTS[event.target.name] ?? "bank")}
        className="grid grid-cols-1 gap-5"
        noValidate
      >
        {asked.nin ? (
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
        ) : null}
        {asked.bank ? (
          <ApplicationBankDetails accessToken={accessToken} onChanged={bankChanged} />
        ) : null}
        {said("bank")}
        {asked.documents.length ? (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
            {asked.documents.map((kind) => (
              <FilePicker
                key={kind}
                {...PICKERS[kind]}
                name={kind}
                required
                state={uploads.states[kind]}
                onFile={() => fileChanged(kind)}
              />
            ))}
          </div>
        ) : null}
        {said("files")}
        {asked.agreement ? <DriverAgreement /> : null}
        {said("agreement")}
        {said("send")}
        <Button type="submit" disabled={pending}>
          {pending ? "Sending…" : "Send my details"}
        </Button>
      </form>
    </>
  );
}
