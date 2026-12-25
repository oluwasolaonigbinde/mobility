import { z } from "zod";

/** The bank's reference for the test transfer that proves an account pays out. */
export const testTransferReference = z
  .string({ error: "Enter the test-transfer reference." })
  .trim()
  .min(1, "Enter the test-transfer reference.")
  .max(512, "Use the bank's reference.")
  .refine((value) => !/[\u0000-\u001f\u007f-\u009f]/u.test(value), "Use the bank's reference.");
