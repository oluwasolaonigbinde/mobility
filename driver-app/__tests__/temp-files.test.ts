import {
  discardTempFiles,
  purgeTempFiles,
  setTempFileSystem,
  trackTempFile,
  trackedTempFiles,
} from "../src/jobs/temp-files";
import { setLogSink, type LogFields } from "../src/log/logger";

/** Temporary photos and artwork are deleted after upload, cancel or an account switch (§11 item 7). */

const fs = { deleteFile: jest.fn(), emptyFolder: jest.fn() };
const logged: { event: string; fields: LogFields }[] = [];

beforeEach(() => {
  purgeTempFiles();
  fs.deleteFile.mockReset();
  fs.emptyFolder.mockReset();
  logged.length = 0;
  setLogSink((_level, event, fields) => logged.push({ event, fields }));
  setTempFileSystem(fs);
});
afterAll(() => {
  setTempFileSystem(null);
  setLogSink(null);
});

it("deletes a discarded photo and empties its folder once nothing in it is in use", () => {
  trackTempFile("file:///cache/ImagePicker/a.jpg", "photos");
  trackTempFile("file:///cache/ImagePicker/b.jpg", "photos");
  trackTempFile("file:///cache/cardvert-artwork/job.png", "artwork");

  discardTempFiles(["file:///cache/ImagePicker/a.jpg"]);
  expect(fs.deleteFile).toHaveBeenCalledWith("file:///cache/ImagePicker/a.jpg");
  expect(fs.emptyFolder).not.toHaveBeenCalled();

  discardTempFiles(["file:///cache/ImagePicker/b.jpg", undefined]);
  expect(fs.emptyFolder).toHaveBeenCalledWith("photos");
  expect(fs.emptyFolder).not.toHaveBeenCalledWith("artwork");
  expect(trackedTempFiles()).toEqual(["file:///cache/cardvert-artwork/job.png"]);
});

it("deletes everything and empties both folders on sign-out or an account switch", () => {
  trackTempFile("file:///cache/ImagePicker/a.jpg", "photos");
  trackTempFile("file:///cache/cardvert-artwork/job.pdf", "artwork");
  purgeTempFiles();
  expect(fs.deleteFile.mock.calls).toEqual([
    ["file:///cache/ImagePicker/a.jpg"],
    ["file:///cache/cardvert-artwork/job.pdf"],
  ]);
  expect(fs.emptyFolder.mock.calls).toEqual([["photos"], ["artwork"]]);
  expect(trackedTempFiles()).toEqual([]);
});

it("keeps going when a file is already gone, and never logs its path", () => {
  fs.deleteFile.mockImplementation(() => {
    throw new Error("file:///cache/ImagePicker/a.jpg does not exist");
  });
  fs.emptyFolder.mockImplementation(() => {
    throw new Error("busy");
  });
  trackTempFile("file:///cache/ImagePicker/a.jpg", "photos");
  expect(() => discardTempFiles(["file:///cache/ImagePicker/a.jpg"])).not.toThrow();
  expect(() => purgeTempFiles()).not.toThrow();
  expect(logged.map((entry) => entry.event)).toEqual([
    "temp_file_delete_failed",
    "temp_folder_purge_failed",
    "temp_folder_purge_failed",
    "temp_folder_purge_failed",
  ]);
  expect(JSON.stringify(logged)).not.toContain("ImagePicker");
});

it("does nothing before the phone's file system is bound", () => {
  setTempFileSystem(null);
  trackTempFile("file:///cache/ImagePicker/a.jpg", "photos");
  expect(() => purgeTempFiles()).not.toThrow();
  expect(fs.deleteFile).not.toHaveBeenCalled();
});
