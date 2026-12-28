"use server";

import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { UNREACHABLE } from "@/lib/api/form-problem";
import { getSessionToken } from "@/lib/auth/session";

export interface DriverOption {
  id: string;
  name: string;
  email: string;
}
export interface DriverOptions {
  items: DriverOption[];
  total: number;
  error?: string;
}

const searchSchema = z.object({
  q: z.string().max(120),
  offset: z.number().int().nonnegative(),
});

/** Drivers whose pay a correction can change (the server's own list, REQ-358), 25 at a time. */
export async function findCorrectableDrivers(input: {
  q: string;
  offset: number;
}): Promise<DriverOptions> {
  const failed = { items: [], total: 0, error: UNREACHABLE };
  const parsed = searchSchema.safeParse(input);
  if (!parsed.success) return failed;
  try {
    const { data } = await createApiClient(await getSessionToken()).GET("/api/v1/admin/drivers", {
      params: { query: { ...parsed.data, limit: 25, correctable: true } },
    });
    if (!data) return failed;
    return {
      total: data.total,
      items: data.items.map(({ id, full_name, email }) => ({ id, name: full_name, email })),
    };
  } catch (error) {
    unstable_rethrow(error);
    return failed;
  }
}
