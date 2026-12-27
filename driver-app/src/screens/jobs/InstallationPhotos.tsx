import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useRef, useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { installationViewLabel } from "@web/lib/assignments/installation-views";
import {
  INSTALLATION_PHOTOS_NOT_SENT,
  INSTALLATION_PHOTOS_SENT,
  designChoices,
  missingPhotosMessage,
  WHICH_DESIGN,
  WHICH_DESIGN_MISSING,
  type DriverAssignment,
  type PhotoTask,
} from "@web/lib/driver/assignments";
import type { DriverAction } from "@web/lib/driver/campaign-journey";
import { Button } from "../../components/Button";
import { RadioChoice } from "../../components/RadioChoice";
import { FormMessage } from "../../components/FormMessage";
import { AppText } from "../../components/Text";
import {
  installationDeviceId,
  submitInstallationPhotos,
  uploadPhoto,
  type PickedPhoto,
} from "../../jobs/photo-upload";
import { discardTempFiles } from "../../jobs/temp-files";
import { expoRandom, expoSecrets } from "../../platform/expo";
import { useDriverLink } from "../../navigation/driver-links";
import { photoFileBody, pickPhoto, sha256File, storageFetch } from "../../platform/files";
import { useApiClients } from "../../runtime/hooks";
import { colors, fonts, text } from "../../theme/tokens";
import { APP_COPY } from "../app-copy";

type PhotoState = "idle" | "uploading" | "checking" | "uploaded" | "failed";

const stateText: Record<Exclude<PhotoState, "idle">, string> = {
  uploading: "Uploading…",
  checking: "Checking file…",
  uploaded: "Uploaded",
  failed: "Upload failed",
};

/**
 * The website's `assignments/installation-evidence-actions.tsx`: the weekly
 * installation photos for staff approval, one photo per required view, uploaded one
 * by one through the shared upload flow and submitted as one revision, then the way to
 * the job's trip.
 */
