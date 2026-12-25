import { VanPreview } from "@/components/brand/van-preview";
import type { DriverAssignment } from "@/lib/driver/assignments";

export function JobArtwork({
  assignmentId,
  design,
  compact,
}: {
  assignmentId?: string;
  design: DriverAssignment["car_design"];
  compact: boolean;
}) {
  const source =
    assignmentId && design
      ? `/api/driver/jobs/${assignmentId}/artwork?creative_id=${design.id}`
      : null;
  const image = design?.creative_type === "image";
  return (
    <div>
      <div className={`overflow-hidden ${compact ? "h-48" : "h-56"}`}>
        <VanPreview
          source={image ? source : null}
          label={
            source && image
              ? "Advert for this job on a car"
              : "Illustration of a car carrying an advert"
          }
        />
      </div>
      {source && !image ? (
        <>
          <p className="text-muted px-4 pt-3 text-sm">Preview shows image files</p>
          <a
            className="text-green inline-block p-3 text-sm underline"
            href={source}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open this job’s advert
          </a>
        </>
      ) : null}
    </div>
  );
}
