import { useEffect, useRef, useState } from "react";
import type { TextInputInstance } from "react-native";
import { fleetPapersText, problemAfterChange } from "@web/lib/apply/application-rules";
import { acceptedCarYear, CAR_YEAR_MESSAGE, MIN_CAR_YEAR } from "@web/lib/apply/car-year";
import {
  createDocumentUploads,
  isPlateProblem,
  PLATE_NEEDED,
  SOMETHING_WENT_WRONG,
} from "@web/lib/files/document-upload";
import { sendVehicle, type ApplicationCar } from "../../apply/apply-data";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { FilePicker } from "../../components/FilePicker";
import { RadioChoice } from "../../components/RadioChoice";
import { AppText } from "../../components/Text";
import { expoRandom } from "../../platform/expo";
import { DOCUMENT_PICKER_TYPES, PHOTO_PICKER_TYPES, photoFileBody, sha256File, storageFetch } from "../../platform/files";
import { uploadOnboardingDocument, type PickedDocument } from "../../profile/document-upload";
import { useApiClients } from "../../runtime/hooks";
import { useShowPart } from "../Screen";
import { useFormFiles } from "./form-files";
import { PartMessage } from "./PartMessage";
import { useUploadStates } from "./upload-states";

const FILES = ["registration", "insurance", "photo"] as const;
type FileKey = (typeof FILES)[number];
/** The part of the form a message belongs to; `send` is the answer to sending it all. */
type Problem = { part: "car" | "plate" | "year" | "files" | "send"; message: string };
/** The parts with a message of their own; the optional ones have none. */
const PARTS: Record<string, Problem["part"]> = { plate_number: "plate", year: "year" };
const EMPTY = { plate_number: "", year: "", make: "", model: "", color: "" };

