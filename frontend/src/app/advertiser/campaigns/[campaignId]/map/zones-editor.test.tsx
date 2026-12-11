import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mapConstructor = vi.hoisted(() => vi.fn());
const navigationControl = vi.hoisted(() => vi.fn());
const drawConstructor = vi.hoisted(() => vi.fn());
const adapterConstructor = vi.hoisted(() => vi.fn());
const mapHandlers = vi.hoisted(() => new Map<string, () => void>());
const deleteZoneAction = vi.hoisted(() => vi.fn());
const drawHandlers = vi.hoisted(() => new Map<string, (id: string) => void>());
const createZoneAction = vi.hoisted(() => vi.fn());
const updateZoneAction = vi.hoisted(() => vi.fn());
const activeStyle = vi.hoisted(() =>
  vi.fn((): string | object => "https://cardvert.example.com/map/style.json"),
);

vi.mock("maplibre-gl", () => ({
  Map: mapConstructor,
  NavigationControl: navigationControl,
  addProtocol: vi.fn(),
}));
vi.mock("terra-draw", () => ({
  TerraDraw: drawConstructor,
  TerraDrawPolygonMode: vi.fn(),
}));
vi.mock("terra-draw-maplibre-gl-adapter", () => ({
  TerraDrawMapLibreGLAdapter: adapterConstructor,
}));
vi.mock("@/lib/map/config", () => ({
  activeMapStyle: activeStyle,
  LOCAL_SCHEMATIC_STYLE: { version: 8, sources: {}, layers: [] },
  DEFAULT_CENTER: [7.49, 9.07],
  DEFAULT_ZOOM: 11,
  ZONE_COLOR_VARS: {
    target: "var(--color-amber)",
    exclusion: "var(--color-coral)",
  },
  zoneColors: () => ({
    target: "#f90",
    exclusion: "#f66",
    neutral: "#999",
  }),
}));
vi.mock("./actions", () => ({
  createZoneAction,
  updateZoneAction,
  deleteZoneAction,
}));

import { ZonesEditor } from "./zones-editor";

const zone = {
  id: "00000000-0000-4000-8000-000000000001",
  campaign_id: "00000000-0000-4000-8000-000000000002",
  name: "Central Abuja",
  description: null,
  zone_type: "target" as const,
  area_sq_m: "1000000.00",
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [7.4, 9.0],
        [7.5, 9.0],
        [7.5, 9.1],
        [7.4, 9.0],
      ],
    ],
  },
  created_at: "2026-08-01T00:00:00Z",
  updated_at: "2026-08-01T00:00:00Z",
};

function fakeMap(source?: { setData: ReturnType<typeof vi.fn> }) {
  return {
    addControl: vi.fn(),
    addLayer: vi.fn(),
    addSource: vi.fn(),
    fitBounds: vi.fn(),
    getCanvas: vi.fn(() => ({ style: { cursor: "" } })),
    getSource: vi.fn(() => source),
    on: vi.fn((event: string, layerOrHandler: string | (() => void), handler?: () => void) => {
      mapHandlers.set(event, typeof layerOrHandler === "function" ? layerOrHandler : handler!);
    }),
    remove: vi.fn(),
    resize: vi.fn(),
    setStyle: vi.fn(),
  };
}

