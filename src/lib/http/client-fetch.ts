export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const candidate = error as { name?: unknown; code?: unknown };
  return candidate.name === "AbortError" || candidate.code === "ABORT_ERR";
}

export function extractApiErrorMessage(
  json: unknown,
  fallback: string,
): string {
  if (json && typeof json === "object") {
    const errObj = (json as { error?: { message?: unknown } }).error;
    if (
      errObj &&
      typeof errObj.message === "string" &&
      errObj.message.trim().length > 0
    ) {
      return errObj.message.trim();
    }
  }
  return fallback;
}

export type ClientFetchResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; aborted: true }
  | { ok: false; aborted: false; status: number; message: string };

/**
 * Wraps browser fetch with AbortError handling, JSON API error extraction,
 * and safe failure classification so callers avoid unhandled rejections.
 */
export async function fetchJsonSafe<T>(
  input: string,
  init: RequestInit & { fallbackError: string },
): Promise<ClientFetchResult<T>> {
  const { fallbackError, ...requestInit } = init;
  if (requestInit.signal?.aborted) {
    return { ok: false, aborted: true };
  }

  try {
    const res = await fetch(input, {
      cache: "no-store",
      ...requestInit,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        aborted: false,
        status: res.status,
        message: extractApiErrorMessage(json, fallbackError),
      };
    }

    const payload =
      json && typeof json === "object" && "data" in json
        ? (json as { data: T }).data
        : (json as T);
    return { ok: true, status: res.status, data: payload };
  } catch (err) {
    if (isAbortError(err) || requestInit.signal?.aborted) {
      return { ok: false, aborted: true };
    }
    return {
      ok: false,
      aborted: false,
      status: 0,
      message: fallbackError,
    };
  }
}
