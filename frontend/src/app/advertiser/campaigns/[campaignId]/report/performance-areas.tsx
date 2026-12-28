import type { components } from "@/lib/api/schema";
import { formatCount } from "@/lib/format";
import { Panel } from "@/components/ui/panel";

export function PerformanceAreas({
  areas,
  note,
  none,
}: {
  areas: components["schemas"]["CampaignPerformanceRead"]["areas"];
  /** What the figures cover and how sure they are. */
  note: string;
  /** Said instead of an empty table. */
  none: string;
}) {
  return (
    <Panel className="mt-6 overflow-hidden">
      <div className="border-edge border-b p-5">
        <h2 className="font-semibold">Results by area</h2>
        <p className="text-muted mt-1 text-sm">{note}</p>
      </div>
      {!areas.length ? (
        <p className="text-muted p-5 text-sm">{none}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="text-muted">
                <th scope="col" className="p-4 font-normal">
                  Area
                </th>
                <th scope="col" className="p-4 text-right font-normal">
                  Trips passed
                </th>
                <th scope="col" className="p-4 text-right font-normal">
                  Estimated views
                </th>
              </tr>
            </thead>
            <tbody>
              {areas.map((area) => (
                <tr key={area.area_id} className="border-edge border-t">
                  <th scope="row" className="p-4 font-medium">
                    {area.name}
                  </th>
                  <td className="p-4 text-right">{formatCount(area.trip_count)}</td>
                  <td className="p-4 text-right">
                    {formatCount(area.modelled_potential_contacts)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
