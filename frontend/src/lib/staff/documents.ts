/** Driver and car documents as staff name them, in the order a reviewer reads them. */
export const STAFF_DOCUMENTS: Record<string, { label: string; expires: boolean; order: number }> = {
  driver_license: { label: "Driving licence", expires: true, order: 1 },
  driver_photo: { label: "Driver photo", expires: false, order: 2 },
  registration: { label: "Registration", expires: true, order: 3 },
  insurance: { label: "Insurance", expires: true, order: 4 },
  vehicle_photo: { label: "Car photo", expires: false, order: 5 },
};

export function documentLabel(kind: string): string {
  return STAFF_DOCUMENTS[kind]?.label ?? "Document";
}

/** The document kinds on a submission, known ones first in reading order. */
export function documentKinds(files: Record<string, string> | null | undefined): string[] {
  return Object.keys(files ?? {}).sort(
    (a, b) => (STAFF_DOCUMENTS[a]?.order ?? 99) - (STAFF_DOCUMENTS[b]?.order ?? 99),
  );
}

/** Reasons a reviewer can give when asking for a new copy of a document. */
export const DOCUMENT_REASONS = [
  { value: "unreadable_evidence", label: "Hard to read" },
  { value: "expired_evidence", label: "Expired" },
  { value: "missing_evidence", label: "Missing" },
  { value: "rejected_evidence", label: "Not acceptable" },
] as const;

/** Reasons for a car, the server's car reasons in plain words. */
export const CAR_REASONS = [
  { value: "unreadable_evidence", label: "Hard to read" },
  { value: "expired_evidence", label: "Expired" },
  { value: "missing_evidence", label: "Missing" },
  { value: "owner_mismatch", label: "Owner doesn't match" },
  { value: "vehicle_identity_mismatch", label: "Car doesn't match" },
  { value: "not_roadworthy", label: "Not roadworthy" },
  { value: "not_pilot_eligible", label: "Car not suitable" },
] as const;

const REASON_WORDS: Record<string, string> = {
  ...Object.fromEntries([...DOCUMENT_REASONS, ...CAR_REASONS].map((r) => [r.value, r.label])),
  identity_mismatch: "New NIN needed",
  bank_account_mismatch: "New bank details needed",
  unsafe_evidence: "File failed its safety check",
};

export function reasonWords(code: string | null | undefined): string | undefined {
  return code ? REASON_WORDS[code] : undefined;
}
