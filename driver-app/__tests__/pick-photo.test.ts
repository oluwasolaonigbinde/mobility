jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));
jest.mock("expo-file-system", () => ({
  // The file on disk is 3000 bytes; the size is read from it, not from the picker.
  File: class {
    get size() {
      return 3000;
    }
  },
  Directory: class {},
  Paths: {},
}));
jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));

import * as ImagePicker from "expo-image-picker";
import { purgeTempFiles, setTempFileSystem, trackedTempFiles } from "../src/jobs/temp-files";
import { pickPhoto } from "../src/platform/files";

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
