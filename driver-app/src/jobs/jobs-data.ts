import { readDriverApi } from "@web/lib/driver/driver-read";
import {
  ASSIGNMENT_ACTION_MESSAGES,
  INVALID_ASSIGNMENT_MESSAGE,
  SERVER_UNREACHABLE_MESSAGE,
  type AssignmentAction,
  type DriverAssignment,
  type DriverInstallationEvidence,
  type InstallationEvidencePolicy,
} from "@web/lib/driver/assignments";
import { fleetNote } from "@web/lib/driver/profile-views";
import { isUuidParam } from "@web/lib/api/route-params";
import { ApiError, type ApiClient } from "../api/client";
import { publicErrorMessage } from "../api/public-error";

/**
 * The website Jobs page's reads (`driver/(portal)/assignments/page.tsx`), in the same
 * order and with the same stops: the jobs (or the one job a link names), the photo
 * policy, every job's photo history, the current photo task, then the driver's fleet
 * note. Each failure but the note's gives the page's own wording; the session handles a
 * refused token itself.
 */

export type JobsView =
  | { state: "unavailable"; title: string; detail: string }
  /** Two jobs are live: the page shows only the message and a support link. */
  | { state: "conflict"; message: string }
  | {
      state: "ready";
      items: DriverAssignment[];
      policy: InstallationEvidencePolicy;
      evidence: ReadonlyMap<string, DriverInstallationEvidence | undefined>;
      activeId?: string;
      photoStatus?: string;
      tripsPaused: boolean;
      /** Why no job can be taken, when it is the driver's fleet (D235). */
      fleetNote: string | null;
      now: number;
    };

const JOBS_UNAVAILABLE = "Your jobs can't be shown";

export async function loadJobs(api: ApiClient, selectedAssignmentId?: string): Promise<JobsView> {
  const assignments = await readDriverApi(() =>
    selectedAssignmentId
      ? api
          .GET("/api/v1/driver/campaign-assignments/{assignment_id}", {
            params: { path: { assignment_id: selectedAssignmentId } },
          })
          .then(({ data }) => ({
            data: data ? { items: [data], total: 1, limit: 1, offset: 0 } : undefined,
          }))
      : api.GET("/api/v1/driver/campaign-assignments", { params: { query: { limit: 50 } } }),
  );
  if (assignments.state !== "ready")
    return {
      state: "unavailable",
      title: JOBS_UNAVAILABLE,
      detail: "Cardvert couldn't load your current or finished jobs. Try again shortly.",
    };
  const items = assignments.data.items;

  const policy = await readDriverApi(() => api.GET("/api/v1/driver/installation-evidence/policy"));
  if (policy.state !== "ready")
    return {
      state: "unavailable",
      title: JOBS_UNAVAILABLE,
      detail:
        "Cardvert couldn't load your installation photos, so job actions are unavailable. Try again shortly.",
    };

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
  if (histories.some(([, history]) => history.state !== "ready"))
    return {
      state: "unavailable",
      title: JOBS_UNAVAILABLE,
      detail:
        "Cardvert couldn't load your installation photo history, so job actions are unavailable. Try again shortly.",
    };

  const active = await readDriverApi(() => api.GET("/api/v1/driver/campaign-assignments/active"));
  if (active.state === "unavailable" && active.message) return { state: "conflict", message: active.message };
  if (active.state !== "ready" || (active.data.assignment && active.data.photo_status === "unavailable"))
    return {
      state: "unavailable",
      title: "Photo status is unavailable",
      detail: "Cardvert couldn't check your current photo task. Try again shortly.",
    };

  // Only a note: the jobs stay readable when it can't be read.
  const profile = await readDriverApi(() => api.GET("/api/v1/driver/profile"));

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
    fleetNote: profile.state === "ready" ? fleetNote(profile.data.work_blocks) : null,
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
 * checked first, API errors get the page's own wording, anything else is "Could not
 * reach the server."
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
