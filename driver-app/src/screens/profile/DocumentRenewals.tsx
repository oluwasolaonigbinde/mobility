import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import { DRIVER_AGREEMENT_POINTS, DRIVER_AGREEMENT_VERSION } from "@web/lib/driver-agreement";
import {
  bankStatus,
  DOCUMENT_LABELS as labels,
  DOCUMENTS_LOAD_FAILED,
  DOCUMENTS_SEND_FAILED,
  documentNeedsAttention,
  documentStatusText,
  filterBanks,
  missingFileMessage,
  personRenewal,
  renewalDetails,
  renewalFileHint,
  uploadingMessage,
  vehicleApprovalLine,
  vehiclePausedLine,
  vehicleRenewal,
  type Bank,
  type DocumentReview,
  type DriverDocuments,
  type RenewalTarget,
} from "@web/lib/driver/document-renewals";
import { CHECK_DETAILS, createDocumentUploads } from "@web/lib/files/document-upload";
import { Button } from "../../components/Button";
import { ChoiceField } from "../../components/ChoiceField";
import { Field } from "../../components/Field";
import { Panel } from "../../components/Panel";
import { AppText } from "../../components/Text";
import { TextLink } from "../../components/TextLink";
import { discardTempFiles } from "../../jobs/temp-files";
import { log } from "../../log/logger";
import { useAppConfig } from "../../navigation/AppConfigContext";
import { websitePathUrl } from "../../navigation/web-links";
import { expoRandom } from "../../platform/expo";
import { photoFileBody, pickDocument, sha256File, storageFetch } from "../../platform/files";
import { uploadDocument, type PickedDocument } from "../../profile/document-upload";
import { readBanks, readDocuments, sendRenewal } from "../../profile/profile-data";
import { useApiClients } from "../../runtime/hooks";
import { colors, fonts, radius, text } from "../../theme/tokens";
import { APP_COPY } from "../app-copy";

type SecretField = "nin" | "account_name" | "account_number" | "bank_code";
const NO_SECRETS: Record<SecretField, string> = { nin: "", account_name: "", account_number: "", bank_code: "" };

/** Deletes the app's own copies (camera photos, unsized files); a file read in place is the driver's and stays. */
function discardDocuments(documents: (PickedDocument | undefined)[]) {
  discardTempFiles(documents.filter((document) => document?.temporary).map((document) => document!.uri));
}

/**
 * The website's `profile/document-renewals.tsx`: "Your documents", what each one's
 * review says, and a renewal form where one may be sent now. The rules are the
 * website's (`lib/driver/document-renewals.ts`), the uploads its shared document
 * upload with the app's transport. Keyed by the driver, as on the website.
 */
export function DocumentRenewals({ driverId, onChanged }: { driverId: string; onChanged: () => void }) {
  return <OwnedDocumentRenewals key={driverId} driverId={driverId} onChanged={onChanged} />;
}

