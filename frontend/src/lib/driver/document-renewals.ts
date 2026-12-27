import type { components } from "@/lib/api/schema";
import { paidToText } from "@/lib/apply/application-rules";
import { DRIVER_AGREEMENT_VERSION } from "@/lib/driver-agreement";
import { formatDate } from "@/lib/format";

/**
 * The rules of the driver Profile's "Your documents" (REQ-343 stage 4), shared by the
 * website's `document-renewals.tsx` and bank picker and the driver app: the labels and
 * reasons, which documents a renewal asks for, the bank line, the request body and its
 * checks. The wording around them stays beside each screen's layout.
 */

export type DriverDocuments = components["schemas"]["DriverDocumentsRead"];
export type PersonDocuments = DriverDocuments["person_payee"];
export type VehicleDocuments = NonNullable<DriverDocuments["vehicles"]>[number];
export type DocumentReview = components["schemas"]["DocumentReviewRead"];
export type Bank = { code: string; name: string };

export const DOCUMENT_LABELS: Record<string, string> = {
  driver_license: "Driving licence",
  driver_photo: "Your photo",
  registration: "Car registration",
  insurance: "Insurance",
  vehicle_photo: "Car photo",
};

const REASONS: Record<string, string> = {
  missing_evidence: "missing, upload this document",
  rejected_evidence: "not approved, upload a replacement",
  expired_evidence: "expired, upload a current document",
  unsafe_evidence: "file checks failed, upload another file",
  unreadable_evidence: "hard to read, upload a clearer photo",
  identity_mismatch: "identity details do not match, upload a replacement",
  owner_mismatch: "owner details do not match, upload a replacement",
  vehicle_identity_mismatch: "car details do not match, upload a replacement",
  not_roadworthy: "contact Terrax Media about roadworthiness",
  not_pilot_eligible: "contact Terrax Media about this car",
};

export const DOCUMENTS_LOAD_FAILED = "Couldn't load your documents. Try again.";
export const DOCUMENTS_SEND_FAILED = "Couldn't send your documents. Try again.";
export const AGREEMENT_REQUIRED = "Read and agree to the driver agreement.";

/** One plain line on who is paid, from what the page already loads; missing or refused
 * bank details have their own message (`bankProblem`). */
export function bankStatus(
  person: PersonDocuments,
  fleetName: string | null | undefined,
): string | undefined {
  if (fleetName) return paidToText(fleetName);
  if (person.purged_at || person.replace_bank) return undefined;
  if (person.bank_account_verified) return "Bank account verified.";
  if (person.status === "not_submitted") return "Bank account not added yet.";
  if (person.status === "pending_review" || person.status === "approved")
    return "Terrax Media is checking your bank account.";
  return "Your bank account will be checked when you send your updated details.";
}

/** Why the driver is asked for bank details, when they are. */
export function bankProblem(person: PersonDocuments): string | undefined {
  if (!person.replace_bank || person.purged_at) return undefined;
  return person.reason_code === "bank_account_mismatch"
    ? "Bank details did not match. Choose your bank and enter the corrected account details."
    : "You're no longer in a fleet, so you're paid yourself. Add your bank details to take jobs.";
}

/** The status words after a document's label. */
export function documentStatusText(item: DocumentReview): string {
  if (item.status === "accepted") return "accepted";
  if (item.status === "on_file") return "on file, awaiting review";
  if (item.status === "expired" && item.expires_on)
    return `expired ${new Date(item.expires_on + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Lagos" })}, upload a current document`;
  return REASONS[item.reason_code ?? ""] ?? "upload a replacement";
}

/** Rejected and expired documents are shown as problems. */
export function documentNeedsAttention(item: DocumentReview): boolean {
  return item.status === "rejected" || item.status === "expired";
}

function replacements(documents: Record<string, DocumentReview>) {
  return Object.keys(documents).filter((kind) =>
    ["rejected", "expired"].includes(documents[kind]?.status ?? "on_file"),
  );
}

export interface RenewalTarget {
  /** Null for a car whose first papers are asked for. */
  submissionId: string | null;
  vehicleId?: string;
  kinds: string[];
  replaceNin: boolean;
  replaceBank: boolean;
  needsAgreement: boolean;
}

