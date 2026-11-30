import { useCallback, useEffect, useRef, useState } from "react";
import { discardTempFiles } from "../../jobs/temp-files";
import type { PickedDocument } from "../../profile/document-upload";

/**
 * The files chosen in one onboarding form (contract §11 item 7). A camera photo, or the
 * app's copy of a file whose size the phone didn't report, is the app's own and is
 * deleted once the form's uploads are done, when it is removed or replaced, after a
 * send, and when the form goes away (after a send still running has finished). A file
 * read in place from the phone's files is the applicant's own and is never deleted.
 */
export function useFormFiles<K extends string>() {
  const [files, setFiles] = useState<Partial<Record<K, PickedDocument>>>({});
  const latest = useRef(files);
  latest.current = files;
  // The app's own copies already deleted: their bytes are gone, the choice stays for retries.
  const discarded = useRef(new Set<string>());
  const sending = useRef(false);
  const leftWhileSending = useRef(false);

  const discard = useCallback((documents: (PickedDocument | undefined)[]) => {
    const own = documents.filter((document): document is PickedDocument => !!document?.temporary);
    for (const document of own) discarded.current.add(document.uri);
    discardTempFiles(own.map((document) => document.uri));
  }, []);

  useEffect(
    () => () => {
      if (sending.current) leftWhileSending.current = true;
      else discard(Object.values(latest.current));
    },
    [discard],
  );

  return {
    files,
    /** Chooses, replaces or (with undefined) removes one file. */
    set(key: K, document: PickedDocument | undefined) {
      const previous = latest.current[key];
      if (previous && previous.uri !== document?.uri) discard([previous]);
      setFiles((current) => ({ ...current, [key]: document }));
    },
    /** Every upload is on Cardvert: the app's copies go; a retry reuses the stored ids. */
    discardUploaded() {
      discard(Object.values(latest.current));
    },
    /** After a send: nothing chosen is kept. */
    clear() {
      discard(Object.values(latest.current));
      setFiles({});
    },
    /** The uploads were dropped (another car chosen): a copy already deleted must be chosen again. */
    dropDiscarded() {
      setFiles((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([, document]) => !discarded.current.has((document as PickedDocument | undefined)?.uri ?? ""),
          ),
        ) as Partial<Record<K, PickedDocument>>,
      );
    },
    /** Runs a send; if the form went away meanwhile, its files are deleted once the send has finished. */
    async sending<T>(send: () => Promise<T>): Promise<T> {
      sending.current = true;
      try {
        return await send();
      } finally {
        sending.current = false;
        if (leftWhileSending.current) {
          leftWhileSending.current = false;
          discard(Object.values(latest.current));
        }
      }
    },
  };
}