export function InstallationPhotos({
  a,
  requiredViews,
  task,
  drive,
  onSent,
}: {
  a: DriverAssignment;
  requiredViews: string[];
  /** Null while no photos are asked for; the answer to the last set still shows. */
  task: PhotoTask | null;
  drive: DriverAction | null;
  /** The revision was sent: reload the page, as the website refreshes it. */
  onSent: () => void;
}) {
  const { api } = useApiClients();
  const openLink = useDriverLink();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [photos, setPhotos] = useState<Record<string, PickedPhoto>>({});
  const [photoStates, setPhotoStates] = useState<Record<string, PhotoState>>({});
  // Clean stored file ids from a full upload whose submit failed: the retry sends these.
  const [stored, setStored] = useState<Record<string, string>>({});
  const [design, setDesign] = useState<string>();
  const choices = designChoices(a);
  const answer = choices.find((choice) => choice.id === design)?.id;
  const [opened, setOpened] = useState(false);

  // Cancel: whatever is still chosen when the driver leaves Jobs, or the card goes
  // away, is deleted from the phone, and the unsent draft with it.
  const chosen = useRef(photos);
  chosen.current = photos;
  // A send keeps running when the driver leaves Jobs (for example to start driving),
  // so its photos are cleared once it finishes, not deleted mid-upload.
  const sending = useRef(false);
  const leftWhileSending = useRef(false);
  const clearDrafts = useCallback(() => {
    discardTempFiles(Object.values(chosen.current).map((photo) => photo.uri));
    setPhotos({});
    setStored({});
    setPhotoStates({});
    setDesign(undefined);
  }, []);
  useFocusEffect(
    useCallback(() => {
      leftWhileSending.current = false;
      return () => {
        if (sending.current) leftWhileSending.current = true;
        else clearDrafts();
      };
    }, [clearDrafts]),
  );

  function choose(view: string, photo: PickedPhoto | undefined) {
    // Replacing or removing a photo deletes the old file straight away.
    const previous = photos[view];
    if (previous && previous.uri !== photo?.uri) discardTempFiles([previous.uri]);
    setPhotos((current) => {
      const next = { ...current };
      if (photo) next[view] = photo;
      else delete next[view];
      return next;
    });
    // A new or removed photo needs a new upload.
    setStored((current) => {
      const next = { ...current };
      delete next[view];
      return next;
    });
    setPhotoStates((current) => ({ ...current, [view]: "idle" }));
  }

  async function submitEvidence() {
    setError(undefined);
    setDone(undefined);
    setPending(true);
    sending.current = true;
    try {
      const missing = missingPhotosMessage(requiredViews, (view) => Boolean(photos[view]));
      if (missing) throw new Error(missing);
      if (choices.length && !answer) throw new Error(WHICH_DESIGN_MISSING);
      const deps = {
        api,
        storageFetch,
        fileBody: photoFileBody,
        sha256: sha256File,
        randomUUID: expoRandom.randomUUID,
      };
      const uploaded = [];
      for (const view of requiredViews) {
        const kept = stored[view];
        if (kept) {
          uploaded.push({ view, stored_file_id: kept });
          continue;
        }
        setPhotoStates((current) => ({ ...current, [view]: "uploading" }));
        try {
          uploaded.push({
            view,
            stored_file_id: await uploadPhoto(photos[view]!, deps, {
              onStatus: () =>
                setPhotoStates((current) => ({
                  ...current,
                  [view]: "checking",
                })),
            }),
          });
        } catch (caught) {
          setPhotoStates((current) => ({ ...current, [view]: "failed" }));
          throw caught;
        }
        setPhotoStates((current) => ({ ...current, [view]: "uploaded" }));
      }
      // Every photo is on Cardvert and clean: the phone's copies go now, and a failed
      // submit is retried with the stored ids, without uploading again.
      discardTempFiles(Object.values(photos).map((photo) => photo.uri));
      setStored(Object.fromEntries(uploaded.map((photo) => [photo.view, photo.stored_file_id])));
      await submitInstallationPhotos(api, a.id, uploaded, answer, {
        deviceId: await installationDeviceId(expoSecrets, expoRandom.randomUUID),
        randomUUID: expoRandom.randomUUID,
      });
      setPhotos({});
      setStored({});
      setPhotoStates({});
      setDesign(undefined);
      setOpened(false);
      setDone(INSTALLATION_PHOTOS_SENT);
      onSent();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : INSTALLATION_PHOTOS_NOT_SENT);
    } finally {
      setPending(false);
      sending.current = false;
      if (leftWhileSending.current) {
        leftWhileSending.current = false;
        clearDrafts();
      }
    }
  }

  if (!task && !error && !done && !drive) return null;
  const formOpen = task && (!task.afterFitting || opened);
  return (
    <View style={styles.wrap}>
      {task && !formOpen ? (
        <Button title="Send photos after the fitting" variant="ghost" onPress={() => setOpened(true)} />
      ) : task ? (
        <View accessibilityLabel="Installation photos" style={styles.section}>
          <AppText variant="label" accessibilityRole="header" style={styles.heading}>
            Installation photos
          </AppText>
          <AppText variant="small" style={styles.prompt}>
            {task.line}
          </AppText>
          <View style={styles.pickers}>
            <View>
              {requiredViews.map((view, index) => (
                <PhotoPicker
                  divided={index > 0}
                  key={view}
                  label={installationViewLabel(view)}
                  photo={photos[view]}
                  thumbnail={!stored[view]}
                  disabled={pending}
                  state={photoStates[view] ?? "idle"}
                  onPhoto={(photo) => choose(view, photo)}
                />
              ))}
            </View>
            {choices.length ? (
              <RadioChoice
                label={WHICH_DESIGN}
                options={choices}
                value={answer}
                disabled={pending}
                onChange={setDesign}
              />
            ) : null}
            <Button
              title={pending ? "Sending…" : "Send installation photos"}
              disabled={pending}
              onPress={() => void submitEvidence()}
            />
          </View>
        </View>
      ) : null}

      <FormMessage text={error} />
      <FormMessage tone="success" text={done} />
      {drive ? (
        <Button
          title={drive.label}
          // One main button: an open photo form comes before the next trip.
          variant={formOpen ? "ghost" : "primary"}
          size={formOpen ? "default" : "large"}
          accessibilityRole="link"
          onPress={() => openLink(drive.href)}
        />
      ) : null}
    </View>
  );
}

