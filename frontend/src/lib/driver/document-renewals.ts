import type { components } from "@/lib/api/schema";
import { paidToText } from "@/lib/apply/application-rules";
import { DRIVER_AGREEMENT_VERSION } from "@/lib/driver-agreement";
import { formatDate } from "@/lib/format";
import { vehicleBadge, vehicleDescription } from "./profile-views";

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
  missing_evidence: "Missing. Upload it.",
  rejected_evidence: "Not approved. Upload a new one.",
  expired_evidence: "Expired. Upload a current one.",
  unsafe_evidence: "The file didn't pass our checks. Upload another.",
  unreadable_evidence: "Hard to read. Upload a clearer photo.",
  identity_mismatch: "The identity details don't match. Upload a new one.",
  owner_mismatch: "The owner details don't match. Upload a new one.",
  vehicle_identity_mismatch: "The car details don't match. Upload the right one.",
  not_roadworthy: "Contact Terrax Media about this car's condition.",
  not_pilot_eligible: "Contact Terrax Media about this car.",
};

export const DOCUMENTS_LOAD_FAILED = "Couldn't load your documents. Try again.";
export const DOCUMENTS_SEND_FAILED = "Couldn't send your documents. Try again.";
/** What the renewal form's button sends, in Home's words for the same step. */
export function sendLabel(
  target: Pick<RenewalTarget, "vehicleId" | "kinds" | "replaceBank" | "replaceNin">,
): string {
  if (target.kinds.length) return target.vehicleId ? "Send car documents" : "Send new documents";
  if (target.replaceNin) return "Send your details";
  // Without a file or new details, a car or the driver only goes back for a check.
  return target.replaceBank ? "Send bank details" : "Send for review";
}
export const DOCUMENTS_SENT = "Sent. Terrax Media will check it.";
export const NO_CARS = "No car yet. Terrax Media adds it once it's approved.";
export const AGREEMENT_REQUIRED = "Read and agree to the driver agreement.";

/** One plain line on who is paid, from what the page already loads; missing or refused
 * bank details have their own message (`bankProblem`). */
export function bankStatus(
  person: PersonDocuments,
  fleetName: string | null | undefined,
): string | undefined {
  if (fleetName) return paidToText(fleetName);
  if (person.purged_at || person.replace_bank) return undefined;
  if (person.bank_account_verified)
    return "Bank account verified. To change it, contact Terrax Media.";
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

/** What the driver reads about a document that isn't accepted. */
function documentStatusText(item: DocumentReview): string {
  if (item.status === "on_file") return "Being checked";
  if (item.status === "expired" && item.expires_on)
    return `Expired on ${new Date(item.expires_on + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Lagos" })}. Upload a current one.`;
  return REASONS[item.reason_code ?? ""] ?? "Upload a new one.";
}

/** Rejected and expired documents are shown as problems. */
const needsAttention = (item: DocumentReview) =>
  item.status === "rejected" || item.status === "expired";

type Papers = PersonDocuments | VehicleDocuments;

/**
 * The documents to list: those being checked, and problems the renewal form doesn't ask
 * about itself. Accepted ones need no line, and removed ones have none.
 */
export function documentNotes(papers: Papers, target: RenewalTarget | null) {
  if (papers.purged_at) return [];
  return Object.entries(papers.documents ?? {})
    .filter(([kind, item]) => item.status !== "accepted" && !target?.kinds.includes(kind))
    .map(([kind, item]) => ({
      kind,
      label: DOCUMENT_LABELS[kind] ?? kind,
      text: documentStatusText(item),
      problem: needsAttention(item),
    }));
}

/** One line for all of them, when there is nothing to list. */
export function documentsLine(papers: Papers): string | null {
  const items = Object.values(papers.documents ?? {});
  if (papers.purged_at) return null;
  if (items.length && items.every((item) => item.status === "accepted"))
    return "All documents accepted.";
  return papers.status === "pending_review" && !items.some((item) => item.status === "on_file")
    ? "Being checked."
    : null;
}

/** Which files a renewal asks for, why, and whether any accepted one stays. */
function replacements({ documents = {}, purged_at }: Papers, all: string[] | null) {
  const items = purged_at ? [] : Object.entries(documents);
  const wrong = items.filter(([, item]) => needsAttention(item));
  return {
    kinds: all ?? wrong.map(([kind]) => kind),
    reasons: Object.fromEntries(wrong.map(([kind, item]) => [kind, documentStatusText(item)])),
    keepsOthers: wrong.length > 0 && wrong.length < items.length,
  };
}

export interface RenewalTarget {
  /** Null for a car whose first papers are asked for. */
  submissionId: string | null;
  vehicleId?: string;
  kinds: string[];
  /** Why each file is asked for, by its kind. */
  reasons: Record<string, string>;
  /** Some of the documents already sent stay as they are. */
  keepsOthers: boolean;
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
    ...replacements(person, person.purged_at ? ["driver_license", "driver_photo"] : null),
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
    ...replacements(
      vehicle,
      vehicle.purged_at || !submissionId ? ["registration", "insurance", "vehicle_photo"] : null,
    ),
    replaceNin: false,
    replaceBank: false,
    needsAgreement: false,
  };
}

export function vehicleApprovalLine(vehicle: VehicleDocuments): string | undefined {
  if (!vehicle.valid_until) return undefined;
  return `Car approval ${vehicle.status === "expired" ? "expired on" : "ends on"} ${formatDate(vehicle.valid_until)}.`;
}

/** Why no trip can start in any car while the driver's own details wait. */
export function personPausedLine(person: PersonDocuments): string | null {
  return person.status === "approved"
    ? null
    : "You can't start trips until Terrax Media approves your details. You can finish a trip already in progress.";
}

/** Why no trip can start in one car; nothing when the driver's own line already says so. */
export function vehiclePausedLine(
  person: PersonDocuments,
  vehicle: VehicleDocuments,
  hasOtherCar: boolean,
): string | null {
  if (personPausedLine(person) || vehicle.status === "approved") return null;
  return `You can't start trips in this car until Terrax Media approves it. You can finish a trip already in progress.${
    hasOtherCar ? " You can continue with your other approved car." : ""
  }`;
}

type Vehicle = components["schemas"]["VehicleRead"];

/**
 * "Your car": every car on the account with its papers. The list of cars is cut at its
 * limit, so a car known only from its papers follows them.
 */
export function carsWithPapers(vehicles: Vehicle[], papers: VehicleDocuments[]) {
  const known = new Set(vehicles.map((vehicle) => vehicle.id));
  return [
    ...vehicles.map((vehicle) => ({
      id: vehicle.id,
      plate: vehicle.plate_number,
      description: vehicleDescription(vehicle),
      badge: vehicleBadge(vehicle),
      hasOther: vehicles.some((other) => other.id !== vehicle.id && other.work_ready),
      papers: papers.find((paper) => paper.vehicle_id === vehicle.id),
    })),
    ...papers
      .filter((paper) => !known.has(paper.vehicle_id ?? ""))
      .map((paper) => ({
        id: paper.vehicle_id ?? paper.plate_number ?? "",
        plate: paper.plate_number ?? "",
        description: null,
        badge: null,
        hasOther: vehicles.some((other) => other.work_ready),
        papers: paper,
      })),
  ];
}

export function renewalFileHint(target: Pick<RenewalTarget, "vehicleId">): string {
  return `Choose a PDF, JPEG, PNG or WebP. ${target.vehicleId ? "Up to 20 MB per file." : "Up to 10 MB per file."}`;
}

export const OTHER_DOCUMENTS_STAY = "Your other documents stay as they are.";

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
