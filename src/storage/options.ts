import { SCHEMA_VERSION, STORAGE_NAME } from '../constants.js'
import { OpfsRecordStoreError } from '../errors.js'
import type { JsonObject, OpfsRecordStoreOptions } from '../types.js'
import { assertNamespace, encodeNamespace } from './namespace.js'

/** Build the IndexedDB name for a namespace/version/schema. */
export function buildDbName(namespace: string, storageVersion: string): string {
    return [
        STORAGE_NAME,
        encodeNamespace(namespace),
        `v${encodeURIComponent(storageVersion)}`,
        `s${SCHEMA_VERSION}`,
    ].join(':')
}

/** Validate and normalize store options. */
export function normalizeOptions<M extends JsonObject>(
    options: Omit<OpfsRecordStoreOptions<M>, 'workerFactory'>
): {
    namespace: string
    storageVersion: string
    maxFiles: number
    indexedFields: string[]
} {
    assertNamespace(options.namespace)

    if (
        typeof options.storageVersion !== 'string' &&
        typeof options.storageVersion !== 'number'
    ) {
        throw new OpfsRecordStoreError(
            'INVALID_STORAGE_VERSION',
            'storageVersion must be a string or finite number'
        )
    }

    if (
        typeof options.storageVersion === 'number' &&
        !Number.isFinite(options.storageVersion)
    ) {
        throw new OpfsRecordStoreError(
            'INVALID_STORAGE_VERSION',
            'storageVersion must be finite'
        )
    }

    const storageVersion = String(options.storageVersion)

    if (storageVersion.length === 0) {
        throw new OpfsRecordStoreError(
            'INVALID_STORAGE_VERSION',
            'storageVersion must not be empty'
        )
    }

    const maxFiles = options.maxFiles ?? Infinity

    if (
        maxFiles !== Infinity &&
        (!Number.isInteger(maxFiles) || maxFiles < 1)
    ) {
        throw new OpfsRecordStoreError(
            'INVALID_MAX_FILES',
            'maxFiles must be Infinity or an integer greater than zero'
        )
    }

    if (!Array.isArray(options.indexedFields)) {
        throw new OpfsRecordStoreError(
            'INVALID_METADATA',
            'indexedFields must be an array'
        )
    }

    const indexedFields = [
        ...new Set(
            options.indexedFields.map(field => {
                if (typeof field !== 'string' || field.length === 0) {
                    throw new OpfsRecordStoreError(
                        'INVALID_METADATA',
                        'indexedFields must contain non-empty strings'
                    )
                }
                return field
            })
        ),
    ]

    return {
        namespace: options.namespace,
        storageVersion,
        maxFiles,
        indexedFields,
    }
}
