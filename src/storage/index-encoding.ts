import { OpfsRecordStoreError } from '../errors.js'
import type { JsonPrimitive } from '../types.js'

export function isIndexableValue(value: unknown): value is JsonPrimitive {
    if (value === null) return true

    const type = typeof value

    return (
        type === 'string' ||
        type === 'boolean' ||
        (type === 'number' && Number.isFinite(value))
    )
}

export function encodeIndexValue(value: JsonPrimitive): string {
    if (value === null) return 'null:'

    if (typeof value === 'boolean') {
        return value ? 'b:1' : 'b:0'
    }

    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            throw new OpfsRecordStoreError(
                'UNSUPPORTED_INDEX_VALUE',
                'Indexed metadata numbers must be finite'
            )
        }
        return `n:${value}`
    }

    return `s:${value}`
}
