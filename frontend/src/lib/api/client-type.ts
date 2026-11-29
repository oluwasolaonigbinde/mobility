import type { Client } from "openapi-fetch";
import type { paths } from "./schema";

/**
 * The typed backend client. The website builds one per request (client.ts) and
 * the driver app builds its own; both must throw ApiError on a failed response.
 */
export type ApiClient = Client<paths>;