/**
 * The website's `components/ui/file-picker.tsx` for one photo: its thumbnail and
 * name, the upload state, Take photo (or Replace) and Remove, plus the gallery,
 * which a browser's camera input offers from the same button.
 */
function PhotoPicker({
  label,
  photo,
  thumbnail,
  divided,
  disabled,
  state,
  onPhoto,
}: {
  label: string;
  photo: PickedPhoto | undefined;
  /** False once the photo's file is deleted from the phone after its upload. */
  thumbnail: boolean;
  /** A line above it, between two pickers. */
  divided: boolean;
  disabled: boolean;
  state: PhotoState;
  onPhoto: (photo: PickedPhoto | undefined) => void;
}) {
  const [problem, setProblem] = useState<string>();
  async function pick(source: "camera" | "gallery") {
    setProblem(undefined);
    try {
      const result = await pickPhoto(source);
      if (!result) return;
      if ("denied" in result) setProblem(APP_COPY.cameraDenied);
      else onPhoto(result.photo);
    } catch {
      setProblem(APP_COPY.photoPickFailed);
    }
  }
  return (
    <View style={[styles.picker, divided ? styles.divider : null]}>
      <AppText variant="label">{label}</AppText>
      {photo || state !== "idle" ? (
        <View style={styles.pickerRow}>
          {photo && thumbnail ? <Image source={{ uri: photo.uri }} style={styles.thumb} accessibilityIgnoresInvertColors /> : null}
          <View style={styles.pickerText}>
            {photo ? (
              <AppText variant="small" numberOfLines={2}>
                {photo.name}
              </AppText>
            ) : null}
            {state !== "idle" ? (
              <AppText
                style={[
                  styles.state,
                  state === "failed" ? styles.stateFailed : state === "uploaded" ? styles.stateDone : null,
                ]}
              >
                {stateText[state]}
              </AppText>
            ) : null}
          </View>
        </View>
      ) : null}
      <View style={styles.pickerButtons}>
        <Button
          title={photo ? "Replace" : "Take photo"}
          variant="ghost"
          disabled={disabled}
          accessibilityLabel={`${photo ? "Replace" : "Take photo"}: ${label}`}
          onPress={() => void pick("camera")}
        />
        {photo ? (
          <Button
            title="Remove"
            variant="ghost"
            disabled={disabled}
            accessibilityLabel={`Remove: ${label}`}
            onPress={() => onPhoto(undefined)}
          />
        ) : (
          <Button
            title={APP_COPY.chooseFromGallery}
            variant="ghost"
            disabled={disabled}
            accessibilityLabel={`${APP_COPY.chooseFromGallery}: ${label}`}
            onPress={() => void pick("gallery")}
          />
        )}
      </View>
      {problem ? (
        <AppText role="alert" style={styles.problem}>
          {problem}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 16, gap: 12 },
  section: { borderTopWidth: 1, borderTopColor: colors.edge, paddingTop: 16 },
  heading: { fontFamily: fonts.sansSemibold },
  prompt: { marginTop: 4, lineHeight: 24 },
  pickers: { marginTop: 4, gap: 16 },
  picker: { gap: 8, paddingVertical: 12 },
  divider: { borderTopWidth: 1, borderTopColor: colors.edge },
  pickerRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  thumb: { width: 40, height: 40, borderRadius: 4 },
  pickerText: { flex: 1 },
  state: { ...text.xs, color: colors.muted },
  stateFailed: { color: colors.coral },
  stateDone: { color: colors.green },
  pickerButtons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  problem: { ...text.xs, color: colors.coral },
});
