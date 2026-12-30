"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import {
  ActionDialog,
  DialogField,
  MoreMenu,
  type MoreItem,
} from "@/components/staff/action-dialog";
import { ActionBar } from "@/components/staff/action-bar";
import { EvidenceTiles, type EvidenceItem } from "@/components/staff/evidence-viewer";
import { Facts, Panel, ReviewLayout } from "@/components/staff/review-layout";
import { UNREACHABLE } from "@/lib/api/form-problem";
import {
  CAR_REASONS,
  DOCUMENT_REASONS,
  STAFF_DOCUMENTS,
  documentLabel,
} from "@/lib/staff/documents";
import { loadPrivateFile } from "@/lib/staff/private-file";
import { decideCarAction, decidePersonAction, revealEvidence, type Revealed } from "./actions";

const SHOWN_FOR_MS = 60_000;

export interface ReviewFact {
  label: string;
  value: ReactNode;
}

interface Common {
  driverId: string;
  submissionId: string;
  documents: { kind: string; fileId: string }[];
  /** Stable for this visit, so a repeated decision is one decision. */
  requestIds: { approve: string; changes: string };
  /** The queue item to open after deciding. */
  after: string;
  canDecide: boolean;
  /** Secondary actions (Don't approve an applicant). */
  more?: MoreItem[];
}

export type EvidenceReviewProps = Common &
  (
    | {
        mode: "person";
        name: string;
        person: ReviewFact[];
        maskedNin?: string | null;
        /** Null for a driver whose fleet is paid: they sent no bank details. */
        bankVersionId?: string | null;
        bankChecked: boolean;
        agreementRecorded: boolean;
      }
    | {
        mode: "car";
        vehicleId: string;
        plate: string;
        facts: ReviewFact[];
      }
  );

type Loaded = { url?: string; isPdf?: boolean; error?: string; loading?: boolean };

/**
 * A driver's person-and-bank stage, or one car: documents on the left, the facts to
 * compare on the right, and the decision bar. Its first button shows the documents, with
 * every read the decision needs; then it holds the decisions, and Hide and Show stand
 * beside the documents.
 */
