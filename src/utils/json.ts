import { OpfsRecordStoreError } from '../errors.js'
import type { JsonObject, JsonValue } from '../types.js'

function assertJsonValue(
    value: unknown,
    path: string
): asserts value is JsonValue {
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

    if (Array.isArray(value)) {
        value.forEach((item, index) => {
            assertJsonValue(item, `${path}[${index}]`)
        })
        return
    }

    if (type === 'object') {
        const prototype = Object.getPrototypeOf(value)
        if (prototype !== Object.prototype && prototype !== null) {
            throw new OpfsRecordStoreError(
                'INVALID_METADATA',
                `Metadata value at ${path} must be a plain JSON object`
            )
        }

        for (const [key, item] of Object.entries(
            value as Record<string, unknown>
        )) {
            assertJsonValue(item, `${path}.${key}`)
        }
        return
    }

    throw new OpfsRecordStoreError(
        'INVALID_METADATA',
        `Metadata value at ${path} is not JSON-serializable`
    )
}

export function isJsonObject(value: unknown): value is JsonObject {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false
    }

    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
}

export function cloneJsonObject<M extends JsonObject>(value: M): M {
    if (!isJsonObject(value)) {
        throw new OpfsRecordStoreError(
            'INVALID_METADATA',
            'metadata must be a plain JSON object'
        )
    }

    assertJsonValue(value, 'metadata')

    return JSON.parse(JSON.stringify(value)) as M
}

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
