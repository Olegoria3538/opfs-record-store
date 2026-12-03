import { OpfsRecordStoreError } from '../errors.js'

// Leaves room for ".<uuid>.bin" inside a 255-byte OPFS file name.
const MAX_ENCODED_ID_LENGTH = 200

export function encodeRecordId(recordId: string): string {
    return encodeURIComponent(recordId).replace(/\./g, '%2E')
}

export function assertRecordId(id: string): void {
    if (typeof id !== 'string' || id.length === 0) {
        throw new OpfsRecordStoreError(
            'INVALID_ID',
            'id must be a non-empty string'
        )
    }

    let encoded: string

    try {
        encoded = encodeRecordId(id)
    } catch {
        throw new OpfsRecordStoreError(
            'INVALID_ID',
            'id contains characters that cannot be encoded'
        )
    }

    if (encoded.length > MAX_ENCODED_ID_LENGTH) {
        throw new OpfsRecordStoreError(
            'INVALID_ID',
            `id is too long for an OPFS file name (max ${MAX_ENCODED_ID_LENGTH} encoded characters)`
        )
    }
}

export function createFileId(recordId: string): string {
    const cryptoObject = globalThis.crypto
    const unique = cryptoObject?.randomUUID
        ? cryptoObject.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

    return `${encodeRecordId(recordId)}.${unique}.bin`
}
