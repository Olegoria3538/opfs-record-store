import { OpfsRecordStoreError } from '../errors.js'
import type { StorageBuffer } from '../types.js'

export function isArrayBuffer(value: unknown): value is ArrayBuffer {
    return value instanceof ArrayBuffer
}

export function isSharedArrayBuffer(
    value: unknown
): value is SharedArrayBuffer {
    return (
        typeof SharedArrayBuffer !== 'undefined' &&
        value instanceof SharedArrayBuffer
    )
}

export function isStorageBuffer(value: unknown): value is StorageBuffer {
    return isArrayBuffer(value) || isSharedArrayBuffer(value)
}

export function assertStorageBuffer(
    value: unknown,
    label = 'source'
): asserts value is StorageBuffer {
    if (isStorageBuffer(value)) return

    throw new OpfsRecordStoreError(
        'INVALID_BUFFER',
        `${label} must be an ArrayBuffer or SharedArrayBuffer`
    )
}

export function assertSharedArrayBufferAvailable(): void {
    if (typeof SharedArrayBuffer === 'undefined') {
        throw new OpfsRecordStoreError(
            'SAB_UNAVAILABLE',
            'SharedArrayBuffer is unavailable. Serve the page with COOP/COEP headers.'
        )
    }

    try {
        new SharedArrayBuffer(0)
    } catch (error) {
        throw new OpfsRecordStoreError(
            'SAB_UNAVAILABLE',
            'SharedArrayBuffer cannot be allocated. Serve the page with COOP/COEP headers.',
            undefined,
            { cause: error }
        )
    }
}

export function toUint8Array(buffer: StorageBuffer): Uint8Array {
    return new Uint8Array(buffer)
}
