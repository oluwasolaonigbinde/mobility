import { VanPreview } from "@/components/brand/van-preview";
import type { DriverAssignment } from "@/lib/driver/assignments";

export function JobArtwork({
  assignmentId,
  design,
}: {
  assignmentId?: string;
  design: DriverAssignment["car_design"];
}) {
  const source =
    assignmentId && design
      ? `/api/driver/jobs/${assignmentId}/artwork?creative_id=${design.id}`
      : null;
  const image = design?.creative_type === "image";
  return (
    <div>
      <div className="h-56 overflow-hidden rounded-xl">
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
        <a
          className="text-green mt-2 inline-flex min-h-11 items-center text-sm underline"
          href={source}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open this job’s advert
        </a>
      ) : null}
    </div>
  );
}
