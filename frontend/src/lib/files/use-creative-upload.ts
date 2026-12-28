import { useRef, useState } from "react";
import type { FilePickerState } from "@/components/ui/file-picker";
import {
  creativeUploadMessage,
  uploadCreativeFile,
  type CreativeUploadPhase,
} from "./creative-upload";

/** The chosen file, once it is stored and passed its safety check. */
type StoredCreative = {
  name: string;
  storedFileId: string;
  creativeType: "image" | "pdf";
};

interface CreativeUpload {
  /** How far it has got, as the file picker shows it. */
  state: FilePickerState;
  error?: string;
  stored?: StoredCreative;
}

const PICKER_STATE: Record<CreativeUploadPhase, FilePickerState> = {
  hashing: "uploading",
  uploading: "uploading",
  scanning: "checking",
  clean: "uploaded",
};

/** What the artwork file picker accepts. */
export const ARTWORK_TYPES = "image/png,image/jpeg,image/webp,application/pdf";
/** The same in words, for the picker's label. */
export const ARTWORK_LIMITS = "PNG, JPEG, WebP or PDF, up to 25 MB";

/** One artwork file, uploaded as soon as it is chosen. */
export function useCreativeUpload() {
  const [upload, setUpload] = useState<CreativeUpload>({ state: "idle" });
  const request = useRef<{ fingerprint: string; id: string } | undefined>(undefined);
  // Only the most recently chosen file may be used; an earlier upload can finish later.
  const generation = useRef(0);

  /** The stored file, or nothing when it failed or another file was chosen meanwhile. */
  async function choose(file: File | undefined): Promise<StoredCreative | undefined> {
    const current = ++generation.current;
    const set = (next: CreativeUpload) => {
      if (current === generation.current) setUpload(next);
    };
    if (!file) return void set({ state: "idle" });
    const fingerprint = `${file.name}:${file.type}:${file.size}:${file.lastModified}`;
    // The same file chosen again after a failure continues its upload.
    if (request.current?.fingerprint !== fingerprint)
      request.current = { fingerprint, id: crypto.randomUUID() };
    set({ state: "uploading" });
    try {
      const stored = {
        name: file.name,
        ...(await uploadCreativeFile(file, (phase) => set({ state: PICKER_STATE[phase] }), {
          clientRequestId: request.current.id,
        })),
      };
      set({ state: "uploaded", stored });
      return current === generation.current ? stored : undefined;
    } catch (error) {
      set({ state: "failed", error: creativeUploadMessage(error) });
    }
  }

  return [upload, choose] as const;
}
