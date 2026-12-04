import { OpfsRecordStoreError } from '../errors.js'
import type { StorageBuffer } from '../types.js'
import { throwIfAborted } from '../utils/abort.js'
import type { FileStore } from './file-store.js'

/** In-memory file store used by tests. */
export class MemoryFileStore implements FileStore {
    private readonly files = new Map<string, Uint8Array>()

    async write(
        file: string,
        source: StorageBuffer,
        signal?: AbortSignal
    ): Promise<void> {
        throwIfAborted(signal)
        this.files.set(file, new Uint8Array(source).slice())
        throwIfAborted(signal)
    }

    async writeStream(
        file: string,
        stream: ReadableStream<Uint8Array>,
        size: number,
        signal?: AbortSignal
    ): Promise<void> {
        throwIfAborted(signal)
        const reader = stream.getReader()
        const chunks: Uint8Array[] = []
        let total = 0

        try {
            while (true) {
                throwIfAborted(signal)
                const { done, value } = await reader.read()

                if (done) break

                chunks.push(value)
                total += value.byteLength
            }
        } finally {
            reader.releaseLock()
        }

        throwIfAborted(signal)

        if (total !== size) {
            throw new OpfsRecordStoreError('INVALID_BUFFER', undefined, {
                expected: size,
                actual: total,
            })
        }

        const target = new Uint8Array(total)
        let offset = 0

        for (const chunk of chunks) {
            target.set(chunk, offset)
            offset += chunk.byteLength
        }

        this.files.set(file, target)
    }

    async read(
        file: string,
        target: ArrayBuffer | SharedArrayBuffer,
        size: number,
        signal?: AbortSignal
    ): Promise<void> {
        throwIfAborted(signal)
        const source = this.files.get(file)

        if (!source) {
            throw new OpfsRecordStoreError('FILE_MISSING', undefined, { file })
        }

        if (source.byteLength !== size) {
            throw new OpfsRecordStoreError('FILE_CORRUPTED', undefined, {
                file,
                expected: size,
                actual: source.byteLength,
            })
        }

        throwIfAborted(signal)
        new Uint8Array(target).set(source)
    }

    async readRange(
        file: string,
        offset: number,
        length: number,
        signal?: AbortSignal
    ): Promise<ArrayBuffer> {
        throwIfAborted(signal)
        const source = this.files.get(file)

        if (!source) {
            throw new OpfsRecordStoreError('FILE_MISSING', undefined, { file })
        }

        if (offset < 0 || length < 0 || offset + length > source.byteLength) {
            throw new OpfsRecordStoreError('FILE_CORRUPTED', undefined, {
                file,
                offset,
                length,
                size: source.byteLength,
            })
        }

        const target = new Uint8Array(length)
        target.set(source.subarray(offset, offset + length))
        throwIfAborted(signal)
        return target.buffer
    }

    async readBlob(file: string, signal?: AbortSignal): Promise<Blob> {
        throwIfAborted(signal)
        const source = this.files.get(file)

        if (!source) {
            throw new OpfsRecordStoreError('FILE_MISSING', undefined, { file })
        }

        throwIfAborted(signal)
        return new Blob([source as unknown as BlobPart])
    }

    async remove(file: string): Promise<void> {
        this.files.delete(file)
    }

    async list(): Promise<string[]> {
        return [...this.files.keys()]
    }

    async clear(): Promise<void> {
        this.files.clear()
    }

    async destroy(): Promise<void> {
        this.files.clear()
    }

    async has(file: string): Promise<boolean> {
        return this.files.has(file)
    }
}
