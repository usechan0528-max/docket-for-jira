const TEXT: Readonly<Record<string, string>> = {
  DUPLICATE_NAME: "That name is already used here. Choose another name.",
  LIMIT_REACHED: "Not saved. A project has one shared team and a team has at most 15 AI members.",
  VERSION_CONFLICT: "This changed while you were editing. Refresh and try again.",
  INVALID_INPUT: "Not saved. Check the fields and try again."
};
const GENERIC = "Not saved. Refresh and check the name, version and your access.";

/** Text for a refused Studio request. Only known codes are explained; nothing from the error itself is shown. */
export function failureText(cause: unknown): string {
  const code = cause && typeof cause === "object" && "code" in cause ? (cause as { code?: unknown }).code : undefined;
  return (typeof code === "string" && TEXT[code]) || GENERIC;
}
