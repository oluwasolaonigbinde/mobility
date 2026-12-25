import { useRef, useState } from "react";
import { uploadCreativeFile, type CreativeUploadPhase } from "./creative-upload";

type CreativeUpload = {
  phase?: CreativeUploadPhase;
  error?: string;
  /** The chosen file, once it is stored and passed its safety check. */
  stored?: { name: string; storedFileId: string; creativeType: "image" | "pdf" };
};

/** One artwork file, uploaded as soon as it is chosen. */
export function useCreativeUpload() {
  const [state, setState] = useState<CreativeUpload>({});
  const request = useRef<{ fingerprint: string; id: string } | undefined>(undefined);
  // Only the most recently chosen file may be used; an earlier upload can finish later.
  const generation = useRef(0);

  async function upload(file: File | undefined) {
    const current = ++generation.current;
    const set = (next: CreativeUpload) => {
      if (current === generation.current) setState(next);
    };
    if (!file) return set({});
    const fingerprint = `${file.name}:${file.type}:${file.size}:${file.lastModified}`;
    // The same file chosen again after a failure continues its upload.
    if (request.current?.fingerprint !== fingerprint)
      request.current = { fingerprint, id: crypto.randomUUID() };
    set({ phase: "hashing" });
    try {
      const stored = await uploadCreativeFile(file, (phase) => set({ phase }), {
        clientRequestId: request.current.id,
      });
      set({ phase: "clean", stored: { name: file.name, ...stored } });
    } catch (error) {
      set({ error: error instanceof Error ? error.message : "The upload failed. Try again." });
    }
  }

  return [state, upload] as const;
}
