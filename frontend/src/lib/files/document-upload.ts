/**
 * Identity and car document uploads, step by step, shared by the website and the
 * driver app (REQ-343 stage 4). Each side supplies its own transport: the website
 * goes through its own `/api/...` routes, the app calls the API with its bearer and
 * posts the bytes straight to storage. The limits, the order, the resume rules, the
 * scan polling and every message the driver sees live here once.
 */

export type DocumentPurpose = "driver_kyc" | "vehicle_evidence";

/** What the upload needs to know about a chosen file. */
export interface DocumentFile {
  name: string;
  type: string;
  size: number;
}

export type DocumentUploadIntent = {
  upload_id: string;
  upload: { url: string; fields: Record<string, string> };
};

export type DocumentStoredFile = { id: string; scan_status: string };

export type DocumentUploadCreate = {
  client_request_id: string;
  purpose: DocumentPurpose;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
};

/** Private, form-owned memory only. Discard when the file or authority changes. */
export type DocumentUploadProgress<F = unknown> = {
  identity?: {
    file: F;
    accessToken: string | null;
    clientRequestId: string;
    purpose: DocumentPurpose;
  };
  intent?: DocumentUploadIntent;
  uploaded?: boolean;
  fileId?: string;
  scanStatus?: string;
  running?: Promise<string>;
  cancelled?: boolean;
  onStatus?: (message: string) => void;
};

export interface DocumentUploadSteps<F> {
  sha256(file: F): Promise<string>;
  createUpload(upload: DocumentUploadCreate): Promise<DocumentUploadIntent>;
  /** Sends the bytes with the presigned form; true when storage took them. */
  postToStorage(intent: DocumentUploadIntent, file: F): Promise<boolean>;
  confirm(uploadId: string): Promise<DocumentStoredFile>;
  readFile(fileId: string): Promise<DocumentStoredFile>;
  wait(ms: number): Promise<void>;
}

const UNSAFE_FILE =
  "One of your files couldn't be accepted. Choose a different file and try again.";
/** The plate number's own problems, which a form says at that field. */
export const PLATE_NEEDED = "Enter your plate number as it appears on the car.";
const PLATE_TAKEN = "A car with this plate number is already registered. Check the plate number.";
export const isPlateProblem = (message: string) =>
  message === PLATE_NEEDED || message === PLATE_TAKEN;
const CODE_NOT_WORKING = "This link doesn't work any more. Ask for a new one on the Apply page.";
export const CHOOSE_FILES_AGAIN = "Choose your files again, then send.";
export const CHECK_DETAILS = "Some details aren't right. Check what you typed, then send again.";
export const SOMETHING_WENT_WRONG = "Something went wrong. Try again.";

/**
 * Plain words for the onboarding errors an applicant can meet. Every way a code can fail
 * shares one message, as the server does, so the text never reveals which check failed.
 */
