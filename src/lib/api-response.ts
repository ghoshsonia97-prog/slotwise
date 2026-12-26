import { NextResponse } from "next/server";
import type {
  ApiErrorCode,
  ApiErrorResponse,
  ApiSuccessResponse,
  PaginationMeta,
} from "@/types/api";

export const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export function apiSuccess<T>(
  data: T,
  status = 200,
  pagination?: PaginationMeta,
  init?: { headers?: HeadersInit },
) {
  const body: ApiSuccessResponse<T> = {
    data,
    ...(pagination ? { meta: { pagination } } : {}),
  };
  return NextResponse.json(body, {
    status,
    ...(init?.headers ? { headers: init.headers } : {}),
  });
}

export function apiPrivateSuccess<T>(
  data: T,
  status = 200,
  pagination?: PaginationMeta,
) {
  return apiSuccess(data, status, pagination, {
    headers: PRIVATE_NO_STORE_HEADERS,
  });
}

export function apiError(
  code: ApiErrorCode,
  message: string,
  status: number,
  details?: Record<string, unknown>,
  init?: { headers?: HeadersInit },
) {
  const body: ApiErrorResponse = {
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  };
  return NextResponse.json(body, {
    status,
    ...(init?.headers ? { headers: init.headers } : {}),
  });
}

export function apiPrivateError(
  code: ApiErrorCode,
  message: string,
  status: number,
  details?: Record<string, unknown>,
) {
  return apiError(code, message, status, details, {
    headers: PRIVATE_NO_STORE_HEADERS,
  });
}

export function formatFieldValidationSummary(
  fieldErrors: Record<string, string[] | undefined>,
  labels: Record<string, string> = {},
): string {
  const entries = Object.entries(fieldErrors)
    .filter(([, messages]) => Array.isArray(messages) && messages.length > 0)
    .slice(0, 3)
    .map(([field, messages]) => {
      const label = labels[field] ?? field;
      return `${label}: ${messages![0]}`;
    });

  if (entries.length === 0) {
    return "Please review the highlighted fields and try again.";
  }

  return entries.join(" ");
}
