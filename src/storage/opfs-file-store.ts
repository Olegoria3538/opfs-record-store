import { STORAGE_NAME } from '../constants.js'
import { OpfsRecordStoreError } from '../errors.js'
import type { StorageBuffer } from '../types.js'
import { throwIfAborted } from '../utils/abort.js'
import { yieldToEventLoop } from '../utils/yield.js'
import { encodeNamespace } from './namespace.js'
import type { FileStore } from './file-store.js'

const ROOT_DIRECTORY = STORAGE_NAME
const FILES_DIRECTORY = 'files'
const CHUNK_BYTES = 8 * 1024 * 1024

type SyncAccessHandle = {
    read(buffer: BufferSource, options?: { at?: number }): number
    write(buffer: BufferSource, options?: { at?: number }): number
    truncate(size: number): void
    flush(): void
    getSize(): number
    close(): void
}

type SyncFileHandle = FileSystemFileHandle & {
    createSyncAccessHandle(): Promise<SyncAccessHandle>
}

type IterableDirectoryHandle = FileSystemDirectoryHandle & {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>
}

/** OPFS file store backed by synchronous access handles. */
export class OpfsFileStore implements FileStore {
    private readonly namespace: string
    private readonly storageVersion: string
    private readonly schemaVersion: number

    constructor(
        namespace: string,
        storageVersion: string,
        schemaVersion: number
    ) {
        this.namespace = namespace
        this.storageVersion = storageVersion
        this.schemaVersion = schemaVersion
    }

    async write(
        file: string,
        source: StorageBuffer,
        signal?: AbortSignal
    ): Promise<void> {
        throwIfAborted(signal)
        const accessHandle = await this.createAccessHandle(file)
        const bytes = new Uint8Array(source)
        const size = bytes.byteLength

        try {
            throwIfAborted(signal)
            accessHandle.truncate(0)

            for (let offset = 0; offset < size;) {
                throwIfAborted(signal)
                const length = Math.min(CHUNK_BYTES, size - offset)
                writeFully(
                    accessHandle,
                    bytes.subarray(offset, offset + length),
                    offset,
                    file
                )
                offset += length
                await yieldToEventLoop()
            }

            throwIfAborted(signal)
            accessHandle.truncate(size)
            accessHandle.flush()
        } finally {
            accessHandle.close()
        }
    }

    async writeStream(
        file: string,
        stream: ReadableStream<Uint8Array>,
        size: number,
        signal?: AbortSignal
    ): Promise<void> {
        throwIfAborted(signal)
        const accessHandle = await this.createAccessHandle(file)
        const reader = stream.getReader()
        let offset = 0

        try {
            throwIfAborted(signal)
            accessHandle.truncate(0)

            while (true) {
                throwIfAborted(signal)
                const { done, value } = await reader.read()
                if (done) break
                writeFully(accessHandle, value, offset, file)
                offset += value.byteLength
                await yieldToEventLoop()
            }

            throwIfAborted(signal)

            if (offset !== size) {
                throw new OpfsRecordStoreError('INVALID_BUFFER', undefined, {
                    expected: size,
                    actual: offset,
                })
            }

            accessHandle.truncate(size)
            accessHandle.flush()
        } finally {
            reader.releaseLock()
            accessHandle.close()
        }
    }

    async read(
        file: string,
        target: ArrayBuffer | SharedArrayBuffer,
        size: number,
        signal?: AbortSignal
    ): Promise<void> {
        throwIfAborted(signal)
        const accessHandle = await this.createAccessHandle(file, false)

        try {
            throwIfAborted(signal)
            const actual = accessHandle.getSize()

            if (actual !== size) {
                throw new OpfsRecordStoreError('FILE_CORRUPTED', undefined, {
                    file,
                    expected: size,
                    actual,
                })
            }

            const view = new Uint8Array(target, 0, size)

            for (let offset = 0; offset < size;) {
                throwIfAborted(signal)
                const length = Math.min(CHUNK_BYTES, size - offset)
                readFully(accessHandle, view, offset, length, offset, file)
                offset += length
                await yieldToEventLoop()
            }

            throwIfAborted(signal)
        } finally {
            accessHandle.close()
        }
    }

    async readRange(
        file: string,
        offset: number,
        length: number,
        signal?: AbortSignal
    ): Promise<ArrayBuffer> {
        throwIfAborted(signal)
        const accessHandle = await this.createAccessHandle(file, false)

        try {
            throwIfAborted(signal)
            if (
                !Number.isSafeInteger(offset) ||
                !Number.isSafeInteger(length) ||
                offset < 0 ||
                length < 0 ||
                offset + length > accessHandle.getSize()
            ) {
                throw new OpfsRecordStoreError('FILE_CORRUPTED', undefined, {
                    file,
                    offset,
                    length,
                    size: accessHandle.getSize(),
                })
            }

            const target = new Uint8Array(length)
            readFully(accessHandle, target, 0, length, offset, file)
            throwIfAborted(signal)
            return target.buffer
        } finally {
            accessHandle.close()
        }
    }

    async readBlob(file: string, signal?: AbortSignal): Promise<Blob> {
        throwIfAborted(signal)

        try {
            const directory = await this.getFilesDirectory()
            const fileHandle = await directory.getFileHandle(file)
            const blob = await fileHandle.getFile()
            throwIfAborted(signal)
            return blob
        } catch (error) {
            if (isNotFoundError(error)) {
                throw new OpfsRecordStoreError(
                    'FILE_MISSING',
                    undefined,
                    { file },
                    { cause: error }
                )
            }

            throw error
        }
    }

