"use server";

import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import type { CompanyUpdateState } from "@/components/company/company-profile-form";
import { companyProfileUpdate } from "@/lib/advertiser/company-profile";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { companyUpdateError } from "@/lib/advertiser/company-profile-errors";

export async function updateCompanyAction(
  _state: CompanyUpdateState,
  formData: FormData,
): Promise<CompanyUpdateState> {
  try {
    const api = createApiClient(await getSessionToken());
    await api.PATCH("/api/v1/advertiser/company", { body: companyProfileUpdate(formData) });
  } catch (error) {
    unstable_rethrow(error);
    return { error: companyUpdateError(error) };
  }
  revalidatePath("/advertiser/account");
  return { saved: true };
}
