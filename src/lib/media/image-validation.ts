export const MAX_BUSINESS_MEDIA_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_MULTIPART_MEDIA_BYTES = MAX_BUSINESS_MEDIA_BYTES + 128 * 1024;

export const ALLOWED_MEDIA_MIME_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
} as const;

export type AllowedMediaMimeType = keyof typeof ALLOWED_MEDIA_MIME_TYPES;

export interface DetectedImageFormat {
  mimeType: AllowedMediaMimeType;
  ext: (typeof ALLOWED_MEDIA_MIME_TYPES)[AllowedMediaMimeType];
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const PNG_IHDR = [0x49, 0x48, 0x44, 0x52] as const;
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_MAGIC = [0x57, 0x45, 0x42, 0x50] as const;
const BUSINESS_LOGOS_PUBLIC_PREFIX = "/storage/v1/object/public/business-logos/";

const JPEG_VALID_FOURTH_BYTES = new Set<number>([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc4,
  0xdb,
  0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7,
  0xe8, 0xe9, 0xea, 0xeb, 0xec, 0xed, 0xee, 0xef,
  0xfe,
]);

function matchesBytes(
  bytes: Uint8Array,
  offset: number,
  expected: readonly number[],
): boolean {
  if (bytes.length < offset + expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[offset + i] !== expected[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Validates binary magic bytes for PNG, JPEG, and WebP without external dependencies.
 */
export function detectImageFormatFromBytes(
  bytes: Uint8Array,
): DetectedImageFormat | null {
  if (
    bytes.length >= 24 &&
    matchesBytes(bytes, 0, PNG_SIGNATURE) &&
    matchesBytes(bytes, 12, PNG_IHDR)
  ) {
    return { mimeType: "image/png", ext: "png" };
  }

  if (
    bytes.length >= 16 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    JPEG_VALID_FOURTH_BYTES.has(bytes[3])
  ) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }

  if (
    bytes.length >= 16 &&
    matchesBytes(bytes, 0, RIFF_MAGIC) &&
    matchesBytes(bytes, 8, WEBP_MAGIC)
  ) {
    const chunkId = String.fromCharCode(
      bytes[12],
      bytes[13],
      bytes[14],
      bytes[15],
    );
    if (chunkId === "VP8 " || chunkId === "VP8L" || chunkId === "VP8X") {
      return { mimeType: "image/webp", ext: "webp" };
    }
  }

  return null;
}

export function isAllowedMediaMimeType(
  mimeType: string,
): mimeType is AllowedMediaMimeType {
  return Object.prototype.hasOwnProperty.call(
    ALLOWED_MEDIA_MIME_TYPES,
    mimeType,
  );
}

export function validateClientMediaFile(
  file: Pick<File, "type" | "size">,
): string | null {
  if (!isAllowedMediaMimeType(file.type)) {
    return "Only PNG, JPEG, and WebP images are supported.";
  }
  if (file.size <= 0 || file.size > MAX_BUSINESS_MEDIA_BYTES) {
    return "Image file must be 2 MB or smaller.";
  }
  return null;
}

/**
 * Extracts a safe relative storage object path inside the `business-logos` bucket
 * for the given business, returning null if external, malformed, or cross-tenant.
 */
export function extractBusinessLogoStoragePath(
  url: string | null | undefined,
  businessId: string,
): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const idx = parsed.pathname.indexOf(BUSINESS_LOGOS_PUBLIC_PREFIX);
    if (idx === -1) return null;

    const relative = decodeURIComponent(
      parsed.pathname.slice(idx + BUSINESS_LOGOS_PUBLIC_PREFIX.length),
    );
    if (
      !relative.startsWith(`${businessId}/`) ||
      relative.includes("..") ||
      relative.includes("\\")
    ) {
      return null;
    }

    const fileSegment = relative.slice(businessId.length + 1);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(fileSegment)) {
      return null;
    }

    return relative;
  } catch {
    return null;
  }
}
