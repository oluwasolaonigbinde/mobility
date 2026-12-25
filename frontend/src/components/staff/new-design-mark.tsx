import type { components } from "@/lib/api/schema";
import { Chip } from "./chips";

/** Beside a job's own state: a new design is waiting to go on this car. */
export function NewDesignMark({
  fitting,
}: {
  fitting?: components["schemas"]["AssignmentFittingRead"] | null;
}) {
  if (!fitting?.new_design) return null;
  return (
    <>
      <Chip tone="gold">New design</Chip>
      {!fitting.fit_by && fitting.block === "photos_rejected" ? (
        <span className="staff-sub">Its photos were not approved, waiting for new ones</span>
      ) : null}
    </>
  );
}
