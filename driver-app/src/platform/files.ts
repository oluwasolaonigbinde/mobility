import { fetch as expoFetch } from "expo/fetch";
import { Directory, File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { ARTWORK_EXTENSIONS, type ArtworkFetch, type JobArtworkFile } from "../jobs/artwork";
import type { PickedPhoto } from "../jobs/photo-upload";
import { trackTempFile, type TempFileSystem, type TempFolder } from "../jobs/temp-files";

/**
 * The phone's side of the Jobs screen's files: the camera and gallery, the app's
 * cache folders, hashing, the streaming `fetch` for artwork and the phone's viewer
 * for PDFs. Each binding is a direct pass-through; the rules live in `src/jobs`.
 */

// expo-image-picker writes every picked or taken photo under cache/ImagePicker.
const FOLDERS: Record<TempFolder, string> = { photos: "ImagePicker", artwork: "cardvert-artwork" };

export const expoTempFiles: TempFileSystem = {
  deleteFile(uri) {
    const file = new File(uri);
    if (file.exists) file.delete();
  },
  emptyFolder(folder) {
    const directory = new Directory(Paths.cache, FOLDERS[folder]);
    if (directory.exists) directory.delete();
  },
};

export const sha256File = (uri: string): Promise<string> => new File(uri).digest("SHA-256");

/** `expo/fetch` streams the body, so the 25 MB cap holds while reading. */
export const artworkFetch: ArtworkFetch = (url, init) =>
  // Its reply is a full streaming Response; `ArtworkReply` names only the parts used.
  expoFetch(url, init) as unknown as ReturnType<ArtworkFetch>;

/**
 * The storage POST. `globalThis.fetch` is `expo/fetch` in the app, which encodes a
 * FormData body itself: string fields, then the photo's `File` (`photoFileBody`),
 * read with `bytes()`. It cannot send React Native's `{ uri }` file part.
 */
export const storageFetch = (url: string, init: RequestInit) => globalThis.fetch(url, init);

/** The picked photo on disk, as the storage form's file part. */
export const photoFileBody = (uri: string): Blob => new File(uri);

export function writeArtworkFile(assignmentId: string, artwork: JobArtworkFile): string {
  const directory = new Directory(Paths.cache, FOLDERS.artwork);
  if (!directory.exists) directory.create({ intermediates: true });
  const file = new File(directory, `${assignmentId}-${Date.now()}.${ARTWORK_EXTENSIONS[artwork.mime] ?? "bin"}`);
  file.create({ overwrite: true });
  file.write(artwork.bytes);
  trackTempFile(file.uri, "artwork");
  return file.uri;
}

/** Hands a PDF to the phone's own viewer (Android ACTION_VIEW). */
export async function openInPhoneViewer(uri: string, mimeType: string): Promise<void> {
  await new File(uri).preview({ mimeType });
}

const TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export type PickResult = { photo: PickedPhoto } | { denied: true } | null;

/** Takes a photo with the camera or picks one from the gallery; null if cancelled. */
export async function pickPhoto(source: "camera" | "gallery"): Promise<PickResult> {
  if (source === "camera") {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { denied: true };
  }
  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ["images"],
    allowsEditing: false,
    allowsMultipleSelection: false,
    exif: false,
    base64: false,
    // The camera's photo is a JPEG either way. A gallery pick keeps its own bytes:
    // below 1 Android re-encodes it as JPEG but still reports the source type (e.g.
    // WebP), which the server's content check refuses.
    quality: source === "camera" ? 0.8 : 1,
  };
  const result =
    source === "camera"
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;
  trackTempFile(asset.uri, "photos");
  const name = asset.fileName?.replace(/[/\\\0]/g, "") || asset.uri.split("/").pop() || "photo.jpg";
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  const size = new File(asset.uri).size || asset.fileSize || 0;
  return {
    photo: { uri: asset.uri, name, type: asset.mimeType ?? TYPE_BY_EXTENSION[extension] ?? "", size },
  };
}
