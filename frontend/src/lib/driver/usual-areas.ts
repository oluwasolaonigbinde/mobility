import { z } from "zod";
import type { components } from "@/lib/api/schema";

/**
 * Where a driver usually drives, shared by the website and the driver app. The API owns
 * the list of districts; this adds only the name shown for each, and stops compiling when
 * the two differ.
 */
export type District = components["schemas"]["District"];

export const DISTRICT_NAMES: Readonly<Record<District, string>> = {
  apo: "Apo",
  asokoro: "Asokoro",
  central_area: "Central Area",
  dakibiyu: "Dakibiyu",
  durumi: "Durumi",
  dutse_alhaji: "Dutse Alhaji",
  galadimawa: "Galadimawa",
  garki: "Garki",
  garki_ii: "Garki II",
  gudu: "Gudu",
  guzape: "Guzape",
  gwagwalada: "Gwagwalada",
  gwarinpa: "Gwarinpa",
  jabi: "Jabi",
  jahi: "Jahi",
  kado: "Kado",
  katampe: "Katampe",
  kaura: "Kaura",
  kubwa: "Kubwa",
  kuje: "Kuje",
  kukwaba: "Kukwaba",
  life_camp: "Life Camp",
  lokogoma: "Lokogoma",
  lugbe: "Lugbe",
  mabushi: "Mabushi",
  maitama: "Maitama",
  nyanya: "Nyanya",
  utako: "Utako",
  wuse: "Wuse",
  wuse_ii: "Wuse II",
  wuye: "Wuye",
};

export const DISTRICTS = Object.keys(DISTRICT_NAMES) as District[];

export const USUAL_AREAS_LABEL = "Where do you usually drive?";
export const USUAL_AREAS_HINT =
  "Tick every part of Abuja you usually drive in. If yours isn't listed, tick the nearest.";

export const usualAreasSchema = z
  .array(z.enum(DISTRICTS))
  .min(1, "Choose at least one area you usually drive in.");

/** The district a value names, or nothing: for a page address or a form's own entries. */
export function districtOf(value: unknown): District | undefined {
  return DISTRICTS.find((district) => district === value);
}

/** "Wuse II, Jabi", or nothing when there are none. */
export const areaNames = (areas: readonly District[]): string =>
  areas.map((area) => DISTRICT_NAMES[area]).join(", ");
