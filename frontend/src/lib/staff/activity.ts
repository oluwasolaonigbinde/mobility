import "server-only";
import type { ApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

export type RecordType = "driver" | "campaign" | "company";

/** One typed record activity row: never free text, never reveals or file reads. */
export type ActivityRow = components["schemas"]["RecordActivityRead"];

export const ACTIVITY_PAGE = 25;

/** A record's activity, newest first; undefined when the read fails. */
export async function readActivity(
  api: ApiClient,
  recordType: RecordType,
  recordId: string,
  offset: number,
) {
  const { data } = await api.GET("/api/v1/admin/activity", {
    params: {
      query: { record_type: recordType, record_id: recordId, limit: ACTIVITY_PAGE, offset },
    },
  });
  if (!data || !Array.isArray(data.items) || !Number.isSafeInteger(data.total)) return undefined;
  return data;
}
