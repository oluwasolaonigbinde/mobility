import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { fleetPapersText } from "@web/lib/apply/application-rules";
import { DRIVER_AGREEMENT_VERSION } from "@web/lib/driver-agreement";
import type { components } from "@web/lib/api/schema";
import {
  bankProblem,
  bankStatus,
  carsWithPapers,
  DOCUMENT_LABELS as labels,
  DOCUMENTS_LOAD_FAILED,
  DOCUMENTS_SEND_FAILED,
  DOCUMENTS_SENT,
  documentNotes,
  documentsLine,
  missingFileMessage,
  NO_CARS,
  OTHER_DOCUMENTS_STAY,
  personPausedLine,
  personRenewal,
  renewalDetails,
  renewalFileHint,
  sendLabel,
  uploadingMessage,
  vehicleApprovalLine,
  vehiclePausedLine,
  vehicleRenewal,
  type DriverDocuments,
  type PersonDocuments,
  type RenewalTarget,
  type VehicleDocuments,
} from "@web/lib/driver/document-renewals";
import { CHECK_DETAILS, createDocumentUploads } from "@web/lib/files/document-upload";
import { Button } from "../../components/Button";
import { BankPicker } from "../../components/driver/BankPicker";
import { DriverAgreement } from "../../components/driver/DriverAgreement";
import { Done } from "../../components/Done";
import { Field } from "../../components/Field";
import { FilePicker } from "../../components/FilePicker";
import { FormMessage } from "../../components/FormMessage";
import { Panel } from "../../components/Panel";
import { LoadingBlocks } from "../../components/Skeleton";
import { StatusChip } from "../../components/StatusChip";
import { AppText } from "../../components/Text";
import { discardTempFiles } from "../../jobs/temp-files";
import { expoRandom } from "../../platform/expo";
import { DOCUMENT_PICKER_TYPES, photoFileBody, sha256File, storageFetch } from "../../platform/files";
import { uploadDocument, type PickedDocument } from "../../profile/document-upload";
import { readDocuments, sendRenewal } from "../../profile/profile-data";
import { useApiClients } from "../../runtime/hooks";
import { colors, fonts, text } from "../../theme/tokens";

type SecretField = "nin" | "account_name" | "account_number" | "bank_code";
const NO_SECRETS: Record<SecretField, string> = { nin: "", account_name: "", account_number: "", bank_code: "" };

/** Deletes the app's own copies (camera photos, unsized files); a file read in place is the driver's and stays. */
function discardDocuments(documents: (PickedDocument | undefined)[]) {
  discardTempFiles(documents.filter((document) => document?.temporary).map((document) => document!.uri));
}

/**
 * The website's `profile/document-renewals.tsx`: "Your documents" and "Your car", what
 * needs something in each, and a renewal form where one may be sent now. The rules are the
 * website's (`lib/driver/document-renewals.ts`), the uploads its shared document
 * upload with the app's transport. Keyed by the driver, as on the website.
 */
export function DocumentRenewals(owner: Owner) {
  return <OwnedDocumentRenewals key={owner.driverId} {...owner} />;
}

type Owner = {
  driverId: string;
  fleetName: string | null;
  vehicles: components["schemas"]["VehicleRead"][];
  /** Every car on the account, when the list above is only its first ones. */
  carCount: number;
  /** Suspended or not approved: Profile says why, and sending papers won't change it. */
  closed: boolean;
  onChanged: () => void;
};

