import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ninProblem } from "@web/lib/apply/application-rules";
import { detailsCopy } from "@web/lib/apply/continuation";
import { DRIVER_AGREEMENT_VERSION } from "@web/lib/driver-agreement";
import { createDocumentUploads } from "@web/lib/files/document-upload";
import { sendPersonPayee } from "../../apply/apply-data";
import { Button } from "../../components/Button";
import { DriverAgreement } from "../../components/driver/DriverAgreement";
import { Field } from "../../components/Field";
import { FilePicker } from "../../components/FilePicker";
import { Panel } from "../../components/Panel";
import { AppText } from "../../components/Text";
import { expoRandom } from "../../platform/expo";
import { DOCUMENT_PICKER_TYPES, PHOTO_PICKER_TYPES, photoFileBody, sha256File, storageFetch } from "../../platform/files";
import { uploadOnboardingDocument, type PickedDocument } from "../../profile/document-upload";
import { useApiClients } from "../../runtime/hooks";
import { colors, text } from "../../theme/tokens";
import { ApplicationBankDetails, NO_BANK_DETAILS, type BankDetails } from "./ApplicationBankDetails";
import { useFormFiles } from "./form-files";
import { useUploadStates } from "./upload-states";

const FILES = ["license", "photo"] as const;
type FileKey = (typeof FILES)[number];

/** The checked account, or why it can't be sent yet, as the website's form says it. */
function checkedBankDetails({ bank_check_outcome: outcome, bank_check_receipt: receipt, ...details }: BankDetails) {
  if (!receipt || !details.account_name) throw new Error("Check your bank account name first.");
  if (outcome === "resolved" && !details.account_name_confirmed)
    throw new Error("Confirm that the account name is yours.");
  return { ...details, bank_check_receipt: receipt };
}

/**
 * The website's `app/apply/person-payee-form.tsx`: NIN, bank details, the two files and
 * the driver agreement, sent with the application token. A fleet's driver is asked for
 * no bank details: the fleet is paid for their jobs. The NIN and the bank details
 * live only in this form's memory: they are never written to the phone, a log or
 * navigation params, and they go when the form does (a send, leaving Apply, or a newer
 * link). `onSent` runs once the server has them; the journey then shows the next step. The request id and the uploads are kept across
 * retries of the same choices, exactly as on the website.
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
  const { publicApi } = useApiClients();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [nin, setNin] = useState("");
  const [agreed, setAgreed] = useState(false);
  const uploads = useUploadStates(FILES);
  const submissionRequestId = useRef(expoRandom.randomUUID());
  const [fileUploads] = useState(() => createDocumentUploads<PickedDocument>(expoRandom.randomUUID));
  const generation = useRef(0);
  const chosen = useFormFiles<FileKey>();
  const bank = useRef<BankDetails>(NO_BANK_DETAILS);
  const onBankDetails = useCallback((details: BankDetails) => {
    bank.current = details;
  }, []);
  useEffect(() => {
    fileUploads.activate();
    return () => fileUploads.deactivate();
  }, [fileUploads]);

  function changed() {
    generation.current += 1;
    submissionRequestId.current = expoRandom.randomUUID();
  }
  function fileChanged(key: FileKey, document: PickedDocument | undefined) {
    fileUploads.remove(key);
    uploads.set(key, "idle");
    chosen.set(key, document);
    changed();
  }

  async function submit() {
    if (pending) return;
    const selectedGeneration = generation.current;
    const active = fileUploads.fence();
    const isCurrent = () => active() && selectedGeneration === generation.current;
    setPending(true);
    setError(undefined);
    const track = uploads.tracker(isCurrent);
    const details = bank.current;
    const deps = { api: publicApi, storageFetch, fileBody: photoFileBody, sha256: sha256File };
    await chosen.sending(async () => {
      try {
        const problem = ninProblem(nin);
        if (problem) throw new Error(problem);
        const license = chosen.files.license;
        const photo = chosen.files.photo;
        if (!license || !photo) throw new Error("Add your driving licence and a photo of you.");
        if (!agreed) throw new Error("Read and agree to the driver agreement.");
        const account = fleetName ? null : checkedBankDetails(details);
        const [licenseId, photoId] = await Promise.all([
          track(
            "license",
            fileUploads.upload("license", license, accessToken, (id, progress) => {
              progress.onStatus = uploads.onStatus("license", isCurrent);
              return uploadOnboardingDocument(accessToken, license, id, "driver_kyc", progress, deps);
            }),
          ),
          track(
            "photo",
            fileUploads.upload("photo", photo, accessToken, (id, progress) => {
              progress.onStatus = uploads.onStatus("photo", isCurrent);
              return uploadOnboardingDocument(accessToken, photo, id, "driver_kyc", progress, deps);
            }),
          ),
        ]);
        if (!isCurrent()) return;
        chosen.discardUploaded();
        await sendPersonPayee(publicApi, {
          application_access_token: accessToken,
          client_request_id: submissionRequestId.current,
          nin,
          driver_license_file_id: licenseId,
          driver_photo_file_id: photoId,
          agreement_version: DRIVER_AGREEMENT_VERSION,
          agreement_accepted: agreed,
          account_name_confirmed: false,
          ...account,
        });
        if (!isCurrent()) return;
        chosen.clear();
        fileUploads.clear();
        onSent();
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

  return (
    <Panel style={styles.panel}>
      <AppText variant="h1">{copy.title}</AppText>
      <AppText variant="muted" style={styles.intro}>
        {copy.intro}
      </AppText>
      <View style={styles.form}>
        <Field
          label="NIN (11 digits)"
          value={nin}
          onChangeText={(value) => {
            changed();
            setNin(value);
          }}
          secureTextEntry
          keyboardType="number-pad"
          maxLength={11}
          autoComplete="off"
          autoCorrect={false}
          importantForAutofill="no"
        />
        {fleetName ? null : (
          <ApplicationBankDetails accessToken={accessToken} onDetails={onBankDetails} onEdit={changed} />
        )}
        <FilePicker
          label="Driver's licence"
          types={DOCUMENT_PICKER_TYPES}
          file={chosen.files.license}
          state={uploads.states.license}
          onFile={(document) => fileChanged("license", document)}
        />
        <FilePicker
          label="Photo of you"
          types={PHOTO_PICKER_TYPES}
          file={chosen.files.photo}
          state={uploads.states.photo}
          onFile={(document) => fileChanged("photo", document)}
        />
        <DriverAgreement
          agreed={agreed}
          onAgreed={(value) => {
            changed();
            setAgreed(value);
          }}
        />
        {error ? (
          <AppText role="alert" style={styles.error}>
            {error}
          </AppText>
        ) : null}
        <Button title={pending ? "Sending…" : "Send my details"} disabled={pending} onPress={() => void submit()} />
      </View>
    </Panel>
  );
}

const styles = StyleSheet.create({
  panel: { marginTop: 20, padding: 24 },
  intro: { marginTop: 8 },
  form: { marginTop: 24, gap: 16 },
  error: { ...text.sm, color: colors.coral },
});
