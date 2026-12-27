const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

/**
 * Sanitizes a post-auth redirect target so it can never navigate off-origin
 * (blocks protocol-relative `//`, backslashes, external origins, and control characters).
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
    trimmed.includes("\\") ||
    CONTROL_CHAR_REGEX.test(trimmed)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, "https://slotwise.invalid");
    if (
      parsed.origin !== "https://slotwise.invalid" ||
      !parsed.pathname.startsWith("/") ||
      parsed.pathname.startsWith("//")
    ) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