function OwnedDocumentRenewals({ driverId, onChanged }: { driverId: string; onChanged: () => void }) {
  const { api } = useApiClients();
  const [documents, setDocuments] = useState<DriverDocuments>();
  const [error, setError] = useState("");
  const generation = useRef(0);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const selectedGeneration = generation.current;
    setError("");
    const data = await readDocuments(api);
    if (!mounted.current || selectedGeneration !== generation.current) return;
    setDocuments(data);
  }, [api]);
  useEffect(() => {
    mounted.current = true;
    const selectedGeneration = generation.current;
    readDocuments(api)
      .then((data) => {
        if (mounted.current && selectedGeneration === generation.current) setDocuments(data);
      })
      .catch(() => {
        if (mounted.current && selectedGeneration === generation.current) setError(DOCUMENTS_LOAD_FAILED);
      });
    return () => {
      mounted.current = false;
      generation.current += 1;
    };
  }, [api]);
  // Coming back to Profile reads the documents again, as opening the website page does.
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (first.current) first.current = false;
      else refresh().catch(() => setError(DOCUMENTS_LOAD_FAILED));
    }, [refresh]),
  );
  const sent = async () => {
    const selectedGeneration = generation.current;
    await refresh();
    if (!mounted.current || selectedGeneration !== generation.current) return;
    onChanged();
  };

  if (error)
    return (
      <Panel>
        <AppText role="alert">{error}</AppText>
        <Button
          title="Try again"
          onPress={() => void refresh().catch(() => setError(DOCUMENTS_LOAD_FAILED))}
          style={styles.retry}
        />
      </Panel>
    );
  if (!documents)
    return (
      <Panel>
        <AppText role="status">Loading your documents...</AppText>
      </Panel>
    );
  const person = documents.person_payee;
  const bankLine = bankStatus(person);
  const personTarget = personRenewal(person);
  return (
    <Panel>
      <AppText variant="h3" style={styles.title}>
        Your documents
      </AppText>
      <View style={styles.section}>
        <AppText variant="h3" style={styles.title}>
          Identity and bank details
        </AppText>
        {bankLine ? (
          <AppText variant="muted" style={styles.bankLine}>
            {bankLine}
          </AppText>
        ) : null}
        <DocumentStatus documents={person.documents ?? {}} />
        {person.purged_at ? (
          <AppText variant="muted" style={styles.line}>
            Your previous documents and saved details have been removed. Send a new set for Terrax Media to review.
          </AppText>
        ) : null}
        {person.status === "pending_review" ? (
          <AppText role="status" variant="muted" style={styles.line}>
            Terrax Media is reviewing your changes.
          </AppText>
        ) : null}
        {person.replace_bank && !person.purged_at ? (
          <AppText style={[styles.line, styles.problem]}>
            Bank details did not match. Choose your bank and enter the corrected account details.
          </AppText>
        ) : null}
        {person.replace_nin && !person.purged_at ? (
          <AppText style={[styles.line, styles.problem]}>
            Identity details did not match. Enter your corrected NIN.
          </AppText>
        ) : null}
        {person.status !== "approved" ? (
          <AppText variant="muted" style={styles.line}>
            New trips are paused until Terrax Media approves your details. You can finish a trip in progress.
          </AppText>
        ) : null}
        {personTarget ? (
          <RenewalForm
            key={`${driverId}:${personTarget.submissionId}`}
            driverId={driverId}
            target={personTarget}
            onSent={sent}
          />
        ) : null}
      </View>
      {(documents.vehicles ?? []).map((vehicle) => {
        const approval = vehicleApprovalLine(vehicle);
        const vehicleTarget = vehicleRenewal(vehicle);
        return (
          <View key={vehicle.vehicle_id} style={styles.car}>
            <AppText variant="h3" style={styles.title}>
              Car documents · {vehicle.plate_number}
            </AppText>
            <DocumentStatus documents={vehicle.documents ?? {}} />
            {approval ? (
              <AppText variant="muted" style={styles.line}>
                {approval}
              </AppText>
            ) : null}
            {vehicle.status === "pending_review" ? (
              <AppText role="status" variant="muted" style={styles.line}>
                Terrax Media is reviewing this car’s documents.
              </AppText>
            ) : null}
            {vehicle.status !== "approved" ? (
              <AppText variant="muted" style={styles.line}>
                {vehiclePausedLine(person)}
              </AppText>
            ) : null}
            {vehicleTarget ? (
              <RenewalForm
                key={`${driverId}:${vehicleTarget.vehicleId}:${vehicleTarget.submissionId}`}
                driverId={driverId}
                target={vehicleTarget}
                onSent={sent}
              />
            ) : null}
          </View>
        );
      })}
    </Panel>
  );
}

function DocumentStatus({ documents }: { documents: Record<string, DocumentReview> }) {
  return (
    <View style={styles.statuses}>
      {Object.entries(documents).map(([kind, item]) => (
        <AppText key={kind} variant="small">
          <AppText style={styles.kind}>{labels[kind]}: </AppText>
          <AppText style={documentNeedsAttention(item) ? styles.problem : styles.muted}>
            {documentStatusText(item)}
          </AppText>
        </AppText>
      ))}
    </View>
  );
}

/**
 * One renewal. The NIN and bank fields and the chosen files live only in this form's
 * state: they are cleared after a send, when the driver leaves Profile (once a running
 * send has finished) and when the form goes away; nothing is written to the phone. The
 * request id and the uploads are kept across retries of the same choices, as on the
 * website, so a retry never uploads a file twice or changes the request.
 */