/**
 * The website's `app/apply/vehicle-form.tsx`: which car (when the applicant has some),
 * its details and three files, sent with the application token. Choosing another car
 * drops the uploads made for the last one, as on the website; a camera photo already
 * deleted after its upload is then chosen again. `onSent` runs once the server has the
 * car; the journey then shows the next step.
 */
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
  const { publicApi } = useApiClients();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const showPart = useShowPart();
  const plateField = useRef<TextInputInstance>(null);
  const yearField = useRef<TextInputInstance>(null);
  // The plate of a car we already have, still open to correction.
  const plateOf = (id: string | undefined) => cars.find((car) => car.vehicle_id === id)?.plate_number ?? "";
  const [details, setDetails] = useState({
    ...EMPTY,
    plate_number: cars.length === 1 ? cars[0]!.plate_number : "",
  });
  // undefined: no car chosen yet; "": "A different car".
  const [vehicleId, setVehicleId] = useState<string | undefined>(
    cars.length === 1 ? cars[0]!.vehicle_id : undefined,
  );
  const uploads = useUploadStates(FILES);
  const submissionRequestId = useRef(expoRandom.randomUUID());
  const [fileUploads] = useState(() => createDocumentUploads<PickedDocument>(expoRandom.randomUUID));
  const generation = useRef(0);
  const chosen = useFormFiles<FileKey>();
  useEffect(() => {
    fileUploads.activate();
    return () => fileUploads.deactivate();
  }, [fileUploads]);

  function changed(part: Problem["part"] = "send") {
    generation.current += 1;
    submissionRequestId.current = expoRandom.randomUUID();
    setProblem((current) => problemAfterChange(current, part));
  }
  function fileChanged(key: FileKey, document: PickedDocument | undefined) {
    fileUploads.remove(key);
    uploads.set(key, "idle");
    chosen.set(key, document);
    changed("files");
  }
  const set = (name: keyof typeof EMPTY) => (value: string) => {
    changed(PARTS[name]);
    setDetails((current) => ({ ...current, [name]: value }));
  };

  async function submit() {
    if (pending) return;
    const selectedGeneration = generation.current;
    const active = fileUploads.fence();
    const isCurrent = () => active() && selectedGeneration === generation.current;
    // Checked from the top down, as on the website; the first thing wrong says so beside itself.
    const refuseField = (part: "plate" | "year", message: string) => {
      const field = part === "plate" ? plateField.current : yearField.current;
      setProblem({ part, message });
      showPart(field);
      field?.focus();
    };
    setProblem(undefined);
    if (cars.length && vehicleId === undefined)
      return setProblem({ part: "car", message: "Choose the car you are updating." });
    if (!details.plate_number.trim()) return refuseField("plate", PLATE_NEEDED);
    const year = acceptedCarYear(details.year);
    if (year === null) return refuseField("year", CAR_YEAR_MESSAGE);
    const { registration, insurance, photo } = chosen.files;
    if (!registration || !insurance || !photo)
      return setProblem({
        part: "files",
        message: "Add all three files: the registration papers, the insurance certificate and a photo of the car.",
      });
    setPending(true);
    const track = uploads.tracker(isCurrent);
    const deps = { api: publicApi, storageFetch, fileBody: photoFileBody, sha256: sha256File };
    await chosen.sending(async () => {
      try {
        const context = JSON.stringify([accessToken, vehicleId ?? ""]);
        const send = (key: FileKey, file: PickedDocument) =>
          track(
            key,
            fileUploads.upload(key, file, context, (id, progress) => {
              progress.onStatus = uploads.onStatus(key, isCurrent);
              return uploadOnboardingDocument(accessToken, file, id, "vehicle_evidence", progress, deps);
            }),
          );
        const [registrationId, insuranceId, photoId] = await Promise.all([
          send("registration", registration),
          send("insurance", insurance),
          send("photo", photo),
        ]);
        if (!isCurrent()) return;
        chosen.discardUploaded();
        await sendVehicle(publicApi, {
          application_access_token: accessToken,
          client_request_id: submissionRequestId.current,
          vehicle_id: (vehicleId ?? "").trim() || null,
          plate_number: details.plate_number,
          plate_country_code: "NG",
          vehicle_type: "car",
          make: details.make.trim() || null,
          model: details.model.trim() || null,
          year,
          color: details.color.trim() || null,
          registration_file_id: registrationId,
          insurance_file_id: insuranceId,
          vehicle_photo_file_id: photoId,
        });
        if (!isCurrent()) return;
        chosen.clear();
        fileUploads.clear();
        onSent();
      } catch (caught) {
        if (!isCurrent()) return;
        const message = caught instanceof Error ? caught.message : SOMETHING_WENT_WRONG;
        if (isPlateProblem(message)) refuseField("plate", message);
        else setProblem({ part: "send", message });
      } finally {
        if (fileUploads.alive()) {
          if (!isCurrent()) uploads.clearUploading();
          setPending(false);
        }
      }
    });
  }

  const said = (part: Problem["part"]) => (problem?.part === part ? <PartMessage problem={problem} /> : null);
  const fieldError = (part: "plate" | "year") => (problem?.part === part ? problem.message : undefined);
  return (
    <>
      {cars.length ? (
        <AppText variant="muted">
          If you change your car or its papers, we check it again before you can drive.
        </AppText>
      ) : null}
      <CarChooser
        cars={cars}
        value={vehicleId}
        onChange={(id) => {
          // A radio that is already chosen sends no change, as in the browser.
          if (id === vehicleId) return;
          fileUploads.clear();
          uploads.reset();
          chosen.dropDiscarded();
          // The plate comes with the car.
          changed("car");
          changed("plate");
          setVehicleId(id);
          setDetails((current) => ({ ...current, plate_number: plateOf(id) }));
        }}
      />
      {said("car")}
      <Field
        ref={plateField}
        label="Plate number"
        value={details.plate_number}
        onChangeText={set("plate_number")}
        autoCapitalize="characters"
        autoCorrect={false}
        error={fieldError("plate")}
      />
      <Field
        ref={yearField}
        label={`Year (${MIN_CAR_YEAR} or newer)`}
        value={details.year}
        onChangeText={set("year")}
        keyboardType="number-pad"
        maxLength={4}
        error={fieldError("year")}
      />
      <Field label="Make (optional)" value={details.make} onChangeText={set("make")} />
      <Field label="Model (optional)" value={details.model} onChangeText={set("model")} />
      <Field label="Colour (optional)" value={details.color} onChangeText={set("color")} />
      {fleetName ? <AppText>{fleetPapersText(fleetName)}</AppText> : null}
      <FilePicker
        label="Registration papers"
        types={DOCUMENT_PICKER_TYPES}
        file={chosen.files.registration}
        state={uploads.states.registration}
        onFile={(document) => fileChanged("registration", document)}
      />
      <FilePicker
        label="Insurance certificate"
        types={DOCUMENT_PICKER_TYPES}
        file={chosen.files.insurance}
        state={uploads.states.insurance}
        onFile={(document) => fileChanged("insurance", document)}
      />
      <FilePicker
        label="Photo of the car"
        types={PHOTO_PICKER_TYPES}
        file={chosen.files.photo}
        state={uploads.states.photo}
        onFile={(document) => fileChanged("photo", document)}
      />
      {said("files")}
      {said("send")}
      <Button title={pending ? "Sending…" : "Send my car"} disabled={pending} onPress={() => void submit()} />
    </>
  );
}

/**
 * The website's `app/apply/car-chooser.tsx`: the applicant's own cars by plate, and "A
 * different car". Nothing shows when there are no cars yet; the only car is chosen
 * already. The car's id is never shown.
 */
export function CarChooser({
  cars,
  value,
  onChange,
}: {
  cars: ApplicationCar[];
  value: string | undefined;
  onChange: (vehicleId: string) => void;
}) {
  if (!cars.length) return null;
  return (
    <RadioChoice
      label="Which car are you updating?"
      options={[
        ...cars.map((car) => ({ id: car.vehicle_id, label: car.plate_number })),
        { id: "", label: "A different car" },
      ]}
      value={value}
      onChange={onChange}
    />
  );
}
