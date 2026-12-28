import { readDriverApi } from "@web/lib/driver/driver-read";
import {
  ASSIGNMENT_ACTION_MESSAGES,
  INVALID_ASSIGNMENT_MESSAGE,
  jobsNote,
  SERVER_UNREACHABLE_MESSAGE,
  type AssignmentAction,
  type DriverAssignment,
  type DriverInstallationEvidence,
  type InstallationEvidencePolicy,
  type JobsNote,
} from "@web/lib/driver/assignments";
import { isUuidParam } from "@web/lib/api/route-params";
import { ApiError, type ApiClient } from "../api/client";
import { publicErrorMessage } from "../api/public-error";

/**
 * The website Jobs page's reads (`driver/(portal)/assignments/page.tsx`), in the same
 * order and with the same stops: the jobs (or the one job a link names), the photo
 * policy, every job's photo history, the current photo task, then why no job can be
 * taken and whether a trip is running. The page has one answer for every failure but those
 * last two; the session handles a refused token itself.
 */

export type JobsView =
  | { state: "unavailable" }
  /** The job a link names is not this driver's. */
  | { state: "missing" }
  /** Two jobs are live: the page shows only the message and the way to Help. */
  | { state: "conflict"; message: string }
  | {
      state: "ready";
      items: DriverAssignment[];
      policy: InstallationEvidencePolicy;
      evidence: ReadonlyMap<string, DriverInstallationEvidence | undefined>;
      activeId?: string;
      photoStatus?: string;
      tripsPaused: boolean;
      /** A trip is running now. */
      onTrip: boolean;
      /** Why no job can be taken, as the website says it. */
      note: JobsNote | null;
      now: number;
    };

export async function loadJobs(api: ApiClient, selectedAssignmentId?: string): Promise<JobsView> {
  const assignments = await readDriverApi(
    () =>
      selectedAssignmentId
        ? api
            .GET("/api/v1/driver/campaign-assignments/{assignment_id}", {
              params: { path: { assignment_id: selectedAssignmentId } },
            })
            .then(({ data }) => ({
              data: data ? { items: [data], total: 1, limit: 1, offset: 0 } : undefined,
            }))
        : api.GET("/api/v1/driver/campaign-assignments", { params: { query: { limit: 50 } } }),
    { notFoundIsMissing: Boolean(selectedAssignmentId) },
  );
  if (assignments.state === "missing") return { state: "missing" };
  if (assignments.state !== "ready") return { state: "unavailable" };
  const items = assignments.data.items;

  const policy = await readDriverApi(() => api.GET("/api/v1/driver/installation-evidence/policy"));
  if (policy.state !== "ready") return { state: "unavailable" };

  const histories = await Promise.all(
    items.map(async (assignment) => {
      const history = await readDriverApi(() =>
        api.GET("/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence", {
          params: { path: { assignment_id: assignment.id } },
        }),
      );
      return [assignment.id, history] as const;
    }),
  );
  if (histories.some(([, history]) => history.state !== "ready")) return { state: "unavailable" };

  const active = await readDriverApi(() => api.GET("/api/v1/driver/campaign-assignments/active"));
  if (active.state === "unavailable" && active.message) return { state: "conflict", message: active.message };
  if (active.state !== "ready" || (active.data.assignment && active.data.photo_status === "unavailable"))
    return { state: "unavailable" };

  // Only a note and a button's name: the jobs stay readable when they can't be read.
  const [profile, trip] = await Promise.all([
    readDriverApi(() => api.GET("/api/v1/driver/profile")),
    readDriverApi(() => api.GET("/api/v1/driver/trips/current"), { notFoundIsMissing: true }),
  ]);

  return {
    state: "ready",
    items,
    policy: policy.data,
    evidence: new Map(
      histories.map(([id, history]) => [id, history.state === "ready" ? history.data.items.at(-1) : undefined]),
    ),
    activeId: active.data.assignment?.id,
    photoStatus: active.data.photo_status,
    tripsPaused: active.data.trips_paused,
    onTrip: trip.state === "ready" && Boolean(trip.data.trip),
    note: profile.state === "ready" ? jobsNote(profile.data, items.length > 0) : null,
    now: Date.now(),
  };
}

/** End an extended job on the earlier date the driver was shown (null: now). */
export async function stopJob(
  api: ApiClient,
  assignmentId: string,
  stopsAt: string | null,
): Promise<{ error?: string }> {
  if (!isUuidParam(assignmentId)) return { error: INVALID_ASSIGNMENT_MESSAGE };
  try {
    await api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/stop", {
      params: { path: { assignment_id: assignmentId } },
      body: { stops_at: stopsAt },
    });
  } catch (error) {
    if (error instanceof ApiError) return { error: publicErrorMessage(error, ASSIGNMENT_ACTION_MESSAGES) };
    return { error: SERVER_UNREACHABLE_MESSAGE };
  }
  return {};
}

/**
 * Accept, decline or stop a job, as the website's `assignmentAction` does: the id is
 * checked first, API errors get the page's own wording, anything else may have been saved.
 */
export async function runAssignmentAction(
  api: ApiClient,
  assignmentId: string,
  action: AssignmentAction,
): Promise<{ error?: string }> {
  if (!isUuidParam(assignmentId)) return { error: INVALID_ASSIGNMENT_MESSAGE };
  const params = { path: { assignment_id: assignmentId } };
  try {
    if (action === "accept")
      await api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/accept", { params, body: {} });
    else if (action === "decline")
      await api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/decline", { params, body: {} });
    else await api.POST("/api/v1/driver/campaign-assignments/{assignment_id}/deactivate", { params, body: {} });
  } catch (error) {
    if (error instanceof ApiError) return { error: publicErrorMessage(error, ASSIGNMENT_ACTION_MESSAGES) };
    return { error: SERVER_UNREACHABLE_MESSAGE };
  }
  return {};
}
