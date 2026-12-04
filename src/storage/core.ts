import { SCHEMA_VERSION } from '../constants.js'
import { OpfsRecordStoreError } from '../errors.js'
import type {
    JsonObject,
    JsonPrimitive,
    OpfsRecordStoreOptions,
    ReadResult,
    ReadTarget,
    StorageBuffer,
    StoredMeta,
    WriteOptions,
    WriteResult,
    WriteSource,
} from '../types.js'
import {
    assertSharedArrayBufferAvailable,
    isArrayBuffer,
    isSharedArrayBuffer,
} from '../utils/buffer.js'
import { throwIfAborted } from '../utils/abort.js'
import { assertRecordId, createFileId } from '../utils/id.js'
import { assertFlatMetadata, assertIndexableMetadata } from '../utils/json.js'
import { buildDbName, normalizeOptions } from './options.js'
export { buildDbName } from './options.js'
import type { FileStore } from './file-store.js'
import { MetaStore, toStoredMeta, type MetaRecord } from './meta-store.js'
import { OpfsFileStore } from './opfs-file-store.js'

export type StorageCoreOptions<M extends JsonObject> = Omit<
    OpfsRecordStoreOptions<M>,
    'workerFactory'
> & {
    fileStore?: FileStore
    metaStore?: MetaStore<M>
    now?: () => number
    generateFile?: (id: string) => string
}

/** Internal orchestration of metadata, files and indexes. */
export class StorageCore<M extends JsonObject> {
    readonly namespace: string
    readonly storageVersion: string
    readonly maxFiles: number
    readonly indexedFields: string[]

    private readonly fileStore: FileStore
    private readonly metaStore: MetaStore<M>
    private readonly now: () => number
    private readonly generateFile: (id: string) => string

    private constructor(
        options: {
            namespace: string
            storageVersion: string
            maxFiles: number
            indexedFields: string[]
        },
        fileStore: FileStore,
        metaStore: MetaStore<M>,
        now: () => number,
        generateFile: (id: string) => string
    ) {
        this.namespace = options.namespace
        this.storageVersion = options.storageVersion
        this.maxFiles = options.maxFiles
        this.indexedFields = options.indexedFields
        this.fileStore = fileStore
        this.metaStore = metaStore
        this.now = now
        this.generateFile = generateFile
    }

    /** Open metadata, run recovery and return a core. */
    static async create<M extends JsonObject>(
        options: StorageCoreOptions<M>
    ): Promise<StorageCore<M>> {
        const normalized = normalizeOptions(options)
        const dbName = buildDbName(
            normalized.namespace,
            normalized.storageVersion
        )
        const metaStore =
            options.metaStore ??
            new MetaStore<M>({
                dbName,
                namespace: normalized.namespace,
                storageVersion: normalized.storageVersion,
                schemaVersion: SCHEMA_VERSION,
                indexedFields: normalized.indexedFields as Array<
                    keyof M & string
                >,
                maxFiles: normalized.maxFiles,
            })

        await metaStore.open()

        const core = new StorageCore<M>(
            normalized,
            options.fileStore ??
                new OpfsFileStore(
                    normalized.namespace,
                    normalized.storageVersion,
                    SCHEMA_VERSION
                ),
            metaStore,
            options.now ?? Date.now,
            options.generateFile ?? createFileId
        )

        try {
            await core.recover()
        } catch (error) {
            core.close()
            throw error
        }

        return core
    }

    /** Write or replace a record and evict LRU entries best-effort. */
    async write(
        id: string,
        source: WriteSource,
        metadata: M,
        options: WriteOptions = {}
    ): Promise<WriteResult<M>> {
        assertRecordId(id)
        throwIfAborted(options.signal)

        if (options.transfer && !isArrayBuffer(source)) {
            throw new OpfsRecordStoreError(
                'INVALID_OPTION',
                'transfer is only supported for ArrayBuffer'
            )
        }

        assertFlatMetadata(metadata)
        assertIndexableMetadata(metadata, this.indexedFields)
        const clonedMetadata = structuredClone(metadata)

        const normalized = normalizeWriteSource(source)
        const file = this.generateFile(id)
        const now = this.now()

        try {
            if (normalized.kind === 'buffer') {
                await this.fileStore.write(
                    file,
                    normalized.source,
                    options.signal
                )
            } else {
                await this.fileStore.writeStream(
                    file,
                    normalized.stream,
                    normalized.size,
                    options.signal
                )
            }

            throwIfAborted(options.signal)
        } catch (error) {
            await this.fileStore.remove(file).catch(() => undefined)
            throw error
        }

        let result

        try {
            result = await this.metaStore.putReady({
                id,
                namespace: this.namespace,
                file,
                size: normalized.size,
                metadata: clonedMetadata,
                now,
            })
        } catch (error) {
            await this.fileStore.remove(file).catch(() => undefined)
            throw error
        }

        if (result.oldFile && result.oldFile !== file) {
            await this.fileStore.remove(result.oldFile).catch(() => undefined)
        }

        // The record is already committed. Eviction is maintenance: if it
        // fails, keep the write and let prune()/the next write retry it.
        let evicted: Array<MetaRecord<M>> = []

        try {
            evicted = await this.evict()
        } catch {
            // Deliberately best-effort.
        }

        return {
            meta: toStoredMeta(result.record),
            evicted: evicted.map(record => record.id),
        }
    }

