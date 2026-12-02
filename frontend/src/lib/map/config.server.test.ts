// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
const workerURL = vi.hoisted(() => vi.fn());
const addProtocol = vi.hoisted(() => vi.fn());
vi.mock("maplibre-gl", () => ({ setWorkerUrl: workerURL, addProtocol }));
import { MAP_WORKER_URL } from "./config";

describe("map configuration on the server", () => {
  it("leaves the browser-only worker and pmtiles protocol alone when there is no window", () => {
    expect(MAP_WORKER_URL).toMatch(/^\/maplibre\//);
    expect(workerURL).not.toHaveBeenCalled();
    expect(addProtocol).not.toHaveBeenCalled();
  });
});
