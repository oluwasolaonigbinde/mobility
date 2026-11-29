import { log } from "../log/logger";

/**
 * Temporary photos and artwork on the phone (contract §11 item 7). Every file the
 * Jobs screen writes, or is handed by the camera or gallery, is tracked here and
 * deleted after its upload, when the driver removes or replaces it, leaves Jobs or
 * comes back from the phone's PDF viewer, when its job card goes away, and on
 * sign-out or an account switch (`purgeTempFiles`). The folders
 * those files live in are emptied too once nothing in them is in use, which also
 * clears the camera's own intermediate copies and anything left by an app that was
 * stopped mid-upload.
 */

export type TempFolder = "photos" | "artwork";

export interface TempFileSystem {
  deleteFile(uri: string): void;
  emptyFolder(folder: TempFolder): void;
}

let fileSystem: TempFileSystem | null = null;
const live = new Map<string, TempFolder>();

export function setTempFileSystem(next: TempFileSystem | null): void {
  fileSystem = next;
}

export function trackTempFile(uri: string, folder: TempFolder): void {
  live.set(uri, folder);
}

function attempt(event: string, task: () => void): void {
  try {
    task();
  } catch {
    // Already gone, or its folder was emptied: nothing to keep, and no path is logged.
    log.warn(event);
  }
}

/** Deletes these files, then empties their folder if nothing else in it is in use. */
export function discardTempFiles(uris: readonly (string | undefined)[]): void {
  const folders = new Set<TempFolder>();
  for (const uri of uris) {
    if (!uri) continue;
    const folder = live.get(uri);
    if (folder) folders.add(folder);
    live.delete(uri);
    attempt("temp_file_delete_failed", () => fileSystem?.deleteFile(uri));
  }
  for (const folder of folders) {
    if (![...live.values()].includes(folder))
      attempt("temp_folder_purge_failed", () => fileSystem?.emptyFolder(folder));
  }
}

/** Sign-out, an account switch or a fresh start: nothing temporary survives. */
export function purgeTempFiles(): void {
  for (const uri of [...live.keys()]) attempt("temp_file_delete_failed", () => fileSystem?.deleteFile(uri));
  live.clear();
  for (const folder of ["photos", "artwork"] as const)
    attempt("temp_folder_purge_failed", () => fileSystem?.emptyFolder(folder));
}

/** For tests: the files still tracked. */
export function trackedTempFiles(): string[] {
  return [...live.keys()];
}
