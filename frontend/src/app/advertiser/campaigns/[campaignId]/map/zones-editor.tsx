"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Map as MapLibreMap, NavigationControl, type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { TerraDraw, TerraDrawPolygonMode } from "terra-draw";
import { TerraDrawMapLibreGLAdapter } from "terra-draw-maplibre-gl-adapter";
import type { components } from "@/lib/api/schema";
import {
  LOCAL_SCHEMATIC_STYLE,
  activeMapStyle,
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  ZONE_COLOR_VARS,
  zoneColors,
} from "@/lib/map/config";
import { geometryBounds, type ZoneGeometry } from "@/lib/zones/geometry";
import { formatCount } from "@/lib/format";
import { Panel } from "@/components/ui/panel";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { Field } from "@/components/ui/field";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { StatusChip } from "@/components/ui/status-chip";
import { createZoneAction, updateZoneAction, deleteZoneAction } from "./actions";
import { cx } from "@/lib/cx";

type Zone = components["schemas"]["CampaignZoneRead"];
type ZoneType = components["schemas"]["CampaignZoneType"];

const ZONE_TYPE_META: Record<ZoneType, { label: string; tone: "green" | "coral"; hint: string }> = {
  target: { label: "Main area", tone: "green", hint: "Where you'd like drivers to focus" },
  exclusion: { label: "Avoid", tone: "coral", hint: "Cars should avoid this area" },
};

const SOURCE_ID = "campaign-zones";

function zonesToFeatureCollection(zones: Zone[]) {
  return {
    type: "FeatureCollection" as const,
    features: zones.map((z) => ({
      type: "Feature" as const,
      properties: { id: z.id, zone_type: z.zone_type, name: z.name },
      geometry: z.geometry as unknown as ZoneGeometry,
    })),
  };
}