function RenewalForm({
  driverId,
  target,
  onSent,
}: {
  driverId: string;
  target: RenewalTarget;
  onSent: () => Promise<void>;
}) {
  const { api } = useApiClients();
  const { websiteBaseUrl } = useAppConfig();
  const { submissionId, vehicleId, kinds, replaceNin, replaceBank, needsAgreement } = target;
  const [uploads] = useState(() => createDocumentUploads<PickedDocument>(expoRandom.randomUUID));
  const requestId = useRef(expoRandom.randomUUID());
  const generation = useRef(0);
  const context = JSON.stringify([driverId, submissionId, vehicleId ?? null]);
  const [secrets, setSecrets] = useState(NO_SECRETS);
  const [agreed, setAgreed] = useState(false);
  const [files, setFiles] = useState<Record<string, PickedDocument>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uploadStatus, setUploadStatus] = useState("");

  const chosen = useRef(files);
  chosen.current = files;
  const sending = useRef(false);
  const leftWhileSending = useRef(false);
  useEffect(() => {
    uploads.activate();
    return () => {
      uploads.deactivate();
      discardDocuments(Object.values(chosen.current));
    };
  }, [uploads]);

  function changed() {
    generation.current += 1;
    requestId.current = expoRandom.randomUUID();
    setError("");
    setUploadStatus("");
  }
  const clearDrafts = useCallback(() => {
    discardDocuments(Object.values(chosen.current));
    uploads.clear();
    generation.current += 1;
    requestId.current = expoRandom.randomUUID();
    setFiles({});
    setSecrets(NO_SECRETS);
    setAgreed(false);
    setError("");
    setUploadStatus("");
  }, [uploads]);
  useFocusEffect(
    useCallback(() => {
      leftWhileSending.current = false;
      return () => {
        if (sending.current) leftWhileSending.current = true;
        else clearDrafts();
      };
    }, [clearDrafts]),
  );

  function setSecret(field: SecretField, value: string) {
    changed();
    setSecrets((current) => ({ ...current, [field]: value }));
  }
  function choose(kind: string, document: PickedDocument) {
    changed();
    uploads.remove(kind);
    const previous = files[kind];
    if (previous && previous.uri !== document.uri) discardDocuments([previous]);
    setFiles((current) => ({ ...current, [kind]: document }));
  }

  async function submit() {
    if (sending.current) return;
    sending.current = true;
    const selectedGeneration = generation.current;
    const active = uploads.fence();
    const isCurrent = () => active() && selectedGeneration === generation.current;
    setBusy(true);
    setError("");
    try {
      const body = renewalDetails(target, {
        clientRequestId: requestId.current,
        agreementAccepted: agreed,
        agreementVersion: DRIVER_AGREEMENT_VERSION,
        value: (field) => secrets[field],
      });
      // The website's form refuses empty required fields before anything is sent.
      if (
        (replaceNin && secrets.nin.length !== 11) ||
        (replaceBank && (!secrets.account_name || !secrets.account_number || !secrets.bank_code))
      )
        throw new Error(CHECK_DETAILS);
      for (const kind of kinds) {
        const file = files[kind];
        if (!file || !file.size) throw new Error(missingFileMessage(kind));
        setUploadStatus(uploadingMessage(kind));
        body[`${kind}_file_id`] = await uploads.upload(kind, file, context, (id, progress) => {
          progress.onStatus = (message) => {
            if (isCurrent()) setUploadStatus(message);
          };
          return uploadDocument(file, id, vehicleId ? "vehicle_evidence" : "driver_kyc", progress, {
            api,
            storageFetch,
            fileBody: photoFileBody,
            sha256: sha256File,
          });
        });
        if (!isCurrent()) return;
      }
      if (!isCurrent()) return;
      // Every file is on Cardvert and clean: the app's copies go now; a failed send is
      // retried with the stored ids, without uploading again.
      discardDocuments(Object.values(files));
      await sendRenewal(api, target, body);
      if (!isCurrent()) return;
      setSecrets(NO_SECRETS);
      await onSent();
    } catch (e) {
      if (!isCurrent()) return;
      setError(e instanceof Error ? e.message : DOCUMENTS_SEND_FAILED);
    } finally {
      sending.current = false;
      if (active()) setBusy(false);
      if (leftWhileSending.current) {
        leftWhileSending.current = false;
        clearDrafts();
      }
    }
  }

  return (
    <View style={styles.form}>
      {replaceNin ? (
        <Field
          label="NIN"
          value={secrets.nin}
          onChangeText={(value) => setSecret("nin", value)}
          keyboardType="number-pad"
          maxLength={11}
          autoComplete="off"
          autoCorrect={false}
          importantForAutofill="no"
          editable={!busy}
        />
      ) : null}
      {replaceBank ? (
        <>
          <Field
            label="Bank account name"
            value={secrets.account_name}
            onChangeText={(value) => setSecret("account_name", value)}
            autoComplete="off"
            autoCorrect={false}
            importantForAutofill="no"
            editable={!busy}
          />
          <Field
            label="Bank account number"
            value={secrets.account_number}
            onChangeText={(value) => setSecret("account_number", value)}
            keyboardType="number-pad"
            autoComplete="off"
            autoCorrect={false}
            importantForAutofill="no"
            editable={!busy}
          />
          <BankPicker disabled={busy} value={secrets.bank_code} onBank={(code) => setSecret("bank_code", code)} />
          <AppText variant="muted">If your bank is missing, contact Terrax Media to add it.</AppText>
        </>
      ) : null}
      {kinds.map((kind) => (
        <UploadControl
          key={kind}
          kind={kind}
          selected={Boolean(files[kind])}
          disabled={busy}
          onDocument={(document) => choose(kind, document)}
        />
      ))}
      {needsAgreement ? (
        <DriverAgreement
          agreed={agreed}
          disabled={busy}
          onAgreed={(value) => {
            changed();
            setAgreed(value);
          }}
          onRead={() => {
            try {
              void Linking.openURL(websitePathUrl(websiteBaseUrl, `/apply/agreement/${DRIVER_AGREEMENT_VERSION}`));
            } catch {
              log.warn("link_refused");
            }
          }}
        />
      ) : null}
      {kinds.length ? <AppText variant="muted">{renewalFileHint(target)}</AppText> : null}
      <AppText variant="muted">
        Terrax Media will review your changes. Your other documents and saved details stay on file.
      </AppText>
      <Button
        title={busy ? uploadStatus || "Sending…" : "Send for review"}
        disabled={busy}
        onPress={() => void submit()}
      />
      {error ? (
        <AppText role="alert" style={styles.error}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

/**
 * The website's upload control for one document: its label, "Upload replacement" or
 * "File selected · Change", and the phone's two sources, which a browser's file input
 * offers from one button: the camera, or a PDF or image from the phone's files. No
 * file name is shown, as on the website.
 */
function UploadControl({
  kind,
  selected,
  disabled,
  onDocument,
}: {
  kind: string;
  selected: boolean;
  disabled: boolean;
  onDocument: (document: PickedDocument) => void;
}) {
  const [problem, setProblem] = useState<string>();
  async function pick(source: "camera" | "files") {
    setProblem(undefined);
    try {
      const result = await pickDocument(source);
      if (!result) return;
      if ("denied" in result) setProblem(APP_COPY.documentCameraDenied);
      else onDocument(result.document);
    } catch {
      setProblem(APP_COPY.documentPickFailed);
    }
  }
  const label = labels[kind] ?? kind;
  return (
    <View role="group" accessibilityLabel={`Replace ${label}`} style={styles.upload}>
      <View style={styles.uploadRow}>
        <AppText variant="small">{label}</AppText>
        <AppText style={styles.uploadState}>{selected ? "File selected · Change" : "Upload replacement"}</AppText>
      </View>
      <View style={styles.uploadButtons}>
        <Button
          title={APP_COPY.takeDocumentPhoto}
          variant="ghost"
          disabled={disabled}
          accessibilityLabel={`${APP_COPY.takeDocumentPhoto}: ${label}`}
          onPress={() => void pick("camera")}
        />
        <Button
          title={APP_COPY.chooseDocumentFile}
          variant="ghost"
          disabled={disabled}
          accessibilityLabel={`${APP_COPY.chooseDocumentFile}: ${label}`}
          onPress={() => void pick("files")}
        />
      </View>
      {problem ? (
        <AppText role="alert" style={styles.pickProblem}>
          {problem}
        </AppText>
      ) : null}
    </View>
  );
}

/** The website's `components/driver/bank-picker.tsx`: search, then choose from the named list. */
function BankPicker({
  disabled,
  value,
  onBank,
}: {
  disabled: boolean;
  value: string;
  onBank: (code: string) => void;
}) {
  const { api } = useApiClients();
  const [banks, setBanks] = useState<Bank[]>([]);
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    readBanks(api)
      .then((result) => {
        if (current) {
          setBanks(result);
          setFailed(false);
        }
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [api, attempt]);
  const filtered = filterBanks(banks, query);
  const selected = banks.find((bank) => bank.code === value);
  const choices = [
    ...(selected && !filtered.some((bank) => bank.code === value) ? [selected] : []),
    ...filtered,
  ].map((bank) => ({ value: bank.code, label: bank.name }));
  return (
    <View style={styles.banks}>
      <Field
        label="Search banks"
        value={query}
        onChangeText={setQuery}
        editable={!disabled}
        placeholder="Type your bank's name"
        autoCorrect={false}
      />
      <ChoiceField
        label="Bank"
        placeholder="Choose your bank"
        choices={choices}
        value={value}
        onChange={onBank}
        disabled={disabled || !banks.length}
      />
      {!banks.length && !failed ? (
        <AppText role="status" variant="muted">
          Loading banks…
        </AppText>
      ) : null}
      {banks.length && !filtered.length ? (
        <AppText role="status" variant="muted">
          No banks found. Try another name.
        </AppText>
      ) : null}
      {failed ? (
        <View role="alert" style={styles.bankError}>
          <AppText style={styles.error}>We couldn&apos;t load banks.</AppText>
          <Button
            title="Try again"
            variant="ghost"
            onPress={() => {
              setFailed(false);
              setAttempt(attempt + 1);
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

/** The website's `components/driver/driver-agreement.tsx`, with its "I agree" box. */
function DriverAgreement({
  agreed,
  disabled,
  onAgreed,
  onRead,
}: {
  agreed: boolean;
  disabled: boolean;
  onAgreed: (agreed: boolean) => void;
  onRead: () => void;
}) {
  return (
    <View role="group" accessibilityLabel="Driver agreement" style={styles.agreement}>
      <AppText style={styles.agreementTitle}>Driver agreement</AppText>
      <View style={styles.points}>
        {DRIVER_AGREEMENT_POINTS.map((point) => (
          <AppText key={point} variant="small">
            • {point}
          </AppText>
        ))}
      </View>
      <TextLink title="Read the full agreement" onPress={onRead} textStyle={styles.agreementLink} />
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel="I agree"
        accessibilityState={{ checked: agreed, disabled }}
        disabled={disabled}
        onPress={() => onAgreed(!agreed)}
        style={styles.agree}
      >
        <View style={[styles.box, agreed ? styles.boxChecked : null]}>
          {agreed ? <AppText style={styles.tick}>✓</AppText> : null}
        </View>
        <AppText variant="small">I agree</AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { ...text.base, fontFamily: fonts.sansMedium },
  section: { marginTop: 16 },
  car: { marginTop: 24, paddingTop: 16, borderTopWidth: 1, borderTopColor: colors.edge },
  bankLine: { marginTop: 8 },
  line: { marginTop: 12 },
  statuses: { marginTop: 12, gap: 12 },
  kind: { ...text.sm, fontFamily: fonts.sansMedium, color: colors.ink },
  muted: { ...text.sm, fontFamily: fonts.sans, color: colors.muted },
  problem: { ...text.sm, fontFamily: fonts.sans, color: colors.coral },
  retry: { marginTop: 12 },
  form: { marginTop: 16, gap: 16 },
  error: { ...text.sm, color: colors.coral },
  upload: {
    borderWidth: 1,
    borderColor: colors.edge,
    borderRadius: radius.lg,
    backgroundColor: colors.raised,
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 8,
  },
  uploadRow: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  uploadState: { ...text.sm, fontFamily: fonts.sans, color: colors.amber },
  uploadButtons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pickProblem: { ...text.xs, color: colors.coral },
  banks: { gap: 8 },
  bankError: { gap: 4 },
  agreement: { borderWidth: 1, borderColor: colors.edge, borderRadius: 12, padding: 16 },
  agreementTitle: { ...text.base, fontFamily: fonts.sansSemibold, color: colors.ink },
  points: { marginVertical: 12, gap: 8 },
  agreementLink: { color: colors.cyan, textDecorationLine: "underline" },
  agree: { marginTop: 16, flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  box: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: colors.edge,
    alignItems: "center",
    justifyContent: "center",
  },
  boxChecked: { backgroundColor: colors.green, borderColor: colors.green },
  tick: { fontSize: 14, lineHeight: 16, color: colors.panel },
});