    /** Read a record; null when metadata is absent. */
    async read(
        id: string,
        target: 'arraybuffer',
        signal?: AbortSignal
    ): Promise<ReadResult<M, ArrayBuffer> | null>
    async read(
        id: string,
        target: 'sharedarraybuffer',
        signal?: AbortSignal
    ): Promise<ReadResult<M, SharedArrayBuffer> | null>
    async read(
        id: string,
        target: 'blob',
        signal?: AbortSignal
    ): Promise<ReadResult<M, Blob> | null>
    async read(
        id: string,
        target: 'blob-copy',
        signal?: AbortSignal
    ): Promise<ReadResult<M, Blob> | null>
    async read(
        id: string,
        target: 'file',
        signal?: AbortSignal
    ): Promise<ReadResult<M, File> | null>
    async read(
        id: string,
        target: 'text',
        signal?: AbortSignal
    ): Promise<ReadResult<M, string> | null>
    async read(
        id: string,
        target: SharedArrayBuffer,
        signal?: AbortSignal
    ): Promise<ReadResult<M, SharedArrayBuffer> | null>
    async read(
        id: string,
        target: ReadTarget,
        signal?: AbortSignal
    ): Promise<ReadResult<
        M,
        ArrayBuffer | SharedArrayBuffer | Blob | File | string
    > | null>
    async read(
        id: string,
        target: ReadTarget,
        signal?: AbortSignal
    ): Promise<ReadResult<
        M,
        ArrayBuffer | SharedArrayBuffer | Blob | File | string
    > | null> {
        assertRecordId(id)
        throwIfAborted(signal)

        const record = await this.metaStore.getRecord(id)

        if (!record) return null

        const size = record.size
        let data: ArrayBuffer | SharedArrayBuffer | Blob | File | string

        try {
            if (target === 'blob' || target === 'file') {
                const blob = await this.fileStore.readBlob(record.file, signal)

                if (blob.size !== size) {
                    throw new OpfsRecordStoreError(
                        'FILE_CORRUPTED',
                        undefined,
                        {
                            id,
                            file: record.file,
                            expected: size,
                            actual: blob.size,
                        }
                    )
                }

                if (target === 'blob') {
                    data = new Blob([blob])
                } else {
                    if (typeof File === 'undefined') {
                        throw new OpfsRecordStoreError(
                            'INVALID_TARGET',
                            'File is unavailable in this environment'
                        )
                    }

                    data = new File([blob], id, {
                        lastModified: record.updatedAt,
                    })
                }
            } else if (target === 'text') {
                const buffer = new ArrayBuffer(size)
                await this.fileStore.read(record.file, buffer, size, signal)
                data = new TextDecoder().decode(buffer)
            } else if (target === 'arraybuffer' || target === 'blob-copy') {
                const buffer = new ArrayBuffer(size)
                await this.fileStore.read(record.file, buffer, size, signal)
                // Materialize the bytes before the worker releases its namespace
                // lock, so the returned Blob no longer depends on the OPFS file.
                data = target === 'blob-copy' ? new Blob([buffer]) : buffer
            } else if (target === 'sharedarraybuffer') {
                assertSharedArrayBufferAvailable()
                const buffer = new SharedArrayBuffer(size)
                await this.fileStore.read(record.file, buffer, size, signal)
                data = buffer
            } else if (isSharedArrayBuffer(target)) {
                if (target.byteLength < size) {
                    throw new OpfsRecordStoreError(
                        'BUFFER_TOO_SMALL',
                        `Target buffer is too small: required ${size}, got ${target.byteLength}`,
                        { required: size, actual: target.byteLength }
                    )
                }
                await this.fileStore.read(record.file, target, size, signal)
                data = target
            } else {
                throw new OpfsRecordStoreError(
                    'INVALID_TARGET',
                    'read target must be "arraybuffer", "sharedarraybuffer", "blob", "blob-copy", "file", "text" or a SharedArrayBuffer'
                )
            }

            throwIfAborted(signal)
        } catch (error) {
            if (
                error instanceof OpfsRecordStoreError &&
                (error.code === 'FILE_MISSING' ||
                    error.code === 'FILE_CORRUPTED')
            ) {
                throw new OpfsRecordStoreError(
                    error.code,
                    error.message || undefined,
                    {
                        id,
                        file: record.file,
                        ...detailsObject(error.details),
                    },
                    { cause: error }
                )
            }

            throw error
        }

        throwIfAborted(signal)
        let resultRecord: MetaRecord<M> = record

        if (Number.isFinite(this.maxFiles)) {
            const touched = await this.metaStore.touch(id, this.now())
            resultRecord = touched ?? record
        }

        return {
            data,
            meta: toStoredMeta(resultRecord),
        }
    }