export function EvidenceReview(props: EvidenceReviewProps) {
  const hasBank = props.mode === "person" && Boolean(props.bankVersionId);
  const [files, setFiles] = useState<Record<string, Loaded>>({});
  const [secrets, setSecrets] = useState<Pick<Revealed, "nin" | "bank">>({});
  const [visible, setVisible] = useState(false);
  const [loading, setLoading] = useState(false);
  /** Show was pressed: the reviewer may ask for changes, whatever loaded. */
  const [asked, setAsked] = useState(false);
  /** Everything the reviewer has actually seen this visit; it outlasts the view hiding. */
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  /** Expiry dates read off the documents, by document. */
  const [dates, setDates] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string>();
  const urls = useRef<string[]>([]);
  const toggle = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);

  const hide = useCallback(() => {
    generation.current += 1;
    urls.current.forEach((url) => URL.revokeObjectURL(url));
    urls.current = [];
    setFiles({});
    setSecrets({});
    setVisible(false);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(hide, SHOWN_FOR_MS);
    const away = () => {
      if (document.visibilityState !== "visible") hide();
    };
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", away);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", away);
    };
  }, [visible, hide]);

  // The bar's "Show documents" is gone once pressed: the keyboard goes on from Hide.
  useEffect(() => {
    if (asked) toggle.current?.focus({ preventScroll: true });
  }, [asked]);

  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  async function show(only?: string) {
    const run = ++generation.current;
    const wanted = props.documents.filter((doc) => !only || doc.kind === only);
    setLoading(true);
    setProblem(undefined);
    setAsked(true);
    setVisible(true);
    setFiles((current) => ({
      ...current,
      ...Object.fromEntries(wanted.map((doc) => [doc.kind, { loading: true }])),
    }));
    const revealed = await revealEvidence({
      purpose: props.mode === "person" ? "person_payee_approval" : "vehicle_approval",
      submissionId: props.submissionId,
      withNin: props.mode === "person" && !only,
      bankVersionId:
        props.mode === "person" && !only ? (props.bankVersionId ?? undefined) : undefined,
      files: wanted,
    }).catch(() => ({ files: {}, error: UNREACHABLE }) as Revealed);
    if (run !== generation.current) return;
    if (revealed.error) {
      setProblem(revealed.error);
      setLoading(false);
      setFiles({});
      setVisible(false);
      return;
    }
    if (!only) setSecrets({ nin: revealed.nin, bank: revealed.bank });
    const loaded = await Promise.all(
      wanted.map(async (doc) => {
        const signed = revealed.files[doc.kind];
        if (!signed?.url) return [doc.kind, { error: signed?.error ?? "Couldn't load" }] as const;
        const file = await loadPrivateFile(signed.url);
        if ("url" in file) urls.current.push(file.url);
        return [doc.kind, file] as const;
      }),
    );
    if (run !== generation.current) return;
    setFiles((current) => ({ ...current, ...Object.fromEntries(loaded) }));
    setLoading(false);
    setSeen((current) => {
      const next = new Set(current);
      for (const [kind, file] of loaded) if ("url" in file) next.add(kind);
      if (revealed.nin?.value) next.add("nin");
      if (revealed.bank && "number" in revealed.bank) next.add("bank");
      return next;
    });
  }

  /** The file arrived but the browser can't show it, so it has not been seen. */
  function unreadable(kind: string) {
    setFiles((current) => ({ ...current, [kind]: { error: "Can't be shown" } }));
    setSeen((current) => new Set([...current].filter((item) => item !== kind)));
  }

  const unseen = props.documents.filter((doc) => !seen.has(doc.kind)).map((doc) => doc.kind);
  // Approval needs every document, and a person's NIN and bank details, actually seen.
  const shown =
    asked &&
    !unseen.length &&
    (props.mode === "car" || (seen.has("nin") && (!hasBank || seen.has("bank"))));

  const tiles: EvidenceItem[] = props.documents.map((doc) => {
    const file = files[doc.kind];
    return {
      key: doc.kind,
      label: documentLabel(doc.kind),
      state: file?.loading ? "loading" : file?.url ? "ready" : file?.error ? "error" : "hidden",
      url: file?.url,
      isPdf: file?.isPdf,
      field:
        props.canDecide && STAFF_DOCUMENTS[doc.kind]?.expires ? (
          <label className="staff-field staff-tile-field">
            <span className="staff-field-label">Expires</span>
            <input
              type="date"
              aria-label={`${documentLabel(doc.kind)} expires`}
              value={dates[doc.kind] ?? ""}
              onChange={(event) =>
                setDates((current) => ({ ...current, [doc.kind]: event.target.value }))
              }
            />
          </label>
        ) : undefined,
    };
  });
  // A car can't be approved without them; a licence's date is optional.
  const undated =
    props.mode === "car" &&
    props.documents.some((doc) => STAFF_DOCUMENTS[doc.kind]?.expires && !dates[doc.kind]);
  const failed = Object.values(files).some((file) => file.error);
  const secretFailed =
    Boolean(secrets.nin && "error" in secrets.nin && secrets.nin.error) ||
    Boolean(secrets.bank && "error" in secrets.bank);

  // Someone who can't decide has no bar, so they show the documents from here.
  const showButton =
    asked || !props.canDecide ? (
      <button
        ref={toggle}
        type="button"
        className="staff-btn staff-btn-secondary"
        onClick={() => (visible ? hide() : show())}
      >
        <PortalIcon name={visible ? "eyeOff" : "eye"} />
        {visible ? "Hide" : "Show"}
      </button>
    ) : null;

  const hiddenValue = <span className="text-faint">Hidden</span>;
  const kinds = props.documents.map((doc) => doc.kind).join(",");

  let blocked: string | undefined;
  if (props.mode === "person" && hasBank && !props.bankChecked)
    blocked = "Waiting for Finance's bank check.";
  else if (props.mode === "person" && !props.agreementRecorded)
    blocked = "Driver agreement not recorded.";
  else if (undated) blocked = "Add the expiry dates to approve.";
  const status = problem
    ? problem
    : loading
      ? undefined
      : failed || secretFailed
        ? "Some details didn't load. Try again."
        : !shown
          ? "Show the documents to approve."
          : blocked;

  const bank = secrets.bank;
  const facts: (ReviewFact & { private?: boolean })[] =
    props.mode === "car"
      ? props.facts
      : [
          // What is compared with the papers comes first.
          {
            label: "NIN",
            private: true,
            value: secrets.nin?.value ? (
              <span className="staff-secret">{secrets.nin.value}</span>
            ) : secrets.nin?.error ? (
              <span className="text-coral">{secrets.nin.error}</span>
            ) : (
              (props.maskedNin ?? hiddenValue)
            ),
          },
          ...(!hasBank
            ? []
            : bank && "error" in bank
              ? [{ label: "Account", value: <span className="text-coral">{bank.error}</span> }]
              : [
                  { label: "Account name", private: true, value: bank?.name ?? hiddenValue },
                  { label: "Bank", private: true, value: bank?.bank ?? hiddenValue },
                  {
                    label: "Account number",
                    private: true,
                    value: bank ? <span className="staff-secret">{bank.number}</span> : hiddenValue,
                  },
                ]),
          ...props.person,
        ];

  const hidden: Record<string, string> =
    props.mode === "person"
      ? {
          driver_id: props.driverId,
          submission_id: props.submissionId,
          kinds,
          name: props.name,
          bank: hasBank ? "sent" : "none",
        }
      : {
          driver_id: props.driverId,
          vehicle_id: props.vehicleId,
          submission_id: props.submissionId,
          kinds,
          plate: props.plate,
        };
  const action = props.mode === "person" ? decidePersonAction : decideCarAction;
  const subject = props.mode === "person" ? props.name : props.plate;

  return (
    <>
      <ReviewLayout
        evidence={
          <Panel title="Documents" action={showButton}>
            <EvidenceTiles
              label="Documents"
              items={tiles}
              onRetry={(kind) => void show(kind)}
              onUnreadable={unreadable}
            />
          </Panel>
        }
        decision={
          <Panel title="Details to check">
            <Facts stack items={facts} />
          </Panel>
        }
      />
      {props.canDecide ? (
        <ActionBar status={asked ? status : undefined}>
          {props.more?.length ? <MoreMenu items={props.more} /> : null}
          {!asked ? (
            <button
              type="button"
              className="staff-btn staff-btn-primary"
              onClick={() => void show()}
            >
              <PortalIcon name="eye" />
              Show documents
            </button>
          ) : (
            <>
              <ActionDialog
                label="Ask for changes"
                variant="secondary"
                title="Ask for changes"
                confirmLabel="Send to driver"
                action={action}
                hidden={{
                  ...hidden,
                  intent: "changes",
                  client_request_id: props.requestIds.changes,
                }}
                next={props.after}
                disabled={loading}
              >
                <ChangesFields
                  mode={props.mode}
                  hasBank={hasBank}
                  documents={props.documents}
                  unseen={unseen}
                />
              </ActionDialog>
              <ActionDialog
                label="Approve"
                title={`Approve ${subject}?`}
                confirmLabel="Approve"
                action={action}
                hidden={{
                  ...hidden,
                  ...Object.fromEntries(
                    Object.entries(dates).map(([kind, date]) => [`expires_${kind}`, date]),
                  ),
                  intent: "approve",
                  client_request_id: props.requestIds.approve,
                }}
                next={props.after}
                disabled={!shown || Boolean(blocked)}
              />
            </>
          )}
        </ActionBar>
      ) : null}
    </>
  );
}

