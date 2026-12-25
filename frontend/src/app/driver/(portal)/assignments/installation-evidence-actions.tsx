"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FilePicker, type FilePickerState } from "@/components/ui/file-picker";
import { installationViewLabel } from "@/lib/assignments/installation-views";
import {
  INSTALLATION_PHOTOS_NOT_SENT,
  INSTALLATION_PHOTOS_SENT,
  designChoices,
  installationPhotoTask,
  missingPhotosMessage,
  WHICH_DESIGN,
  WHICH_DESIGN_MISSING,
  type DriverAssignment,
} from "@/lib/driver/assignments";
import { postJson, uploadInstallationImage } from "@/lib/files/installation-evidence-upload";

const PHOTO_TYPES = "image/png,image/jpeg,image/webp";

function deviceId(): string {
  const key = "cardvert-installation-device-id";
  const existing = window.localStorage.getItem(key);
  if (existing) return existing;
  const created = crypto.randomUUID();
  window.localStorage.setItem(key, created);
  return created;
}

/** Weekly installation photos for staff approval. */
export function InstallationEvidenceActions({
  a,
  requiredViews,
  latestEvidenceStatus,
  rejectionReason,
  approvedUntil,
}: {
  /** Sent to the browser, so never the whole job: its offer terms are private. */
  a: Pick<DriverAssignment, "id" | "status" | "car_design" | "new_design">;
  requiredViews: string[];
  latestEvidenceStatus?: string;
  rejectionReason?: string;
  approvedUntil?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [files, setFiles] = useState<Record<string, File>>({});
  const [fileStates, setFileStates] = useState<Record<string, FilePickerState>>({});

  // Counts the photo sets sent: each new one starts with empty pickers.
  const [sent, setSent] = useState(0);
  const [design, setDesign] = useState<string>();
  const choices = designChoices(a);
  const answer = choices.find((choice) => choice.id === design)?.id;

  const [now] = useState(() => Date.now());

  const { maySubmit, showUpload, prompt } = installationPhotoTask({
    status: a.status,
    latestEvidenceStatus,
    approvedUntil,
    newDesign: Boolean(a.new_design),
    now,
  });

  function submitEvidence() {
    setError(undefined);
    setDone(undefined);
    startTransition(async () => {
      try {
        const missing = missingPhotosMessage(requiredViews, (view) => Boolean(files[view]));
        if (missing) throw new Error(missing);
        if (choices.length && !answer) throw new Error(WHICH_DESIGN_MISSING);
        const photos = [];
        for (const view of requiredViews) {
          setFileStates((current) => ({ ...current, [view]: "uploading" }));
          try {
            photos.push({
              view,
              stored_file_id: await uploadInstallationImage(files[view]!, {
                onStatus: () => setFileStates((current) => ({ ...current, [view]: "checking" })),
              }),
            });
          } catch (caught) {
            setFileStates((current) => ({ ...current, [view]: "failed" }));
            throw caught;
          }
          setFileStates((current) => ({ ...current, [view]: "uploaded" }));
        }
        await postJson(`/api/driver/assignments/${a.id}/installation-evidence`, {
          client_request_id: crypto.randomUUID(),
          device_id: deviceId(),
          captured_at: new Date().toISOString(),
          creative_id: answer,
          photos,
          metadata: { capture_surface: "driver_pwa" },
        });
        setDone(INSTALLATION_PHOTOS_SENT);
        setDesign(undefined);
        setFiles({});
        setFileStates({});
        setSent((count) => count + 1);

        router.refresh();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : INSTALLATION_PHOTOS_NOT_SENT);
      }
    });
  }

  if (!maySubmit) return null;
  return (
    <div className="mt-4 flex flex-col gap-3">
      {showUpload ? (
        <section
          aria-labelledby={`installation-photos-${a.id}`}
          className="border-edge bg-raised rounded-lg border p-3"
        >
          <h4 id={`installation-photos-${a.id}`} className="text-sm font-semibold">
            Installation photos
          </h4>
          {latestEvidenceStatus === "rejected" && rejectionReason?.trim() ? (
            <p className="mt-2 text-sm leading-5">{rejectionReason}</p>
          ) : null}
          <p className="text-muted mt-1 text-sm leading-5">{prompt}</p>
          <div className="mt-3 flex flex-col gap-3">
            {requiredViews.map((view) => (
              <FilePicker
                key={`${view}-${sent}`}
                label={installationViewLabel(view)}
                accept={PHOTO_TYPES}
                capture="environment"
                disabled={pending}
                state={fileStates[view] ?? "idle"}
                onFile={(file) => {
                  setFiles((current) => {
                    const next = { ...current };
                    if (file) next[view] = file;
                    else delete next[view];
                    return next;
                  });
                  setFileStates((current) => ({ ...current, [view]: "idle" }));
                }}
              />
            ))}
            {choices.length ? (
              <fieldset className="border-edge rounded-lg border p-4" disabled={pending}>
                <legend className="px-1 text-sm">{WHICH_DESIGN}</legend>
                <div className="grid gap-3 text-sm">
                  {choices.map(({ id, label }) => (
                    <label key={id} className="flex items-center gap-2">
                      <input
                        type="radio"
                        name={`design-${a.id}`}
                        checked={answer === id}
                        onChange={() => setDesign(id)}
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
            <Button
              type="button"
              disabled={pending}
              onClick={submitEvidence}
              className="h-11 w-full"
            >
              {pending ? "Sending…" : "Send installation photos"}
            </Button>
          </div>
        </section>
      ) : null}

      <div aria-live="polite">
        {error ? (
          <p role="alert" className="text-coral text-sm">
            {error}
          </p>
        ) : null}
        {done ? <p className="text-green text-sm">✓ {done}</p> : null}
      </div>
    </div>
  );
}
