import { OpfsRecordStoreError } from '../errors.js'

export function assertNamespace(namespace: string): void {
    if (typeof namespace !== 'string' || namespace.length === 0) {
        throw new OpfsRecordStoreError(
            'INVALID_NAMESPACE',
            'namespace must be a non-empty string'
        )
    }

    if (namespace.length > 128) {
        throw new OpfsRecordStoreError(
            'INVALID_NAMESPACE',
            'namespace must be at most 128 characters'
        )
    }
}

export function encodeNamespace(namespace: string): string {
    return encodeURIComponent(namespace).replace(/\./g, '%2E')
}