/**
 * What needs a new copy, and why. A person's NIN and bank details go one at a time. A
 * document the reviewer hasn't seen can't be left accepted, so it must be ticked.
 */
function ChangesFields({
  mode,
  hasBank,
  documents,
  unseen,
}: {
  mode: "person" | "car";
  hasBank: boolean;
  documents: { kind: string }[];
  unseen: string[];
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const options = [
    ...(mode === "person" ? [{ value: "nin", label: "NIN" }] : []),
    ...documents.map((doc) => ({ value: doc.kind, label: documentLabel(doc.kind) })),
    ...(hasBank ? [{ value: "bank", label: "Bank details" }] : []),
  ];
  const documentPicked = picked.some((value) => value !== "nin" && value !== "bank");
  const needsReason = mode === "car" || documentPicked;
  const reasons = mode === "car" ? CAR_REASONS : DOCUMENT_REASONS;
  return (
    <>
      <fieldset className="staff-fieldset">
        <legend>What needs to change</legend>
        <div className="staff-checks">
          {options.map((option) => {
            const exclusive =
              (option.value === "nin" && picked.includes("bank")) ||
              (option.value === "bank" && picked.includes("nin"));
            return (
              <label key={option.value} className="staff-check">
                <input
                  type="checkbox"
                  name="item"
                  value={option.value}
                  disabled={exclusive}
                  required={unseen.includes(option.value)}
                  onChange={(event) =>
                    setPicked((current) =>
                      event.target.checked
                        ? [...current, option.value]
                        : current.filter((value) => value !== option.value),
                    )
                  }
                />
                <span className="py-2">
                  {option.label}
                  {unseen.includes(option.value) ? (
                    <span className="staff-sub">
                      Couldn&apos;t load. Try again first, or tick to ask for a new copy.
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {needsReason ? (
        <DialogField label="Reason">
          <select name="reason" required defaultValue="" aria-label="Reason">
            <option value="" disabled>
              Choose
            </option>
            {reasons.map((reason) => (
              <option key={reason.value} value={reason.value}>
                {reason.label}
              </option>
            ))}
          </select>
        </DialogField>
      ) : null}
    </>
  );
}