function OwnedDocumentRenewals({ driverId, fleetName, vehicles, carCount, closed, onChanged }: Owner) {
  const { api } = useApiClients();
  const [documents, setDocuments] = useState<DriverDocuments>();
  const [error, setError] = useState("");
  /** What was sent just now: a car's id, or "person". */
  const [sentFor, setSentFor] = useState<string>();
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
  const sent = async (what: string) => {
    const selectedGeneration = generation.current;
    await refresh();
    if (!mounted.current || selectedGeneration !== generation.current) return;
    setSentFor(what);
    onChanged();
  };

  const person = documents?.person_payee;
  const cars = carsWithPapers(vehicles, documents?.vehicles ?? []);
  return (
    <>
      <Panel>
        <AppText variant="h2" style={text.lg}>
          Your documents
        </AppText>
        {error ? (
          <View style={[styles.line, styles.failed]}>
            <FormMessage text={error} />
            <Button
              title="Try again"
              variant="ghost"
              onPress={() => void refresh().catch(() => setError(DOCUMENTS_LOAD_FAILED))}
              style={styles.retry}
            />
          </View>
        ) : !person ? (
          <View style={styles.line}>
            <LoadingBlocks heights={[48]} />
          </View>
        ) : (
          <PersonDocumentsPart
            person={person}
            driverId={driverId}
            fleetName={fleetName}
            closed={closed}
            sent={sentFor === "person"}
            onSent={() => sent("person")}
          />
        )}
      </Panel>
      <Panel>
        <AppText variant="h2" style={text.lg}>
          {cars.length > 1 ? "Your cars" : "Your car"}
        </AppText>
        {cars.length === 0 ? (
          <AppText variant="muted" style={styles.line}>
            {NO_CARS}
          </AppText>
        ) : null}
        {cars.map((car, index) => (
          <View key={car.id} style={index ? styles.car : styles.line}>
            <View style={styles.carHead}>
              <View style={styles.carWords}>
                <AppText accessibilityRole="header" style={styles.plate}>
                  {car.plate}
                </AppText>
                {car.description ? <AppText variant="muted">{car.description}</AppText> : null}
              </View>
              {car.badge ? <StatusChip label={car.badge} /> : null}
            </View>
            {person && car.papers ? (
              <CarPapers
                driverId={driverId}
                fleetName={fleetName}
                papers={car.papers}
                paused={closed ? null : vehiclePausedLine(person, car.papers, car.hasOther)}
                sent={sentFor === car.id}
                onSent={() => sent(car.id)}
              />
            ) : null}
          </View>
        ))}
        {carCount > cars.length ? (
          <View style={styles.car}>
            <AppText variant="muted">{`Showing ${cars.length} of ${carCount} cars.`}</AppText>
          </View>
        ) : null}
      </Panel>
    </>
  );
}

function PersonDocumentsPart({
  person,
  driverId,
  fleetName,
  closed,
  sent,
  onSent,
}: {
  person: PersonDocuments;
  driverId: string;
  fleetName: string | null;
  closed: boolean;
  sent: boolean;
  onSent: () => Promise<void>;
}) {
  const target = personRenewal(person);
  const bankLine = bankStatus(person, fleetName);
  const bankAsk = bankProblem(person);
  const paused = closed ? null : personPausedLine(person);
  return (
    <>
      {bankAsk ? <AppText style={[styles.line, styles.problem]}>{bankAsk}</AppText> : null}
      <DocumentStatus papers={person} target={target} />
      {bankLine ? (
        <AppText variant="small" style={styles.line}>
          {bankLine}
        </AppText>
      ) : null}
      {sent ? <Sent /> : null}
      {paused ? (
        <AppText variant="muted" style={styles.line}>
          {paused}
        </AppText>
      ) : null}
      {person.purged_at ? (
        <AppText variant="small" style={styles.line}>
          Your previous documents and saved details have been removed. Send a new set for Terrax Media to review.
        </AppText>
      ) : null}
      {person.replace_nin && !person.purged_at ? (
        <AppText style={[styles.line, styles.problem]}>
          Identity details did not match. Enter your corrected NIN.
        </AppText>
      ) : null}
      {target ? (
        <RenewalForm
          key={`${driverId}:${target.submissionId}`}
          driverId={driverId}
          target={target}
          fleetName={fleetName}
          onSent={onSent}
        />
      ) : null}
    </>
  );
}