const APPLICANT_MESSAGES: Record<string, string> = {
  BANK_CHECK_INVALID: "Check your bank and account number again.",
  BANK_CHECK_LIMITED: "Too many bank checks. Wait a few minutes.",
  ONBOARDING_ACCESS_INVALID: CODE_NOT_WORKING,
  PERSON_PAYEE_AUTHORITY_INVALID: CODE_NOT_WORKING,
  VEHICLE_ONBOARDING_AUTHORITY_INVALID: CODE_NOT_WORKING,
  FILE_SCOPE_NOT_FOUND: CODE_NOT_WORKING,
  PERSON_PAYEE_RESUBMISSION_NOT_ALLOWED:
    "We already have your ID and bank details. You can send them again only if we ask for changes.",
  PERSON_PAYEE_BANK_DETAILS_REQUIRED: "Enter the right bank details, then send again.",
  PERSON_PAYEE_NIN_REQUIRED: "Enter the right NIN, then send again.",
  PERSON_PAYEE_REPLACEMENTS_REQUIRED:
    "Add a new file for each one we asked you to change, then send again.",
  // Staff moved the driver into a fleet while the form was open.
  FLEET_DRIVER_BANK_DETAILS:
    "Your fleet is paid for your jobs, so we don't need your bank details. Reload this page.",
  APPLICATION_FLEET_FIXED:
    "You've already sent your details, so only Terrax Media can change your fleet. Contact us.",
  VEHICLE_RETIRED: "This car is no longer on your account. Contact Terrax Media to use it again.",
  PERSON_PAYEE_RETRY_CONFLICT: CHECK_DETAILS,
  KYC_RETRY_CONFLICT: CHECK_DETAILS,
  VEHICLE_SUBMISSION_RETRY_CONFLICT: CHECK_DETAILS,
  VALIDATION_ERROR: CHECK_DETAILS,
  INVALID_PLATE_NUMBER: PLATE_NEEDED,
  DUPLICATE_VEHICLE_PLATE: PLATE_TAKEN,
  VEHICLE_NOT_FOUND: "We couldn't find that car. Reload this page and choose your car again.",
  VEHICLE_REVIEW_PENDING: "We're still checking this car. You can send it again after we finish.",
  FILE_UPLOAD_RETRY_CONFLICT: CHOOSE_FILES_AGAIN,
  FILE_UPLOAD_ALREADY_CLOSED: CHOOSE_FILES_AGAIN,
  FILE_UPLOAD_EXPIRED: CHOOSE_FILES_AGAIN,
};

/** The message for a refused onboarding, document or contact call, from its error code alone. */
export function onboardingErrorMessage(code: string | undefined): string {
  return (code ? APPLICANT_MESSAGES[code] : undefined) || SOMETHING_WENT_WRONG;
}

// Mirrors the server's per-purpose upload policy (client answer #12).
export const DOCUMENT_UPLOAD_POLICY = {
  driver_kyc: { maxBytes: 10 * 1024 * 1024, label: "Identity documents" },
  vehicle_evidence: { maxBytes: 20 * 1024 * 1024, label: "Vehicle documents and photos" },
} as const;
export const DOCUMENT_TYPES: readonly string[] = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
];

/** Why a chosen file can't be sent for this purpose, before anything is uploaded; null when it can. */
export function documentFileProblem(
  file: Pick<DocumentFile, "type" | "size">,
  purpose: DocumentPurpose,
): string | null {
  const policy = DOCUMENT_UPLOAD_POLICY[purpose];
  if (!DOCUMENT_TYPES.includes(file.type)) return "Choose a PDF, JPEG, PNG or WebP file.";
  if (file.size <= 0 || file.size > policy.maxBytes)
    return `${policy.label} must be no bigger than ${policy.maxBytes / 1024 / 1024} MB.`;
  return null;
}

function assertActive(progress: DocumentUploadProgress<unknown>) {
  if (progress.cancelled) throw new Error(CHOOSE_FILES_AGAIN);
}

async function waitForClean<F>(
  progress: DocumentUploadProgress<F>,
  steps: DocumentUploadSteps<F>,
): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    assertActive(progress);
    if (progress.scanStatus === "clean") return;
    if (["infected", "rejected"].includes(progress.scanStatus ?? "")) throw new Error(UNSAFE_FILE);
    const file = await steps.readFile(progress.fileId!);
    assertActive(progress);
    progress.scanStatus = file.scan_status;
    if (file.scan_status === "clean") return;
    if (["infected", "rejected"].includes(file.scan_status)) throw new Error(UNSAFE_FILE);
    await steps.wait(1500);
  }
  throw new Error("We're still checking your files. Try again in a minute.");
}

