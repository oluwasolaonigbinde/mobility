"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FilePicker } from "@/components/ui/file-picker";
import { FormMessage } from "@/components/ui/form-message";
import { fleetPapersText, problemAfterChange } from "@/lib/apply/application-rules";
import { acceptedCarYear, CAR_YEAR_MESSAGE, MIN_CAR_YEAR } from "@/lib/apply/car-year";
import { isPlateProblem, PLATE_NEEDED, SOMETHING_WENT_WRONG } from "@/lib/files/document-upload";
import { onboardingResponseJson, uploadOnboardingFile } from "@/lib/files/onboarding-upload";
import { CarChooser } from "./car-chooser";
import { useUploadStates } from "./upload-states";
import { useDocumentUploads } from "@/lib/files/use-document-uploads";
import type { ApplicationCar } from "./application-journey";

const FILES = ["registration", "insurance", "photo"] as const;
/** The part of the form a message belongs to; `send` is the answer to sending it all. */
type Problem = { part: "car" | "plate" | "year" | "files" | "send"; message: string };
/** The part each field belongs to; the optional ones have none of their own. */
const PARTS: Record<string, Problem["part"]> = {
  vehicle_id: "car",
  plate_number: "plate",
  year: "year",
  registration: "files",
  insurance: "files",
  vehicle_photo: "files",
};

