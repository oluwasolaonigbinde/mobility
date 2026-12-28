import { jobDesigns, type jobVisual } from "@/lib/driver/assignments";
import { frozenJob } from "@/lib/driver/frozen-job";
import { JobAreas } from "./job-areas";
import { JobArtwork } from "./job-artwork";

export function JobVisual({
  visual,
}: {
  /** Null when the job couldn't be read. */
  visual: ReturnType<typeof jobVisual> | null;
}) {
  return (
    <div className="mt-4 grid gap-4">
      {(visual?.designs ?? jobDesigns(null)).map(({ title, design }) => (
        <div key={title}>
          <h3 className="mb-2 text-sm font-semibold">{title}</h3>
          <JobArtwork
            key={`${visual?.id}-${design?.id}`}
            assignmentId={visual?.id}
            design={design}
          />
        </div>
      ))}
      <JobAreas job={visual?.job ?? frozenJob(null)} />
    </div>
  );
}
