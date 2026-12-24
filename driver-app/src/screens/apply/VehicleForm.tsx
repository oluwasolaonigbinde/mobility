import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { acceptedCarYear, CAR_YEAR_MESSAGE } from "@web/lib/apply/car-year";
import { createDocumentUploads } from "@web/lib/files/document-upload";
import { sendVehicle, type ApplicationCar } from "../../apply/apply-data";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { FilePicker } from "../../components/FilePicker";
import { Panel } from "../../components/Panel";
import { AppText } from "../../components/Text";
import { expoRandom } from "../../platform/expo";
import { DOCUMENT_PICKER_TYPES, PHOTO_PICKER_TYPES, photoFileBody, sha256File, storageFetch } from "../../platform/files";
import { uploadOnboardingDocument, type PickedDocument } from "../../profile/document-upload";
import { useApiClients } from "../../runtime/hooks";
import { colors, radius, text } from "../../theme/tokens";
import { useFormFiles } from "./form-files";
import { useUploadStates } from "./upload-states";

const FILES = ["registration", "insurance", "photo"] as const;
type FileKey = (typeof FILES)[number];
const EMPTY = { plate_number: "", year: "", make: "", model: "", color: "" };

/**
 * The website's `app/apply/vehicle-form.tsx`: which car (when the applicant has some),
 * its details and three files, sent with the application token. Choosing another car
 * drops the uploads made for the last one, as on the website; a camera photo already
 * deleted after its upload is then chosen again.
 */
export function VehicleForm({ accessToken, cars }: { accessToken: string; cars: ApplicationCar[] }) {
  const { publicApi } = useApiClients();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<unknown>();
  const [details, setDetails] = useState(EMPTY);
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

  function changed(car = false) {
    if (car) {
      fileUploads.clear();
      uploads.reset();
      chosen.dropDiscarded();
    }
    generation.current += 1;
    submissionRequestId.current = expoRandom.randomUUID();
    setResult(undefined);
  }
  function fileChanged(key: FileKey, document: PickedDocument | undefined) {
    fileUploads.remove(key);
    uploads.set(key, "idle");
    chosen.set(key, document);
    changed();
  }
  const set = (name: keyof typeof EMPTY) => (value: string) => {
    changed();
    setDetails((current) => ({ ...current, [name]: value }));
  };

  async function submit() {
    if (pending) return;
    const selectedGeneration = generation.current;
    const active = fileUploads.fence();
    const isCurrent = () => active() && selectedGeneration === generation.current;
    setPending(true);
    setError(undefined);
    setResult(undefined);
    const track = uploads.tracker(isCurrent);
    const deps = { api: publicApi, storageFetch, fileBody: photoFileBody, sha256: sha256File };
    await chosen.sending(async () => {
      try {
        if (cars.length && vehicleId === undefined) throw new Error("Choose the car you are updating.");
        const year = acceptedCarYear(details.year);
        if (year === null) throw new Error(CAR_YEAR_MESSAGE);
        const { registration, insurance, photo } = chosen.files;
        if (!registration || !insurance || !photo) {
          throw new Error(
            "Add all three files: the registration papers, the insurance certificate and a photo of the car.",
          );
        }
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
        const nextResult = await sendVehicle(publicApi, {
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
        setResult(nextResult);
        chosen.clear();
        submissionRequestId.current = expoRandom.randomUUID();
        setPending(false);
        fileUploads.clear();
      } catch (caught) {
        if (!isCurrent()) return;
        setError(caught instanceof Error ? caught.message : "Something went wrong. Please try again.");
      } finally {
        if (fileUploads.alive()) {
          if (!isCurrent()) uploads.clearUploading();
          setPending(false);
        }
      }
    });
  }

  if (result)
    return (
      <Panel style={styles.panel}>
        <AppText variant="h1">Car details sent</AppText>
        <AppText role="status" variant="muted" style={styles.sent}>
          Terrax Media will check your car and email you about the next step.
        </AppText>
      </Panel>
    );
  return (
    <Panel style={styles.panel}>
      <AppText variant="h1">Your car</AppText>
      <AppText variant="muted" style={styles.intro}>
        If you change your car or its papers, we check it again before you can drive.
      </AppText>
      <View style={styles.form}>
        <CarChooser
          cars={cars}
          value={vehicleId}
          onChange={(id) => {
            // A radio that is already chosen sends no change, as in the browser.
            if (id === vehicleId) return;
            changed(true);
            setVehicleId(id);
          }}
        />
        <Field label="Plate number" value={details.plate_number} onChangeText={set("plate_number")} autoCapitalize="characters" autoCorrect={false} />
        <Field label="Year" value={details.year} onChangeText={set("year")} keyboardType="number-pad" maxLength={4} />
        <Field label="Make (optional)" value={details.make} onChangeText={set("make")} placeholder="Toyota" />
        <Field label="Model (optional)" value={details.model} onChangeText={set("model")} placeholder="Corolla" />
        <Field label="Colour (optional)" value={details.color} onChangeText={set("color")} />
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
        {error ? (
          <AppText role="alert" style={styles.error}>
            {error}
          </AppText>
        ) : null}
        <Button title={pending ? "Sending…" : "Send my car"} disabled={pending} onPress={() => void submit()} />
      </View>
    </Panel>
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
  const options = [...cars.map((car) => ({ id: car.vehicle_id, label: car.plate_number })), { id: "", label: "A different car" }];
  return (
    <View role="radiogroup" accessibilityLabel="Which car are you updating?" style={styles.chooser}>
      <AppText variant="small">Which car are you updating?</AppText>
      {options.map((option) => {
        const checked = value === option.id;
        return (
          <Pressable
            key={option.id || "different"}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked }}
            onPress={() => onChange(option.id)}
            style={styles.radio}
          >
            <View style={[styles.dot, checked ? styles.dotChecked : null]}>
              {checked ? <View style={styles.dotInner} /> : null}
            </View>
            <AppText variant="small">{option.label}</AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { marginTop: 20, padding: 24 },
  intro: { marginTop: 8 },
  sent: { marginTop: 12 },
  form: { marginTop: 24, gap: 16 },
  error: { ...text.sm, color: colors.coral },
  chooser: { borderWidth: 1, borderColor: colors.edge, borderRadius: radius.lg, padding: 16, gap: 4 },
  radio: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  dot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.edgeStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  dotChecked: { borderColor: colors.green },
  dotInner: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.green },
});
