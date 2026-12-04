import { OpfsRecordStoreError } from '../errors.js'

/** Throw a typed ABORTED error when the signal has fired. */
export function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw new OpfsRecordStoreError('ABORTED', 'Operation aborted')
    }
}
