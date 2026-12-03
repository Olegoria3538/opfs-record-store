import { OpfsRecordStoreError } from '../errors.js'
import type { StorageBuffer } from '../types.js'
import type { FileStore } from './file-store.js'

/** In-memory file store used by tests. */
export class MemoryFileStore implements FileStore {
    private readonly files = new Map<string, Uint8Array>()

    async write(file: string, source: StorageBuffer): Promise<void> {
        this.files.set(file, new Uint8Array(source).slice())
    }

    async writeStream(
        file: string,
        stream: ReadableStream<Uint8Array>,
        size: number
    ): Promise<void> {
        const reader = stream.getReader()
        const chunks: Uint8Array[] = []
        let total = 0

        try {
            while (true) {
                const { done, value } = await reader.read()

                if (done) break

                chunks.push(value)
                total += value.byteLength
            }
        } finally {
            reader.releaseLock()
        }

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
        size: number
    ): Promise<void> {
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

        new Uint8Array(target).set(source)
    }

    async readRange(
        file: string,
        offset: number,
        length: number
    ): Promise<ArrayBuffer> {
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
        return target.buffer
    }

    async readBlob(file: string): Promise<Blob> {
        const source = this.files.get(file)

        if (!source) {
            throw new OpfsRecordStoreError('FILE_MISSING', undefined, { file })
        }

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
