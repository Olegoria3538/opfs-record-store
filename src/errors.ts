/** Stable codes returned by the public API. */
export type OpfsRecordStoreErrorCode =
    // Input validation
    | 'INVALID_NAMESPACE'
    | 'INVALID_ID'
    | 'INVALID_STORAGE_VERSION'
    | 'INVALID_MAX_FILES'
    | 'INVALID_BUFFER'
    | 'INVALID_METADATA'
    | 'INVALID_TARGET'
    | 'INVALID_OPTION'
    | 'BUFFER_TOO_SMALL'
    | 'FIELD_NOT_INDEXED'
    | 'UNSUPPORTED_INDEX_VALUE'
    // Environment and transport
    | 'SAB_UNAVAILABLE'
    | 'LOCKS_UNAVAILABLE'
    | 'OPFS_UNAVAILABLE'
    | 'WORKER_ERROR'
    | 'SERIALIZATION_ERROR'
    // API lifecycle and extensions
    | 'CLOSED'
    | 'ABORTED'
    | 'METHOD_NOT_FOUND'
    | 'DUPLICATE_METHOD'
    | 'EXTENSION_ERROR'
    // Storage state and data
    | 'QUOTA_EXCEEDED'
    | 'PERMISSION_DENIED'
    | 'STORAGE_IN_USE'
    | 'STORAGE_LOCKED'
    | 'FILE_MISSING'
    | 'FILE_CORRUPTED'
    | 'METADATA_CORRUPTED'
    | 'CONFIG_MISMATCH'
    | 'STORAGE_ERROR'

/** Wire format used across the worker boundary. */
export type SerializedError = {
    name: string
    message?: string
    code?: OpfsRecordStoreErrorCode
    details?: unknown
}

/**
 * The error type for every rejected public operation. `code` is the stable
 * contract; `message` is an optional human-readable description.
 */
export class OpfsRecordStoreError extends Error {
    readonly code: OpfsRecordStoreErrorCode
    readonly details?: unknown

    /** Create an error with a stable code and optional description/details. */
    constructor(
        code: OpfsRecordStoreErrorCode,
        message?: string,
        details?: unknown,
        options?: ErrorOptions
    ) {
        super(message, options)
        this.name = 'OpfsRecordStoreError'
        this.code = code
        this.details = details
    }
}

const DOM_EXCEPTION_CODES: Record<string, OpfsRecordStoreErrorCode> = {
    QuotaExceededError: 'QUOTA_EXCEEDED',
    NoModificationAllowedError: 'STORAGE_LOCKED',
    NotAllowedError: 'PERMISSION_DENIED',
    SecurityError: 'PERMISSION_DENIED',
    DataCloneError: 'SERIALIZATION_ERROR',
    AbortError: 'ABORTED',
    VersionError: 'METADATA_CORRUPTED',
    ConstraintError: 'METADATA_CORRUPTED',
    DataError: 'METADATA_CORRUPTED',
}

/**
 * Convert any browser failure into the public error type. The original
 * DOMException name is kept in `details.name`; unknown failures become
 * STORAGE_ERROR instead of leaking a raw DOMException to the caller.
 */
export function toOpfsRecordStoreError(error: unknown): OpfsRecordStoreError {
    if (error instanceof OpfsRecordStoreError) return error

    const candidate = error as { name?: unknown; message?: unknown } | null
    const name =
        typeof candidate?.name === 'string' ? candidate.name : undefined
    const message =
        typeof candidate?.message === 'string'
            ? candidate.message
            : String(error)
    const cause = error instanceof Error ? error : undefined
    const code = name
        ? (DOM_EXCEPTION_CODES[name] ?? 'STORAGE_ERROR')
        : 'STORAGE_ERROR'

    return new OpfsRecordStoreError(
        code,
        message || undefined,
        name ? { name } : undefined,
        cause ? { cause } : undefined
    )
}

/** Serialize an error for `postMessage`. */
export function serializeError(error: unknown): SerializedError {
    const normalized = toOpfsRecordStoreError(error)
    return {
        name: normalized.name,
        message: normalized.message || undefined,
        code: normalized.code,
        details: normalized.details,
    }
}

/** Restore a serialized error on the client side. */
export function deserializeError(error: SerializedError): OpfsRecordStoreError {
    return new OpfsRecordStoreError(
        error.code ?? 'STORAGE_ERROR',
        error.message,
        error.details
    )
}

/** Type guard for `OpfsRecordStoreError`. */
export function isOpfsRecordStoreError(
    error: unknown
): error is OpfsRecordStoreError {
    return error instanceof OpfsRecordStoreError
}
