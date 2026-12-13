/**
 * Sanitizes a post-auth redirect target so it can never navigate off-origin
 * (blocks protocol-relative `//`, absolute URLs, and control characters).
 */
export function sanitizeNextPath(
  nextParam: string | null | undefined,
  fallback = "/account",
): string {
  if (!nextParam) {
    return fallback;
  }

  const trimmed = nextParam.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("\n") ||
    trimmed.includes("\r")
  ) {
    return fallback;
  }

  return trimmed;
}
