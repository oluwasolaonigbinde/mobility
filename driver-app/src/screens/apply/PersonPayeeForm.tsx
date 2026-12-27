import { useCallback, useEffect, useRef, useState } from "react";
import type { TextInputInstance } from "react-native";
import { bankDetailsProblem, ninProblem } from "@web/lib/apply/application-rules";
import { detailsCopy } from "@web/lib/apply/continuation";
import { DRIVER_AGREEMENT_VERSION } from "@web/lib/driver-agreement";
import { createDocumentUploads } from "@web/lib/files/document-upload";
import { sendPersonPayee } from "../../apply/apply-data";
import { Button } from "../../components/Button";
import { DriverAgreement } from "../../components/driver/DriverAgreement";
import { FilePicker } from "../../components/FilePicker";
import { FormMessage } from "../../components/FormMessage";
import { PasswordField } from "../../components/PasswordField";
import { AppText } from "../../components/Text";
import { expoRandom } from "../../platform/expo";
import { DOCUMENT_PICKER_TYPES, PHOTO_PICKER_TYPES, photoFileBody, sha256File, storageFetch } from "../../platform/files";
import { uploadOnboardingDocument, type PickedDocument } from "../../profile/document-upload";
import { useApiClients } from "../../runtime/hooks";
import { ApplicationBankDetails, NO_BANK_DETAILS, type BankDetails } from "./ApplicationBankDetails";
import { useFormFiles } from "./form-files";
import { useUploadStates } from "./upload-states";

const FILES = ["license", "photo"] as const;
type FileKey = (typeof FILES)[number];

/**
 * The website's `app/apply/person-payee-form.tsx`: NIN, bank details, the two files and
 * the driver agreement, sent with the application token. A fleet's driver is asked for
 * no bank details: the fleet is paid for their jobs. The NIN and the bank details
 * live only in this form's memory: they are never written to the phone, a log or
 * navigation params, and they go when the form does (a send, leaving Apply, or a newer
 * link). `onSent` runs once the server has them; the journey then shows the next step.
 * The request id and the uploads are kept across retries of the same choices, exactly
 * as on the website.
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
  const [ninError, setNinError] = useState<string>();
  const ninField = useRef<TextInputInstance>(null);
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
    // Checked from the top down, as on the website; all but the NIN is said by the button.
    const details = bank.current;
    const { license, photo } = chosen.files;
    const wrongNin = ninProblem(nin);
    setNinError(wrongNin);
    setError(undefined);
    if (wrongNin) return ninField.current?.focus();
    const missing = fleetName ? undefined : bankDetailsProblem(details);
    if (missing) return setError(missing);
    if (!license || !photo) return setError("Add your driving licence and a photo of you.");
    if (!agreed) return setError("Read and agree to the driver agreement.");
    setPending(true);
    const track = uploads.tracker(isCurrent);
    const { bank_code, account_number, account_name, bank_check_receipt, account_name_confirmed } = details;
    const account = fleetName
      ? null
      : { bank_code, account_number, account_name, bank_check_receipt, account_name_confirmed };
    const deps = { api: publicApi, storageFetch, fileBody: photoFileBody, sha256: sha256File };
    await chosen.sending(async () => {
      try {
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
        setError(caught instanceof Error ? caught.message : "Something went wrong. Try again.");
      } finally {
        if (fileUploads.alive()) {
          if (!isCurrent()) uploads.clearUploading();
          setPending(false);
        }
      }
    });
  }

  return (
    <>
      <AppText variant="muted">{copy.intro}</AppText>
      <PasswordField
        ref={ninField}
        label="NIN (11 digits)"
        secret="NIN"
        value={nin}
        onChangeText={(value) => {
          changed();
          setNin(value);
        }}
        keyboardType="number-pad"
        maxLength={11}
        autoComplete="off"
        importantForAutofill="no"
        error={ninError}
      />
      {fleetName ? null : (
        <ApplicationBankDetails accessToken={accessToken} onDetails={onBankDetails} onEdit={changed} />
      )}
      <FilePicker
        label="Driving licence"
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
      <FormMessage text={error} />
      <Button title={pending ? "Sending…" : "Send my details"} disabled={pending} onPress={() => void submit()} />
    </>
  );
}
