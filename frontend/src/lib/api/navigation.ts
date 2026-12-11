import type { ApiClient } from "./client-type";

/** Read failures propagate; callers must show unavailable, never a fabricated zero. */
export const readAdminBadgeSummary = (api: ApiClient) => api.GET("/api/v1/admin/badge-summary");
export const readDriverCurrentJob = (api: ApiClient) => api.GET("/api/v1/driver/current-job");
