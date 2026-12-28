import type { components } from "@/lib/api/schema";
import { Chip } from "./chips";

type Fitting = components["schemas"]["AssignmentFittingRead"] | null | undefined;

/**
 * Beside a job's own state: this car still has to get the new design. A first wrap's own
 * line, "Fit the new design by…", already names it.
 */
export function NewDesignMark({ fitting }: { fitting: Fitting }) {
  return fitting?.new_design && !fitting.fit_by ? (
    <Chip tone="gold">Needs the new design</Chip>
  ) : null;
}

/** Why a running job's new design isn't on yet; a first wrap's own lines already say it. */
export const newDesignNote = (fitting: Fitting) =>
  fitting?.new_design && !fitting.fit_by && fitting.block === "photos_rejected"
    ? "Photos not approved, waiting for new ones"
    : null;