/** The identity and bank renewal the driver may send now, if any. */
export function personRenewal(person: PersonDocuments): RenewalTarget | null {
  // A renewal asks for the agreement again when the saved acceptance is of an older one.
  const needsAgreement =
    !person.agreement_accepted_at || person.agreement_version !== DRIVER_AGREEMENT_VERSION;
  if (
    !person.submission_id ||
    !(
      ["rejected", "expired"].includes(person.status) ||
      (person.status === "approved" && (needsAgreement || person.replace_bank))
    )
  )
    return null;
  return {
    submissionId: person.submission_id,
    kinds: person.purged_at
      ? ["driver_license", "driver_photo"]
      : replacements(person.documents ?? {}),
    replaceNin: Boolean(person.replace_nin),
    replaceBank: Boolean(person.replace_bank),
    needsAgreement,
  };
}

/** The car papers the driver may send now, if any: new ones, or the first for a car
 * staff added. */
export function vehicleRenewal(vehicle: VehicleDocuments): RenewalTarget | null {
  if (
    !vehicle.vehicle_id ||
    !["not_submitted", "rejected", "expired"].includes(vehicle.status ?? "")
  )
    return null;
  const submissionId = vehicle.submission_id ?? null;
  return {
    submissionId,
    vehicleId: vehicle.vehicle_id,
    kinds:
      vehicle.purged_at || !submissionId
        ? ["registration", "insurance", "vehicle_photo"]
        : replacements(vehicle.documents ?? {}),
    replaceNin: false,
    replaceBank: false,
    needsAgreement: false,
  };
}

export function vehicleApprovalLine(vehicle: VehicleDocuments): string | undefined {
  if (!vehicle.valid_until) return undefined;
  return `Car approval ${vehicle.status === "expired" ? "expired on" : "ends on"} ${formatDate(vehicle.valid_until)}.`;
}

export function vehiclePausedLine(person: PersonDocuments): string {
  return `Starting new campaign trips in this car is paused until Terrax Media approves its review. You can finish a trip already in progress.${
    person.status === "approved"
      ? " If you have another approved car, you can continue with it."
      : ""
  }`;
}

export function renewalFileHint(target: Pick<RenewalTarget, "vehicleId">): string {
  return `Choose a PDF, JPEG, PNG or WebP. ${target.vehicleId ? "Up to 20 MB per file." : "Up to 10 MB per file."}`;
}

/** Words for a first set of papers, which replaces nothing. */
export function renewalWords({ submissionId }: Pick<RenewalTarget, "submissionId">) {
  return submissionId
    ? {
        upload: "Upload replacement",
        label: "Replace",
        next: "Terrax Media will review your changes. Your other documents and saved details stay on file.",
      }
    : { upload: "Upload", label: "Upload", next: "Terrax Media will review this car's papers." };
}

export function missingFileMessage(kind: string): string {
  return `Choose a file for ${(DOCUMENT_LABELS[kind] ?? kind).toLowerCase()}.`;
}

export function uploadingMessage(kind: string): string {
  return `Uploading ${DOCUMENT_LABELS[kind] ?? "file"}…`;
}

/**
 * The renewal request before its file ids: the request and submission ids, the
 * agreement when it is asked for, and the NIN and bank fields only when they must be
 * replaced. Throws the website's message when the agreement is not accepted.
 */
export function renewalDetails(
  target: RenewalTarget,
  input: {
    clientRequestId: string;
    agreementAccepted: boolean;
    agreementVersion: string;
    value: (field: "nin" | "account_name" | "account_number" | "bank_code") => string;
  },
): Record<string, string | boolean> {
  const body: Record<string, string | boolean> = {
    client_request_id: input.clientRequestId,
    ...(target.submissionId ? { expected_submission_id: target.submissionId } : {}),
  };
  if (target.needsAgreement) {
    if (!input.agreementAccepted) throw new Error(AGREEMENT_REQUIRED);
    body.agreement_version = input.agreementVersion;
    body.agreement_accepted = true;
  }
  for (const field of [
    ...(target.replaceNin ? (["nin"] as const) : []),
    ...(target.replaceBank ? (["account_name", "account_number", "bank_code"] as const) : []),
  ])
    body[field] = input.value(field);
  return body;
}

/** The bank to choose by itself while typing: the only one the text still matches, or none. */
export function onlyBankLeft(banks: Bank[], query: string): string {
  const left = query.trim() ? filterBanks(banks, query) : [];
  return left.length === 1 ? left[0]!.code : "";
}

/** The bank picker's search: by name, with GTBank and UBA as their common short names. */
export function filterBanks(banks: Bank[], query: string): Bank[] {
  return banks.filter((bank) =>
    `${bank.name} ${bank.name.includes("Guaranty") ? "GTBank" : ""} ${bank.name.includes("United Bank for Africa") ? "UBA" : ""}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
}
