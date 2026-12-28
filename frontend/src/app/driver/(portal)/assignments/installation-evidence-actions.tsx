"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button, buttonClass } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { FilePicker, type FilePickerState } from "@/components/ui/file-picker";
import { FormMessage } from "@/components/ui/form-message";
import { installationViewLabel } from "@/lib/assignments/installation-views";
import {
  INSTALLATION_PHOTOS_NOT_SENT,
  INSTALLATION_PHOTOS_SENT,
  designChoices,
  missingPhotosMessage,
  WHICH_DESIGN,
  WHICH_DESIGN_MISSING,
  type DriverAssignment,
  type PhotoTask,
} from "@/lib/driver/assignments";
import type { DriverAction } from "@/lib/driver/campaign-journey";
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

/** Weekly installation photos for staff approval, then the way to the job's trip. */
export function InstallationEvidenceActions({
  a,
  requiredViews,
  task,
  drive,
}: {
  /** Sent to the browser, so never the whole job: its offer terms are private. */
  a: Pick<DriverAssignment, "id" | "car_design" | "new_design">;
  requiredViews: string[];
  /** Null while no photos are asked for; the answer to the last set still shows. */
  task: PhotoTask | null;
  drive: DriverAction | null;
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

  const [opened, setOpened] = useState(false);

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
        setOpened(false);
        router.refresh();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : INSTALLATION_PHOTOS_NOT_SENT);
      }
    });
  }

  if (!task && !error && !done && !drive) return null;
  const formOpen = task && (!task.afterFitting || opened);
  return (
    <div className="mt-4 flex flex-col gap-3">
      {task && !formOpen ? (
        <Button type="button" variant="ghost" onClick={() => setOpened(true)} className="w-full">
          Send photos after the fitting
        </Button>
      ) : task ? (
        <section
          aria-labelledby={`installation-photos-${a.id}`}
          className="border-edge border-t pt-4"
        >
          <h4 id={`installation-photos-${a.id}`} className="text-sm font-semibold">
            Installation photos
          </h4>
          <p className="mt-1 text-sm leading-6">{task.line}</p>
          <div className="mt-3 flex flex-col gap-4">
            <div className="divide-edge/60 divide-y">
              {requiredViews.map((view) => (
                <div key={`${view}-${sent}`} className="py-3">
                  <FilePicker
                    plain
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
                </div>
              ))}
            </div>
            {choices.length ? (
              <fieldset disabled={pending}>
                <legend className="text-sm font-medium">{WHICH_DESIGN}</legend>
                <div className="mt-1 grid text-sm">
                  {choices.map(({ id, label }) => (
                    <label key={id} className="flex min-h-11 items-center gap-2">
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

      <FormMessage>{error}</FormMessage>
      {done ? <Done>{done}</Done> : null}
      {drive ? (
        <Link
          href={drive.href}
          // One main button: an open photo form comes before the next trip.
          className={buttonClass(formOpen ? "ghost" : "primary", "w-full")}
        >
          {drive.label}
        </Link>
      ) : null}
    </div>
  );
}
