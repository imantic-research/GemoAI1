const MAX_FILE_BYTES = 8_000_000
const MAX_TOTAL_BYTES = 256_000_000

export const WORKSPACE_LIMITS = { maxFileBytes: MAX_FILE_BYTES, maxTotalBytes: MAX_TOTAL_BYTES } as const
