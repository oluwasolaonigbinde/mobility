"use client";

import { useEffect, useState } from "react";
import { createDocumentUploads } from "./document-upload";

/** Each mounted form owns its private progress; no browser storage is involved. */
export function useDocumentUploads() {
  const [uploads] = useState(() => createDocumentUploads<File>(() => crypto.randomUUID()));
  useEffect(() => {
    uploads.activate();
    const logout = () => uploads.deactivate();
    window.addEventListener("cardvert-driver-logout", logout);
    return () => {
      uploads.deactivate();
      window.removeEventListener("cardvert-driver-logout", logout);
    };
  }, [uploads]);
  return uploads;
}