export function ZonesEditor({
  campaignId,
  zones: initialZones,
  editable,
  onZonesChange,
}: {
  campaignId: string;
  zones: Zone[];
  editable: boolean;
  /** Told of every change, by whoever shows this editor again later. */
  onZonesChange?: (zones: Zone[]) => void;
}) {
  const [zones, setZones] = useState(initialZones);
  useEffect(() => onZonesChange?.(zones), [zones, onZonesChange]);
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [campaignId]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const drawRef = useRef<TerraDraw | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const [pendingGeometry, setPendingGeometry] = useState<ZoneGeometry | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingZone, setConfirmingZone] = useState<Zone | null>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);
  // The name box sits under the map on a phone: bring it into view once the shape is closed.
  const nameNewArea = useCallback((input: HTMLInputElement | null) => {
    if (!input) return;
    input.focus({ preventScroll: true });
    input.scrollIntoView?.({ block: "center" });
  }, []);
  const [error, setError] = useState<string | undefined>();
  const [done, setDone] = useState<string | undefined>();
  const [saving, startTransition] = useTransition();

  // --- map lifecycle -------------------------------------------------------
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new MapLibreMap({
      container: containerRef.current,
      style: activeMapStyle(),
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      attributionControl: { compact: true },
    });
    map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    mapRef.current = map;
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => map.resize());
    observer?.observe(containerRef.current);
    let usingFallback = false;
    map.on("error", () => {
      if (usingFallback || drawRef.current) return;
      usingFallback = true;
      map.setStyle(LOCAL_SCHEMATIC_STYLE);
    });

    // Terra Draw needs the style fully loaded before it can attach layers.
    map.on("load", () => {
      map.resize();
      const draw = new TerraDraw({
        adapter: new TerraDrawMapLibreGLAdapter({ map }),
        modes: [new TerraDrawPolygonMode()],
      });
      draw.start();
      draw.setMode("static");
      drawRef.current = draw;

      draw.on("finish", (id) => {
        const snapshot = draw.getSnapshot();
        const feature = snapshot.find((f) => f.id === id);
        if (feature && feature.geometry.type === "Polygon") {
          setPendingGeometry(feature.geometry as ZoneGeometry);
          setDrawing(false);
          draw.setMode("static");
        }
      });

      setMapReady(true);
    });

    return () => {
      observer?.disconnect();
      drawRef.current?.stop();
      drawRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // --- render zones as colored fills --------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    const data = zonesToFeatureCollection(zones);
    const existing = map.getSource(SOURCE_ID) as GeoJSONSource | undefined;
    if (existing) {
      existing.setData(data);
      return;
    }

    const zc = zoneColors();
    map.addSource(SOURCE_ID, { type: "geojson", data });
    map.addLayer({
      id: `${SOURCE_ID}-fill`,
      type: "fill",
      source: SOURCE_ID,
      paint: {
        "fill-color": [
          "match",
          ["get", "zone_type"],
          "target",
          zc.target,
          "exclusion",
          zc.exclusion,
          zc.neutral,
        ],
        "fill-opacity": 0.22,
      },
    });
    map.addLayer({
      id: `${SOURCE_ID}-line`,
      type: "line",
      source: SOURCE_ID,
      paint: {
        "line-color": [
          "match",
          ["get", "zone_type"],
          "target",
          zc.target,
          "exclusion",
          zc.exclusion,
          zc.neutral,
        ],
        "line-width": 1.5,
      },
    });
    map.on("click", `${SOURCE_ID}-fill`, (e) => {
      const id = e.features?.[0]?.properties?.id as string | undefined;
      if (id) setSelectedId(id);
    });
    map.on("mouseenter", `${SOURCE_ID}-fill`, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", `${SOURCE_ID}-fill`, () => (map.getCanvas().style.cursor = ""));
  }, [zones, mapReady]);

  // Fit to existing zones once on load
  const fittedRef = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || fittedRef.current || zones.length === 0) return;
    fittedRef.current = true;
    const bounds = zones
      .map((z) => geometryBounds(z.geometry as unknown as ZoneGeometry))
      .reduce(([w1, s1, e1, n1], [w2, s2, e2, n2]) => [
        Math.min(w1, w2),
        Math.min(s1, s2),
        Math.max(e1, e2),
        Math.max(n1, n2),
      ]);
    map.fitBounds(bounds as [number, number, number, number], { padding: 60, duration: 0 });
  }, [zones, mapReady]);

  // --- interactions --------------------------------------------------------
  function startDrawing() {
    if (unknownOutcome || saving) return;
    setError(undefined);
    setDone(undefined);
    setPendingGeometry(null);
    setDrawing(true);
    drawRef.current?.setMode("polygon");
  }

  function cancelDrawing() {
    setDrawing(false);
    setPendingGeometry(null);
    drawRef.current?.setMode("static");
    drawRef.current?.clear();
  }

  const zoomToZone = useCallback((zone: Zone) => {
    const map = mapRef.current;
    if (!map) return;
    map.fitBounds(geometryBounds(zone.geometry as unknown as ZoneGeometry), {
      padding: 80,
      duration: 500,
    });
  }, []);

  function saveNewZone(formData: FormData) {
    if (!pendingGeometry || unknownOutcome || saving) return;
    const name = String(formData.get("name") ?? "").trim();
    const zoneType = String(formData.get("zone_type") ?? "target") as ZoneType;
    setError(undefined);
    startTransition(async () => {
      const result = await createZoneAction({
        campaignId,
        name,
        zoneType,
        geometry: pendingGeometry,
      });
      if (!mounted.current) return;
      if (result.error || !result.zone || result.zone.campaign_id !== campaignId) {
        setError(result.error);
        setUnknownOutcome(Boolean(result.unknownOutcome || !result.error));
      } else {
        setZones((current) =>
          current.some((zone) => zone.id === result.zone!.id)
            ? current
            : [...current, result.zone!],
        );
        setPendingGeometry(null);
        drawRef.current?.clear();
        setDone("Area saved.");
      }
    });
  }

  function saveZoneEdit(zone: Zone, formData: FormData) {
    if (unknownOutcome || saving) return;
    const name = String(formData.get("name") ?? "").trim();
    const zoneType = String(formData.get("zone_type") ?? zone.zone_type) as ZoneType;
    setError(undefined);
    startTransition(async () => {
      const result = await updateZoneAction({ campaignId, zoneId: zone.id, name, zoneType });
      if (!mounted.current) return;
      if (
        result.error ||
        !result.zone ||
        result.zone.id !== zone.id ||
        result.zone.campaign_id !== campaignId
      ) {
        setError(result.error);
        setUnknownOutcome(Boolean(result.unknownOutcome || !result.error));
      } else {
        setZones((current) => current.map((item) => (item.id === zone.id ? result.zone! : item)));
        setEditingId(null);
        setDone("Area saved.");
      }
    });
  }

  function removeZone(zone: Zone, trigger: HTMLButtonElement) {
    if (unknownOutcome || saving) return;
    deleteTriggerRef.current = trigger;
    setConfirmingZone(zone);
  }

  function confirmRemoveZone(zone: Zone) {
    if (unknownOutcome || saving) return;
    setConfirmingZone(null);
    setError(undefined);
    setDone(undefined);
    startTransition(async () => {
      const result = await deleteZoneAction({ campaignId, zoneId: zone.id });
      if (!mounted.current) return;
      if (result.error) {
        setError(result.error);
        setUnknownOutcome(Boolean(result.unknownOutcome));
      } else {
        setZones((current) => current.filter((item) => item.id !== zone.id));
        setDone("Area deleted.");
      }
    });
  }

  const typeFields = (defaults?: Zone) => (
    <div className="flex gap-2" role="radiogroup" aria-label="Area type">
      {(Object.keys(ZONE_TYPE_META) as ZoneType[]).map((t) => (
        <label
          key={t}
          className="border-edge bg-raised hover:border-edge-strong has-checked:border-amber/60 has-checked:bg-amber/10 flex-1 cursor-pointer rounded-lg border p-2.5 transition-colors"
        >
          <input
            type="radio"
            name="zone_type"
            value={t}
            defaultChecked={(defaults?.zone_type ?? "target") === t}
            className="sr-only"
          />
          <span className="block text-xs font-medium">{ZONE_TYPE_META[t].label}</span>
          <span className="micro text-faint mt-0.5 block">{ZONE_TYPE_META[t].hint}</span>
        </label>
      ))}
    </div>
  );

  return (
    <div>
      {unknownOutcome ? (
        <p role="alert" className="mb-4 text-sm">
          Your last area change couldn’t be confirmed.{" "}
          <button
            type="button"
            className="text-green underline"
            onClick={() => window.location.reload()}
          >
            Reload areas to check
          </button>
        </p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-3">
        {/* Map */}
        <Panel className="relative overflow-hidden lg:col-span-2">
          <div className="relative">
            <div
              ref={containerRef}
              className="h-[380px] w-full sm:h-[520px]"
              data-testid="zones-map"
            />
            {editable && !drawing && !pendingGeometry ? (
              <Button
                type="button"
                disabled={unknownOutcome || saving}
                onClick={startDrawing}
                className="absolute top-3 left-3 z-10"
              >
                Draw area
              </Button>
            ) : null}
            {/* Legend */}
            <div className="micro bg-bg/85 absolute bottom-10 left-3 z-10 flex gap-3 rounded-lg px-3 py-2 backdrop-blur">
              {(Object.keys(ZONE_TYPE_META) as ZoneType[]).map((t) => (
                <span key={t} className="flex items-center gap-1.5">
                  <span
                    className="inline-block size-2.5 rounded-sm"
                    style={{ background: ZONE_COLOR_VARS[t] }}
                    aria-hidden
                  />
                  {ZONE_TYPE_META[t].label}
                </span>
              ))}
            </div>
          </div>
          {/* Under the map on a phone, where it would cover the zoom buttons. */}
          {drawing ? (
            <div className="sm:bg-bg/90 flex items-center justify-between gap-3 p-3 sm:absolute sm:top-3 sm:left-3 sm:z-10 sm:rounded-lg sm:p-2 sm:pl-3">
              <p className="text-sm">Tap to add points. Tap the first point to finish.</p>
              <Button type="button" variant="ghost" onClick={cancelDrawing}>
                Cancel
              </Button>
            </div>
          ) : null}
        </Panel>

        {/* Side panel */}
        <div className="flex flex-col gap-4">
          {editable && pendingGeometry ? (
            <Panel className="border-amber/40 p-5">
              <h2 className="mb-3 font-semibold">New area</h2>
              <form action={saveNewZone} className="flex flex-col gap-3">
                <Field
                  ref={nameNewArea}
                  label="Area name"
                  name="name"
                  required
                  placeholder="e.g. Wuse II"
                />
                {typeFields()}
                <div className="flex gap-2">
                  <Button type="submit" disabled={saving || unknownOutcome} className="flex-1">
                    {saving ? "Saving…" : "Save area"}
                  </Button>
                  <Button type="button" variant="ghost" onClick={cancelDrawing}>
                    Cancel
                  </Button>
                </div>
              </form>
            </Panel>
          ) : null}

          {error ? (
            <p
              role="alert"
              className="border-coral/40 bg-coral/10 text-coral rounded-lg border px-3.5 py-2.5 text-sm"
            >
              {error}
            </p>
          ) : done ? (
            <Done>{done}</Done>
          ) : null}

          <ConfirmationDialog
            open={Boolean(confirmingZone)}
            onOpenChange={(open) => {
              if (!open) setConfirmingZone(null);
            }}
            title={`Delete ${confirmingZone?.name ?? "area"}?`}
            description="You can't undo this."
            cancelLabel="Keep area"
            confirmLabel="Delete area"
            onConfirm={() => {
              if (confirmingZone) confirmRemoveZone(confirmingZone);
            }}
            returnFocusRef={deleteTriggerRef}
            pending={saving}
          />

          <Panel className="overflow-hidden">
            <h2 className="border-edge border-b px-5 py-3.5 text-base font-semibold">Areas</h2>
            {zones.length === 0 ? (
              <p className="text-muted px-5 py-8 text-center text-sm">
                {editable
                  ? "No areas yet. Draw your first main area on the map."
                  : "No areas recorded."}
              </p>
            ) : (
              <ul className="divide-edge/60 max-h-[440px] divide-y overflow-y-auto">
                {zones.map((zone) => (
                  <li
                    key={zone.id}
                    className={cx("px-5 py-3.5", selectedId === zone.id && "bg-raised/60")}
                  >
                    {editable && editingId === zone.id ? (
                      <form
                        action={(fd) => saveZoneEdit(zone, fd)}
                        className="flex flex-col gap-2.5"
                      >
                        <Field label="Area name" name="name" defaultValue={zone.name} required />
                        {typeFields(zone)}
                        <div className="flex gap-2">
                          <Button
                            type="submit"
                            disabled={saving || unknownOutcome}
                            className="flex-1"
                          >
                            {saving ? "Saving…" : "Save"}
                          </Button>
                          <Button type="button" variant="ghost" onClick={() => setEditingId(null)}>
                            Cancel
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedId(zone.id);
                            zoomToZone(zone);
                          }}
                          className="min-h-11 w-full text-left text-base font-medium [overflow-wrap:anywhere]"
                        >
                          {zone.name}
                        </button>
                        <div className="flex flex-wrap items-center gap-3">
                          <StatusChip tone={ZONE_TYPE_META[zone.zone_type].tone}>
                            {ZONE_TYPE_META[zone.zone_type].label}
                          </StatusChip>
                          <span className="text-muted text-sm">
                            {formatCount(Number(zone.area_sq_m) / 1e6)} km²
                          </span>
                        </div>
                        {editable ? (
                          <div className="mt-3 flex gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={unknownOutcome || saving}
                              onClick={() => {
                                setDone(undefined);
                                setEditingId(zone.id);
                              }}
                            >
                              Edit
                            </Button>
                            <Button
                              type="button"
                              variant="danger"
                              disabled={unknownOutcome || saving}
                              onClick={(event) => removeZone(zone, event.currentTarget)}
                              aria-label={`Delete ${zone.name}`}
                            >
                              Delete
                            </Button>
                          </div>
                        ) : null}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
