import { CampaignMap } from "@/components/campaigns/campaign-map";
import type { jobVisual } from "@/lib/driver/assignments";

type Job = ReturnType<typeof jobVisual>["job"];

/** Where the job pays and where to keep out of, on the map and by name in the map's colours. */
export function JobAreas({ job }: { job: Job }) {
  return (
    <section aria-label="Job areas" className="grid gap-4">
      {job.mapAreas ? (
        <div className="h-48 overflow-hidden rounded-xl" aria-label="Your job area map">
          <CampaignMap areas={job.mapAreas} legend={false} />
        </div>
      ) : null}
      {job.areas ? (
        <AreaNames
          title="Where to drive"
          names={job.areas}
          look="border-green/40 bg-green/10 text-green"
        />
      ) : (
        <p className="text-muted text-sm">
          Your job areas couldn&apos;t be loaded. Check Jobs or contact Terrax Media.
        </p>
      )}
      {job.excluded === null ? (
        <p className="text-muted text-sm">
          Areas to avoid couldn&apos;t be loaded. Check Jobs or contact Terrax Media before driving.
        </p>
      ) : job.excluded.length ? (
        <AreaNames
          title="Avoid"
          names={job.excluded}
          look="border-coral/40 bg-coral/10 text-coral"
        />
      ) : null}
    </section>
  );
}

function AreaNames({ title, names, look }: { title: string; names: string[]; look: string }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="mt-2 flex flex-wrap gap-2">
        {names.map((name) => (
          <li key={name} className={`rounded-full border px-3 py-1 text-sm ${look}`}>
            {name}
          </li>
        ))}
      </ul>
    </div>
  );
}