function fakeDraw() {
  return {
    clear: vi.fn(),
    getSnapshot: vi.fn(() => [{ id: "drawing", geometry: zone.geometry }]),
    on: vi.fn((event: string, handler: (id: string) => void) => drawHandlers.set(event, handler)),
    setMode: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

describe("ZonesEditor MapLibre compatibility", () => {
  it("uses the schematic when no map is configured", () => {
    const style = { version: 8, sources: {}, layers: [] };
    activeStyle.mockReturnValueOnce(style);
    mapConstructor.mockImplementation(function () {
      return fakeMap();
    });
    render(<ZonesEditor editable campaignId={zone.campaign_id} zones={[]} />);
    expect(mapConstructor.mock.calls[0]![0].style).toEqual(style);
  });
  beforeEach(() => {
    mapHandlers.clear();
    drawHandlers.clear();
    createZoneAction.mockReset();
    mapConstructor.mockReset();
    navigationControl.mockReset();
    drawConstructor.mockReset();
    adapterConstructor.mockReset();
    deleteZoneAction.mockReset();
    deleteZoneAction.mockResolvedValue({});
  });

  it("keeps the map and areas readable without mutation controls", () => {
    mapConstructor.mockImplementation(function () {
      return fakeMap();
    });
    render(<ZonesEditor campaignId={zone.campaign_id} zones={[zone]} editable={false} />);
    expect(screen.getByText(zone.name)).toBeVisible();
    expect(screen.getByText("Your saved campaign areas.")).toBeVisible();
    expect(screen.queryByText("Draw your areas on this simple preview map.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Draw area" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: `Delete ${zone.name}` })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("initializes the v6 named exports and attaches TerraDraw after map load", () => {
    const map = fakeMap();
    const draw = fakeDraw();
    mapConstructor.mockImplementation(function () {
      return map;
    });
    drawConstructor.mockImplementation(function () {
      return draw;
    });

    render(<ZonesEditor editable campaignId={zone.campaign_id} zones={[zone]} />);

    expect(mapConstructor).toHaveBeenCalledOnce();
    expect(mapConstructor.mock.calls[0]![0].style).toBe(
      "https://cardvert.example.com/map/style.json",
    );
    act(() => mapHandlers.get("error")?.());
    expect(map.setStyle).toHaveBeenCalledWith({ version: 8, sources: {}, layers: [] });
    expect(navigationControl).toHaveBeenCalledWith({ showCompass: false });
    expect(map.addControl).toHaveBeenCalledWith(navigationControl.mock.instances[0], "top-right");

    act(() => mapHandlers.get("load")?.());

    expect(adapterConstructor).toHaveBeenCalledWith({ map });
    expect(map.resize).toHaveBeenCalled();
    expect(draw.start).toHaveBeenCalledOnce();
    expect(map.addSource).toHaveBeenCalledOnce();
    expect(map.addLayer).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("zones-map")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete Central Abuja" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Delete Central Abuja?");
    fireEvent.click(screen.getByRole("button", { name: "Keep area" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("updates an existing v6 GeoJSON source instead of replacing it", () => {
    const source = { setData: vi.fn() };
    const map = fakeMap(source);
    mapConstructor.mockImplementation(function () {
      return map;
    });
    drawConstructor.mockImplementation(function () {
      return fakeDraw();
    });

    render(<ZonesEditor editable campaignId={zone.campaign_id} zones={[zone]} />);
    act(() => mapHandlers.get("load")?.());

    expect(source.setData).toHaveBeenCalledOnce();
    expect(map.addSource).not.toHaveBeenCalled();
  });

  it("confirms deletion once and surfaces a refusal", async () => {
    deleteZoneAction.mockResolvedValue({ error: "Zone changed elsewhere" });
    const map = fakeMap();
    mapConstructor.mockImplementation(function () {
      return map;
    });
    drawConstructor.mockImplementation(function () {
      return fakeDraw();
    });

    render(<ZonesEditor editable campaignId={zone.campaign_id} zones={[zone]} />);
    act(() => mapHandlers.get("load")?.());

    fireEvent.click(screen.getByRole("button", { name: "Delete Central Abuja" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));

    await waitFor(() =>
      expect(deleteZoneAction).toHaveBeenCalledWith({
        campaignId: zone.campaign_id,
        zoneId: zone.id,
      }),
    );
    expect(deleteZoneAction).toHaveBeenCalledOnce();
    expect(await screen.findByRole("alert")).toHaveTextContent("Zone changed elsewhere");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
  it("opens an area for editing and closes it again without saving", () => {
    mapConstructor.mockImplementation(function () {
      return fakeMap();
    });
    drawConstructor.mockImplementation(function () {
      return fakeDraw();
    });
    render(<ZonesEditor editable campaignId={zone.campaign_id} zones={[zone]} />);
    fireEvent.click(screen.getByRole("button", { name: /^Central Abuja/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByDisplayValue("Central Abuja")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByDisplayValue("Central Abuja")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit" })).toBeVisible();
  });
  it("saves a renamed area and shows the new name", async () => {
    updateZoneAction.mockResolvedValue({ zone: { ...zone, name: "Wuse II" } });
    mapConstructor.mockImplementation(function () {
      return fakeMap();
    });
    drawConstructor.mockImplementation(function () {
      return fakeDraw();
    });
    render(<ZonesEditor editable campaignId={zone.campaign_id} zones={[zone]} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByDisplayValue("Central Abuja"), { target: { value: " Wuse II " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(updateZoneAction).toHaveBeenCalledWith(
        expect.objectContaining({ campaignId: zone.campaign_id, zoneId: zone.id, name: "Wuse II" }),
      ),
    );
    expect(await screen.findByRole("button", { name: /^Wuse II/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
  it("keeps the edit open and says why when a rename is refused", async () => {
    updateZoneAction.mockResolvedValue({ error: "Name already used" });
    mapConstructor.mockImplementation(function () {
      return fakeMap();
    });
    drawConstructor.mockImplementation(function () {
      return fakeDraw();
    });
    render(<ZonesEditor editable campaignId={zone.campaign_id} zones={[zone]} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Name already used");
  });
  it("removes a confirmed deleted area from the local list", async () => {
    mapConstructor.mockImplementation(function () {
      return fakeMap();
    });
    drawConstructor.mockImplementation(function () {
      return fakeDraw();
    });
    render(<ZonesEditor editable campaignId={zone.campaign_id} zones={[zone]} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete Central Abuja" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm deletion" }));
    await screen.findByText("No areas yet. Draw your first main area on the map.");
    expect(screen.queryByRole("button", { name: "Delete Central Abuja" })).toBeNull();
  });
  it("blocks repeated non-idempotent area creation after an unknown result until inspection", async () => {
    createZoneAction.mockResolvedValue({ unknownOutcome: true, error: "Area save not confirmed" });
    mapConstructor.mockImplementation(function () {
      return fakeMap();
    });
    drawConstructor.mockImplementation(function () {
      return fakeDraw();
    });
    render(<ZonesEditor editable campaignId={zone.campaign_id} zones={[]} />);
    act(() => mapHandlers.get("load")?.());
    fireEvent.click(screen.getByRole("button", { name: "Draw area" }));
    act(() => drawHandlers.get("finish")?.("drawing"));
    fireEvent.change(screen.getByPlaceholderText("Area name, e.g. Wuse II"), {
      target: { value: "Wuse" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save area" }));
    expect(
      await screen.findByRole("button", { name: "Reload areas to check" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Save area" })).toBeDisabled());
    expect(createZoneAction).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("No areas yet. Draw your first main area on the map."),
    ).toBeInTheDocument();
  });
  it("does not apply a late created area to a different campaign after remount", async () => {
    let finish!: (value: { zone: typeof zone }) => void;
    createZoneAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mapConstructor.mockImplementation(function () {
      return fakeMap();
    });
    drawConstructor.mockImplementation(function () {
      return fakeDraw();
    });
    const view = render(
      <ZonesEditor editable key={zone.campaign_id} campaignId={zone.campaign_id} zones={[]} />,
    );
    act(() => mapHandlers.get("load")?.());
    fireEvent.click(screen.getByRole("button", { name: "Draw area" }));
    act(() => drawHandlers.get("finish")?.("drawing"));
    fireEvent.change(screen.getByPlaceholderText("Area name, e.g. Wuse II"), {
      target: { value: zone.name },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save area" }));
    view.rerender(<ZonesEditor editable key="other" campaignId="other" zones={[]} />);
    await act(async () => finish({ zone }));
    expect(screen.queryByRole("button", { name: zone.name })).toBeNull();
  });
});

it("keeps an empty read-only map honest without drawing instructions", () => {
  mapConstructor.mockImplementation(function () {
    return fakeMap();
  });
  render(<ZonesEditor campaignId={zone.campaign_id} zones={[]} editable={false} />);
  expect(screen.getByText("Your saved campaign areas.")).toBeVisible();
  expect(screen.getByText("No areas recorded.")).toBeVisible();
  expect(screen.queryByText(/Draw your/)).not.toBeInTheDocument();
});
