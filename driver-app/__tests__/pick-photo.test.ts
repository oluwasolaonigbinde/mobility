jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));
jest.mock("expo-file-system", () => ({
  // The file on disk is 3000 bytes; the size is read from it, not from the picker.
  File: class {
    // The phone's files picker (`File.pickFileAsync`), answered per test.
    static pickFileAsync = jest.fn();
    uri: string;
    constructor(directory: { uri?: string } | string, name?: string) {
      this.uri = typeof directory === "string" ? directory : `${directory.uri}/${name}`;
    }
    get size() {
      return 3000;
    }
  },
  Directory: class {
    uri = "file:///cache/ImagePicker";
    exists = true;
  },
  Paths: {},
}));
jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));

import * as ImagePicker from "expo-image-picker";
import { purgeTempFiles, setTempFileSystem, trackedTempFiles } from "../src/jobs/temp-files";
import { File } from "expo-file-system";
import { pickDocument, pickPhoto } from "../src/platform/files";

/**
 * The camera and gallery options. A gallery photo keeps its own bytes (quality 1):
 * below 1 Android re-encodes it as JPEG while still reporting its source type, and the
 * server refuses a WebP that is really a JPEG. The camera's JPEG may be compressed.
 */

const camera = ImagePicker.launchCameraAsync as jest.Mock;
const gallery = ImagePicker.launchImageLibraryAsync as jest.Mock;
const picked = (uri: string, mimeType: string, fileName: string) => ({
  canceled: false,
  assets: [{ uri, mimeType, fileName, fileSize: 2000 }],
});

beforeEach(() => {
  setTempFileSystem({ deleteFile: jest.fn(), emptyFolder: jest.fn() });
  purgeTempFiles();
});
afterAll(() => setTempFileSystem(null));

it("keeps a gallery photo's own bytes and type", async () => {
  gallery.mockResolvedValue(picked("file:///cache/ImagePicker/a.webp", "image/webp", "a.webp"));
  await expect(pickPhoto("gallery")).resolves.toEqual({
    photo: { uri: "file:///cache/ImagePicker/a.webp", name: "a.webp", type: "image/webp", size: 3000 },
  });
  expect(gallery).toHaveBeenCalledWith(expect.objectContaining({ quality: 1, allowsEditing: false }));
  expect(trackedTempFiles()).toEqual(["file:///cache/ImagePicker/a.webp"]);
});

it("compresses the camera's JPEG", async () => {
  camera.mockResolvedValue(picked("file:///cache/ImagePicker/b.jpg", "image/jpeg", "b.jpg"));
  await expect(pickPhoto("camera")).resolves.toEqual({
    photo: { uri: "file:///cache/ImagePicker/b.jpg", name: "b.jpg", type: "image/jpeg", size: 3000 },
  });
  expect(camera).toHaveBeenCalledWith(expect.objectContaining({ quality: 0.8 }));
});

describe("documents", () => {
  const files = (File as unknown as { pickFileAsync: jest.Mock }).pickFileAsync;

  it("takes a document photo as the app's own temporary copy", async () => {
    camera.mockResolvedValue(picked("file:///cache/ImagePicker/licence.jpg", "image/jpeg", "licence.jpg"));
    await expect(pickDocument("camera")).resolves.toEqual({
      document: {
        uri: "file:///cache/ImagePicker/licence.jpg",
        name: "licence.jpg",
        type: "image/jpeg",
        size: 3000,
        temporary: true,
      },
    });
    expect(trackedTempFiles()).toEqual(["file:///cache/ImagePicker/licence.jpg"]);
  });

  it("reads a chosen PDF in place: not copied, not tracked for deletion", async () => {
    files.mockResolvedValue({
      canceled: false,
      result: { uri: "content://downloads/document/42", name: "licence.pdf", type: "application/pdf", size: 5000 },
    });
    await expect(pickDocument("files")).resolves.toEqual({
      document: {
        uri: "content://downloads/document/42",
        name: "licence.pdf",
        type: "application/pdf",
        size: 5000,
        temporary: false,
      },
    });
    expect(files).toHaveBeenCalledWith({ mimeTypes: ["application/pdf", "image/jpeg", "image/png", "image/webp"] });
    expect(trackedTempFiles()).toEqual([]);
  });

  it("copies a file whose app reports no size, measures the copy and tracks it for deletion", async () => {
    const copy = jest.fn(async () => undefined);
    files.mockResolvedValue({
      canceled: false,
      result: { uri: "content://cloud/document/7", name: "licence.pdf", type: "application/pdf", size: 0, copy },
    });
    const now = jest.spyOn(Date, "now").mockReturnValue(1700000000000);
    const result = await pickDocument("files");
    now.mockRestore();
    const uri = "file:///cache/ImagePicker/document-1700000000000-licence.pdf";
    expect(result).toEqual({
      document: { uri, name: "licence.pdf", type: "application/pdf", size: 3000, temporary: true },
    });
    expect(copy).toHaveBeenCalledWith(expect.objectContaining({ uri }));
    expect(trackedTempFiles()).toEqual([uri]);
  });

  it("deletes a partial copy when reading the file fails", async () => {
    const copy = jest.fn(async () => {
      throw new Error("read failed");
    });
    files.mockResolvedValue({
      canceled: false,
      result: { uri: "content://cloud/document/8", name: "licence.pdf", type: "application/pdf", size: 0, copy },
    });
    await expect(pickDocument("files")).rejects.toThrow("read failed");
    expect(trackedTempFiles()).toEqual([]);
  });

  it("returns nothing when the driver cancels, and keeps an unknown type for the size and type check", async () => {
    files.mockResolvedValueOnce({ canceled: true });
    await expect(pickDocument("files")).resolves.toBeNull();
    files.mockResolvedValueOnce({
      canceled: false,
      result: { uri: "content://downloads/document/43", name: "a/b.bin", type: null, size: 10 },
    });
    await expect(pickDocument("files")).resolves.toEqual({
      document: { uri: "content://downloads/document/43", name: "ab.bin", type: "", size: 10, temporary: false },
    });
  });
});
