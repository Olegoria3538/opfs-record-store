import { OpfsRecordStoreError } from '../errors.js'
import type { JsonObject, JsonPrimitive, JsonValue } from '../types.js'

function assertJsonPrimitive(
    value: unknown,
    path: string
): asserts value is JsonPrimitive {
    if (value === null) return

    const type = typeof value

    if (type === 'string' || type === 'boolean') return

    if (type === 'number') {
        if (!Number.isFinite(value)) {
            throw new OpfsRecordStoreError(
                'INVALID_METADATA',
                `Metadata value at ${path} must be a finite number`
            )
        }
        return
    }

    throw new OpfsRecordStoreError(
        'INVALID_METADATA',
        `Metadata value at ${path} must be a primitive or an array of primitives`
    )
}

function assertJsonValue(
    value: unknown,
    path: string
): asserts value is JsonValue {
    if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index++) {
            assertJsonPrimitive(value[index], `${path}[${index}]`)
        }
        return
    }

    assertJsonPrimitive(value, path)
}

/** Check whether a value is a plain object. */
export function isJsonObject(value: unknown): value is JsonObject {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false
    }

    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

/** Validate flat JSON metadata without cloning or mutating it. */
export function assertFlatMetadata<M extends JsonObject>(value: M): void {
    if (!isJsonObject(value)) {
        throw new OpfsRecordStoreError(
            'INVALID_METADATA',
            'metadata must be a plain JSON object'
        )
    }

    for (const [key, item] of Object.entries(value)) {
        assertJsonValue(item, `metadata.${key}`)
    }
}

/** Validate that indexed fields contain top-level primitives. */
export function assertIndexableMetadata<M extends JsonObject>(
    metadata: M,
    indexedFields: readonly string[]
): void {
    for (const field of indexedFields) {
        const value = metadata[field]

        if (value === undefined) continue

        const type = typeof value

        if (
            value === null ||
            type === 'string' ||
            type === 'boolean' ||
            (type === 'number' && Number.isFinite(value))
        ) {
            continue
        }

        throw new OpfsRecordStoreError(
            'UNSUPPORTED_INDEX_VALUE',
            `Metadata field "${field}" is indexed and must be a string, finite number, boolean or null`,
            { field, valueType: Array.isArray(value) ? 'array' : type }
        )
    }
}