/** `onSent` runs once the server has the car; the journey then shows the next step. */
export function VehicleForm({
  accessToken,
  cars,
  fleetName,
  onSent,
}: {
  accessToken: string;
  cars: ApplicationCar[];
  fleetName: string | null;
  onSent: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const uploads = useUploadStates(FILES);
  const submissionRequestId = useRef(crypto.randomUUID());
  const fileUploads = useDocumentUploads();
  const generation = useRef(0);

  function changed(part: Problem["part"] = "send") {
    generation.current += 1;
    submissionRequestId.current = crypto.randomUUID();
    setProblem((current) => problemAfterChange(current, part));
  }

  function fieldChanged(event: FormEvent<HTMLFormElement>) {
    const input = event.target as HTMLInputElement;
    if (input.name === "vehicle_id") {
      fileUploads.clear();
      uploads.reset();
      // The plate we already have, still open to correction; a different car starts empty.
      const plate = input.form?.elements.namedItem("plate_number") as HTMLInputElement;
      plate.value = cars.find((car) => car.vehicle_id === input.value)?.plate_number ?? "";
      changed("plate");
    }
    changed(PARTS[input.name]);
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
    if (cars.length && !form.has("vehicle_id"))
      return refuse(
        "car",
        "Choose the car you are updating.",
        formElement.querySelector<HTMLInputElement>("[name=vehicle_id]"),
      );
    if (!String(form.get("plate_number") ?? "").trim())
      return refuse("plate", PLATE_NEEDED, input("plate_number"));
    const year = acceptedCarYear(String(form.get("year") ?? ""));
    if (year === null) return refuse("year", CAR_YEAR_MESSAGE, input("year"));
    const registration = input("registration").files?.[0];
    const insurance = input("insurance").files?.[0];
    const photo = input("vehicle_photo").files?.[0];
    if (!registration || !insurance || !photo)
      return refuse(
        "files",
        "Add all three files: the registration papers, the insurance certificate and a photo of the car.",
        input(!registration ? "registration" : !insurance ? "insurance" : "vehicle_photo"),
      );
    setPending(true);
    const track = uploads.tracker(isCurrent);
    try {
      const context = JSON.stringify([accessToken, String(form.get("vehicle_id") ?? "")]);
      const [registrationId, insuranceId, photoId] = await Promise.all([
        track(
          "registration",
          fileUploads.upload("registration", registration, context, (id, progress) => {
            progress.onStatus = uploads.onStatus("registration", isCurrent);
            return uploadOnboardingFile(
              accessToken,
              registration,
              id,
              "vehicle_evidence",
              progress,
            );
          }),
        ),
        track(
          "insurance",
          fileUploads.upload("insurance", insurance, context, (id, progress) => {
            progress.onStatus = uploads.onStatus("insurance", isCurrent);
            return uploadOnboardingFile(accessToken, insurance, id, "vehicle_evidence", progress);
          }),
        ),
        track(
          "photo",
          fileUploads.upload("photo", photo, context, (id, progress) => {
            progress.onStatus = uploads.onStatus("photo", isCurrent);
            return uploadOnboardingFile(accessToken, photo, id, "vehicle_evidence", progress);
          }),
        ),
      ]);
      if (!isCurrent()) return;
      const response = await fetch("/api/apply/onboarding/vehicle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          application_access_token: accessToken,
          client_request_id: submissionRequestId.current,
          vehicle_id: String(form.get("vehicle_id") ?? "").trim() || null,
          plate_number: String(form.get("plate_number") ?? ""),
          plate_country_code: String(form.get("plate_country_code") ?? "").toUpperCase(),
          vehicle_type: "car",
          make: String(form.get("make") ?? "").trim() || null,
          model: String(form.get("model") ?? "").trim() || null,
          year,
          color: String(form.get("color") ?? "").trim() || null,
          registration_file_id: registrationId,
          insurance_file_id: insuranceId,
          vehicle_photo_file_id: photoId,
        }),
      });
      await onboardingResponseJson(response);
      if (!isCurrent()) return;
      fileUploads.clear();
      onSent();
    } catch (caught) {
      if (!isCurrent()) return;
      const message = caught instanceof Error ? caught.message : SOMETHING_WENT_WRONG;
      if (isPlateProblem(message)) refuse("plate", message, input("plate_number"));
      else setProblem({ part: "send", message });
    } finally {
      if (fileUploads.alive()) {
        if (!isCurrent()) uploads.clearUploading();
        setPending(false);
      }
    }
  }

  const problemWith = (part: Problem["part"]) =>
    problem?.part === part ? problem.message : undefined;
  return (
    <>
      <h2 className="sr-only">Your car</h2>
      {cars.length ? (
        <p className="text-muted mb-5 text-sm">
          If you change your car or its papers, we check it again before you can drive.
        </p>
      ) : null}
      <form onSubmit={submit} onChange={fieldChanged} className="grid grid-cols-1 gap-5" noValidate>
        <CarChooser cars={cars} error={problemWith("car")} />
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <Field
            label="Plate number"
            name="plate_number"
            defaultValue={cars.length === 1 ? cars[0]!.plate_number : undefined}
            required
            error={problemWith("plate")}
          />
          <input type="hidden" name="plate_country_code" value="NG" />
          <Field
            label={`Year (${MIN_CAR_YEAR} or newer)`}
            name="year"
            type="number"
            min={MIN_CAR_YEAR}
            required
            error={problemWith("year")}
          />
          <Field label="Make (optional)" name="make" />
          <Field label="Model (optional)" name="model" />
          <Field label="Colour (optional)" name="color" />
        </div>
        {fleetName ? <p className="text-ink text-sm">{fleetPapersText(fleetName)}</p> : null}
        <FilePicker
          label="Registration papers"
          name="registration"
          accept="application/pdf,image/jpeg,image/png,image/webp"
          required
          state={uploads.states.registration}
          onFile={() => fileChanged("registration")}
        />
        <FilePicker
          label="Insurance certificate"
          name="insurance"
          accept="application/pdf,image/jpeg,image/png,image/webp"
          required
          state={uploads.states.insurance}
          onFile={() => fileChanged("insurance")}
        />
        <FilePicker
          label="Photo of the car"
          name="vehicle_photo"
          accept="image/jpeg,image/png,image/webp"
          required
          state={uploads.states.photo}
          onFile={() => fileChanged("photo")}
        />
        <FormMessage>{problemWith("files") ?? problemWith("send")}</FormMessage>
        <Button type="submit" disabled={pending}>
          {pending ? "Sending…" : "Send my car"}
        </Button>
      </form>
    </>
  );
}
