import { isArrayBuffer } from './buffer.js'

export function extractTransfer(value: unknown): Transferable[] {
    if (isArrayBuffer(value)) {
        return [value]
    }

    if (value && typeof value === 'object' && 'data' in value) {
        const data = (value as { data?: unknown }).data

        if (isArrayBuffer(data)) {
            return [data]
        }
    }

    return []
}