function CarPapers({
  driverId,
  fleetName,
  papers,
  paused,
  sent,
  onSent,
}: {
  driverId: string;
  fleetName: string | null;
  papers: VehicleDocuments;
  paused: string | null;
  sent: boolean;
  onSent: () => Promise<void>;
}) {
  const target = vehicleRenewal(papers);
  const approval = vehicleApprovalLine(papers);
  return (
    <>
      <DocumentStatus papers={papers} target={target} />
      {approval ? (
        <AppText variant="small" style={styles.line}>
          {approval}
        </AppText>
      ) : null}
      {sent ? <Sent /> : null}
      {paused ? (
        <AppText variant="muted" style={styles.line}>
          {paused}
        </AppText>
      ) : null}
      {target ? (
        <RenewalForm
          key={`${driverId}:${target.vehicleId}:${target.submissionId}`}
          driverId={driverId}
          target={target}
          fleetName={fleetName}
          onSent={onSent}
        />
      ) : null}
    </>
  );
}

const Sent = () => (
  <View style={styles.line}>
    <Done>{DOCUMENTS_SENT}</Done>
  </View>
);

/** What stands with one set of papers: nothing to do in one line, or each that needs a word. */
function DocumentStatus({
  papers,
  target,
}: {
  papers: PersonDocuments | VehicleDocuments;
  target: RenewalTarget | null;
}) {
  const line = documentsLine(papers);
  const notes = documentNotes(papers, target);
  if (line)
    return (
      <AppText variant="small" style={styles.line}>
        {line}
      </AppText>
    );
  if (!notes.length) return null;
  return (
    <View role="list" style={[styles.line, styles.notes]}>
      {notes.map((note) => (
        <View key={note.kind} role="listitem" style={styles.note}>
          <AppText variant="small">{note.label}</AppText>
          <AppText style={[styles.noteText, note.problem ? styles.problem : styles.muted]}>{note.text}</AppText>
        </View>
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
  fleetName,
  onSent,
}: {
  driverId: string;
  target: RenewalTarget;
  fleetName: string | null;
  onSent: () => Promise<void>;
}) {
  const { api } = useApiClients();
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
  function choose(kind: string, document: PickedDocument | undefined) {
    changed();
    uploads.remove(kind);
    const previous = files[kind];
    if (previous && previous.uri !== document?.uri) discardDocuments([previous]);
    setFiles((current) => {
      const next = { ...current };
      if (document) next[kind] = document;
      else delete next[kind];
      return next;
    });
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
          <BankPicker api={api} disabled={busy} value={secrets.bank_code} onBank={(code) => setSecret("bank_code", code)} />
          <AppText variant="muted">If your bank is missing, contact Terrax Media to add it.</AppText>
        </>
      ) : null}
      {fleetName && kinds.includes("registration") ? <AppText>{fleetPapersText(fleetName)}</AppText> : null}
      {kinds.map((kind) => (
        <FilePicker
          key={kind}
          label={labels[kind] ?? kind}
          reason={target.reasons[kind]}
          types={DOCUMENT_PICKER_TYPES}
          file={files[kind]}
          disabled={busy}
          onFile={(document) => choose(kind, document)}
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
        />
      ) : null}
      {kinds.length ? (
        <AppText variant="muted">
          {`${renewalFileHint(target)}${target.keepsOthers ? ` ${OTHER_DOCUMENTS_STAY}` : ""}`}
        </AppText>
      ) : null}
      <Button
        title={busy ? uploadStatus || "Sending…" : sendLabel(target)}
        disabled={busy}
        onPress={() => void submit()}
      />
      <FormMessage text={error} />
    </View>
  );
}

const styles = StyleSheet.create({
  line: { marginTop: 12 },
  failed: { gap: 12 },
  retry: { alignSelf: "flex-start" },
  car: { marginTop: 20, paddingTop: 20, borderTopWidth: 1, borderTopColor: colors.edge },
  carHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  carWords: { flexShrink: 1 },
  plate: { ...text.base, fontFamily: fonts.sansMedium, color: colors.ink },
  notes: { gap: 8 },
  note: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  noteText: { flexShrink: 1, textAlign: "right" },
  muted: { ...text.sm, fontFamily: fonts.sans, color: colors.muted },
  problem: { ...text.sm, fontFamily: fonts.sans, color: colors.coral },
  form: { marginTop: 16, gap: 16 },
});