    async remove(file: string): Promise<void> {
        const directory = await this.getFilesDirectory()

        try {
            await directory.removeEntry(file)
        } catch (error) {
            if ((error as { name?: string }).name !== 'NotFoundError') {
                throw error
            }
        }
    }

    async list(): Promise<string[]> {
        const directory = await this.getFilesDirectory()
        const result: string[] = []

        for await (const [name, handle] of (
            directory as IterableDirectoryHandle
        ).entries()) {
            if (handle.kind === 'file') {
                result.push(name)
            }
        }

        return result
    }

    async clear(): Promise<void> {
        const directory = await this.getNamespaceDirectory()

        try {
            await directory.removeEntry(FILES_DIRECTORY, { recursive: true })
        } catch (error) {
            if ((error as { name?: string }).name !== 'NotFoundError') {
                throw error
            }
        }
    }

    async destroy(): Promise<void> {
        const versionDirectory = await this.getVersionDirectory()

        try {
            await versionDirectory.removeEntry(`s${this.schemaVersion}`, {
                recursive: true,
            })
        } catch (error) {
            if ((error as { name?: string }).name !== 'NotFoundError') {
                throw error
            }
        }
    }

    async has(file: string): Promise<boolean> {
        const directory = await this.getFilesDirectory()

        try {
            await directory.getFileHandle(file)
            return true
        } catch {
            return false
        }
    }

    private async createAccessHandle(
        file: string,
        create = true
    ): Promise<SyncAccessHandle> {
        try {
            const directory = await this.getFilesDirectory()
            const fileHandle = (await directory.getFileHandle(file, {
                create,
            })) as SyncFileHandle

            if (typeof fileHandle.createSyncAccessHandle !== 'function') {
                throw new OpfsRecordStoreError('OPFS_UNAVAILABLE', undefined, {
                    method: 'createSyncAccessHandle',
                })
            }

            return await fileHandle.createSyncAccessHandle()
        } catch (error) {
            if (isNotFoundError(error)) {
                throw new OpfsRecordStoreError(
                    'FILE_MISSING',
                    undefined,
                    { file },
                    { cause: error }
                )
            }

            throw error
        }
    }

    private async getRootDirectory(): Promise<FileSystemDirectoryHandle> {
        const storage = navigator.storage

        if (!storage?.getDirectory) {
            throw new OpfsRecordStoreError('OPFS_UNAVAILABLE', undefined, {
                method: 'navigator.storage.getDirectory',
            })
        }

        const root = await storage.getDirectory()
        return root.getDirectoryHandle(ROOT_DIRECTORY, { create: true })
    }

    private async getNamespaceRootDirectory(): Promise<FileSystemDirectoryHandle> {
        const root = await this.getRootDirectory()
        return root.getDirectoryHandle(encodeNamespace(this.namespace), {
            create: true,
        })
    }

    private async getVersionDirectory(): Promise<FileSystemDirectoryHandle> {
        const namespaceDirectory = await this.getNamespaceRootDirectory()
        return namespaceDirectory.getDirectoryHandle(
            `v${encodeURIComponent(this.storageVersion)}`,
            { create: true }
        )
    }

    private async getNamespaceDirectory(): Promise<FileSystemDirectoryHandle> {
        const versionDirectory = await this.getVersionDirectory()
        return versionDirectory.getDirectoryHandle(`s${this.schemaVersion}`, {
            create: true,
        })
    }

    private async getFilesDirectory(): Promise<FileSystemDirectoryHandle> {
        const namespaceDirectory = await this.getNamespaceDirectory()
        return namespaceDirectory.getDirectoryHandle(FILES_DIRECTORY, {
            create: true,
        })
    }
}

function readFully(
    accessHandle: SyncAccessHandle,
    target: Uint8Array,
    targetOffset: number,
    byteLength: number,
    fileOffset: number,
    file: string
): void {
    let readBytes = 0

    while (readBytes < byteLength) {
        const bytes = accessHandle.read(
            target.subarray(
                targetOffset + readBytes,
                targetOffset + byteLength
            ) as unknown as BufferSource,
            { at: fileOffset + readBytes }
        )

        if (bytes <= 0) {
            throw new OpfsRecordStoreError('FILE_CORRUPTED', undefined, {
                file,
                offset: fileOffset + readBytes,
            })
        }

        readBytes += bytes
    }
}

function writeFully(
    accessHandle: SyncAccessHandle,
    source: Uint8Array,
    fileOffset: number,
    file: string
): void {
    let writtenBytes = 0

    while (writtenBytes < source.byteLength) {
        const bytes = accessHandle.write(
            source.subarray(writtenBytes) as unknown as BufferSource,
            { at: fileOffset + writtenBytes }
        )

        if (bytes <= 0) {
            throw new OpfsRecordStoreError('STORAGE_ERROR', undefined, {
                file,
                offset: fileOffset + writtenBytes,
            })
        }

        writtenBytes += bytes
    }
}

function isNotFoundError(error: unknown): boolean {
    return error instanceof Error && error.name === 'NotFoundError'
}
