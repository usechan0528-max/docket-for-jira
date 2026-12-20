import { z } from "zod";

// Failure responses intentionally omit data. Never display server error messages.
export const hostResult = z.discriminatedUnion("ok", [
  z.object({ok:z.literal(true), data:z.unknown()}),
  z.object({ok:z.literal(false), code:z.string().optional()})
]);