async function resumeDocumentFile<F extends DocumentFile>(
  file: F,
  clientRequestId: string,
  purpose: DocumentPurpose,
  progress: DocumentUploadProgress<F>,
  steps: DocumentUploadSteps<F>,
): Promise<string> {
  assertActive(progress);
  const problem = documentFileProblem(file, purpose);
  if (problem) throw new Error(problem);
  if (!progress.intent) {
    const upload = {
      client_request_id: clientRequestId,
      purpose,
      filename: file.name,
      content_type: file.type,
      size_bytes: file.size,
      sha256: await steps.sha256(file),
    };
    assertActive(progress);
    const intent = await steps.createUpload(upload);
    assertActive(progress);
    progress.intent = intent;
  }
  const intent = progress.intent;
  if (!progress.uploaded) {
    if (!(await steps.postToStorage(intent, file)))
      throw new Error("A file didn't upload. Check your internet connection and try again.");
    assertActive(progress);
    progress.uploaded = true;
  }
  if (!progress.fileId) {
    const confirmed = await steps.confirm(intent.upload_id);
    assertActive(progress);
    progress.fileId = confirmed.id;
    progress.scanStatus = confirmed.scan_status;
  }
  progress.onStatus?.("Checking file…");
  await waitForClean(progress, steps);
  return progress.fileId!;
}

/**
 * Uploads one document and resolves to its clean stored file id. A retry with the same
 * `progress` resumes where the last attempt stopped (storage, confirm or the scan) and
 * never uploads twice; a different file, scope, request or purpose is refused.
 */
export function uploadDocumentFile<F extends DocumentFile>(
  accessToken: string | null,
  file: F,
  clientRequestId: string,
  purpose: DocumentPurpose,
  progress: DocumentUploadProgress<F>,
  steps: DocumentUploadSteps<F>,
): Promise<string> {
  const identity = progress.identity;
  if (
    identity &&
    (identity.file !== file ||
      identity.accessToken !== accessToken ||
      identity.clientRequestId !== clientRequestId ||
      identity.purpose !== purpose)
  ) {
    return Promise.reject(new Error(CHOOSE_FILES_AGAIN));
  }
  progress.identity ??= { file, accessToken, clientRequestId, purpose };
  if (progress.running) return progress.running;
  const running = resumeDocumentFile(file, clientRequestId, purpose, progress, steps);
  progress.running = running;
  void running
    .finally(() => {
      progress.running = undefined;
    })
    .catch(() => {});
  return running;
}

type Entry<F> = {
  file: F;
  context: string;
  requestId: string;
  progress: DocumentUploadProgress<F>;
  running?: Promise<string>;
  fileId?: string;
};

/**
 * One form's uploads, keyed by document: a finished file is reused on retry, a running
 * one is joined, and a changed file or context starts fresh. Each mounted form owns its
 * own; nothing is written to storage. `deactivate` (unmount, sign-out) cancels them all.
 */
export function createDocumentUploads<F>(randomUUID: () => string) {
  const entries = new Map<string, Entry<F>>();
  let active = true;
  let epoch = 0;

  function remove(key: string) {
    const entry = entries.get(key);
    if (entry) entry.progress.cancelled = true;
    entries.delete(key);
  }
  function clear() {
    for (const key of entries.keys()) remove(key);
    epoch += 1;
  }
  function fence() {
    const selectedEpoch = epoch;
    return () => active && selectedEpoch === epoch;
  }
  function upload(
    key: string,
    file: F,
    context: string,
    send: (requestId: string, progress: DocumentUploadProgress<F>) => Promise<string>,
  ): Promise<string> {
    if (!active) return Promise.reject(new Error("Sign in again."));
    let entry = entries.get(key);
    if (entry && (entry.file !== file || entry.context !== context)) {
      remove(key);
      entry = undefined;
    }
    if (!entry) {
      entry = { file, context, requestId: randomUUID(), progress: {} };
      entries.set(key, entry);
    }
    if (entry.fileId) return Promise.resolve(entry.fileId);
    if (entry.running) return entry.running;
    const selected = entry;
    const running = send(selected.requestId, selected.progress).then((id) => {
      if (active && entries.get(key) === selected) selected.fileId = id;
      return id;
    });
    selected.running = running;
    void running
      .finally(() => {
        selected.running = undefined;
      })
      .catch(() => {});
    return running;
  }
  return {
    upload,
    remove,
    clear,
    fence,
    alive: () => active,
    activate: () => {
      active = true;
    },
    deactivate: () => {
      active = false;
      clear();
    },
  };
}