    /** Read a byte range; null when missing or out of range. */
    async readAt(
        id: string,
        offset: number,
        length: number
    ): Promise<ArrayBuffer | null> {
        assertRecordId(id)

        if (
            !Number.isSafeInteger(offset) ||
            !Number.isSafeInteger(length) ||
            offset < 0 ||
            length < 0
        ) {
            return null
        }

        const record = await this.metaStore.getRecord(id)

        if (!record) return null

        if (offset + length > record.size) return null

        try {
            return await this.fileStore.readRange(record.file, offset, length)
        } catch {
            return null
        }
    }

    /** Update LRU state when `maxFiles` is finite. */
    async touch(id: string): Promise<void> {
        if (!Number.isFinite(this.maxFiles)) return

        await this.metaStore.touch(id, this.now())
    }

    /** Return metadata without touching LRU. */
    async getMeta(id: string): Promise<StoredMeta<M> | null> {
        assertRecordId(id)

        const record = await this.metaStore.getRecord(id)
        return record ? toStoredMeta(record) : null
    }

    /** Check metadata existence. */
    async has(id: string): Promise<boolean> {
        assertRecordId(id)
        return this.metaStore.has(id)
    }

    /** Delete metadata and the file; false when absent. */
    async delete(id: string): Promise<boolean> {
        assertRecordId(id)

        const record = await this.metaStore.deleteById(id)

        if (!record) return false

        await this.fileStore.remove(record.file).catch(() => undefined)
        return true
    }

    /** Delete records whose indexed field equals the value. */
    async invalidate(name: string, value: JsonPrimitive): Promise<string[]> {
        if (!this.indexedFields.includes(name)) {
            throw new OpfsRecordStoreError(
                'FIELD_NOT_INDEXED',
                `Metadata field "${name}" is not indexed. Add it to indexedFields.`,
                { field: name }
            )
        }

        if (
            value !== null &&
            !['string', 'number', 'boolean'].includes(typeof value)
        ) {
            throw new OpfsRecordStoreError(
                'UNSUPPORTED_INDEX_VALUE',
                'invalidate value must be a string, finite number, boolean or null'
            )
        }

        const records = await this.metaStore.deleteByIndex(name, value)

        for (const record of records) {
            await this.fileStore.remove(record.file).catch(() => undefined)
        }

        return records.map(record => record.id)
    }

    /** List metadata for every record. */
    async list(): Promise<Array<StoredMeta<M>>> {
        return this.metaStore.list()
    }

    /** Return record count, total bytes and `maxFiles`. */
    async stats(): Promise<{
        count: number
        bytes: number
        maxFiles: number
    }> {
        const stats = await this.metaStore.stats()
        return {
            ...stats,
            maxFiles: this.maxFiles,
        }
    }

    /** Evict least recently used records down to `maxFiles`. */
    async prune(): Promise<string[]> {
        const evicted = await this.evict()
        return evicted.map(record => record.id)
    }

    /** Delete all records and files, keeping configuration. */
    async clear(): Promise<void> {
        await this.metaStore.clear()
        await this.fileStore.clear()
    }

    /** Delete current metadata and file storage. */
    async destroy(): Promise<void> {
        await this.metaStore.destroy()
        await this.fileStore.destroy()
    }

    /** Close metadata; file handles are per operation. */
    close(): void {
        this.metaStore.close()
    }

    private async evict(): Promise<Array<MetaRecord<M>>> {
        const evicted = await this.metaStore.evictTo(this.maxFiles)

        for (const record of evicted) {
            await this.fileStore.remove(record.file).catch(() => undefined)
        }

        return evicted
    }

    private async recover(): Promise<void> {
        const records = await this.metaStore.listRecords()
        const files = new Set(await this.fileStore.list())
        const referenced = new Set(records.map(record => record.file))

        for (const file of files) {
            if (!referenced.has(file)) {
                await this.fileStore.remove(file).catch(() => undefined)
            }
        }

        for (const record of records) {
            if (!files.has(record.file)) {
                await this.metaStore.deleteById(record.id).catch(() => null)
            }
        }
    }
}

function detailsObject(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null
        ? (value as Record<string, unknown>)
        : {}
}

type NormalizedWriteSource =
    | {
          kind: 'buffer'
          source: StorageBuffer
          size: number
      }
    | {
          kind: 'stream'
          stream: ReadableStream<Uint8Array>
          size: number
      }

function normalizeWriteSource(source: WriteSource): NormalizedWriteSource {
    if (typeof source === 'string') {
        const bytes = new TextEncoder().encode(source)
        return {
            kind: 'buffer',
            source: bytes.buffer as ArrayBuffer,
            size: bytes.byteLength,
        }
    }

    if (isArrayBuffer(source) || isSharedArrayBuffer(source)) {
        return {
            kind: 'buffer',
            source,
            size: source.byteLength,
        }
    }

    if (typeof Blob !== 'undefined' && source instanceof Blob) {
        return {
            kind: 'stream',
            stream: source.stream(),
            size: source.size,
        }
    }

    throw new OpfsRecordStoreError(
        'INVALID_BUFFER',
        'source must be an ArrayBuffer, SharedArrayBuffer, Blob, File or string'
    )
}
