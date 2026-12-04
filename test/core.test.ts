import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StorageCore } from '../src/storage/core.js'
import { MemoryFileStore } from '../src/storage/memory-file-store.js'
import { MetaStore } from '../src/storage/meta-store.js'

type Meta = {
    dataImageId: string
}

const cores: Array<StorageCore<any>> = []

afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    for (const core of cores.splice(0)) {
        core.close()
    }
})

function namespace(): string {
    return `test-${crypto.randomUUID()}`
}

async function createCore(
    options: {
        maxFiles?: number
        indexedFields?: string[]
        fileStore?: MemoryFileStore
    } = {}
): Promise<{
    core: StorageCore<Meta>
    fileStore: MemoryFileStore
}> {
    const fileStore = options.fileStore ?? new MemoryFileStore()
    let clock = 1_000
    let fileId = 0

    const core = await StorageCore.create<Meta>({
        namespace: namespace(),
        storageVersion: 1,
        indexedFields: (options.indexedFields ?? ['dataImageId']) as Array<
            keyof Meta & string
        >,
        maxFiles: options.maxFiles,
        fileStore,
        now: () => clock++,
        generateFile: () => `file-${++fileId}.bin`,
    })

    cores.push(core)

    return { core, fileStore }
}

function bytes(...values: number[]): ArrayBuffer {
    return new Uint8Array(values).buffer
}

function asBytes(buffer: ArrayBuffer | SharedArrayBuffer): number[] {
    return [...new Uint8Array(buffer)]
}

describe('StorageCore', () => {
    it('writes, reads and returns metadata', async () => {
        const { core } = await createCore()

        const write = await core.write('a', bytes(1, 2, 3), {
            dataImageId: 'image-1',
        })

        expect(write.meta.size).toBe(3)
        expect(write.evicted).toEqual([])

        const result = await core.read('a', 'arraybuffer')

        expect(result).not.toBeNull()
        expect(asBytes(result!.data)).toEqual([1, 2, 3])
        expect(result!.meta.metadata.dataImageId).toBe('image-1')
        expect(result!.meta.id).toBe('a')
        expect(result!.meta.namespace).toBe(core.namespace)

        const meta = await core.getMeta('a')
        expect(meta).toMatchObject({
            id: 'a',
            size: 3,
            metadata: { dataImageId: 'image-1' },
        })

        await expect(core.has('a')).resolves.toBe(true)
        await expect(core.stats()).resolves.toMatchObject({
            count: 1,
            bytes: 3,
        })
    })

    it('writes and reads strings as UTF-8', async () => {
        const { core } = await createCore()

        await core.write('text', 'hello', {
            dataImageId: 'text',
        })

        const result = await core.read('text', 'text')

        expect(result).not.toBeNull()
        expect(result!.data).toBe('hello')

        const meta = await core.getMeta('text')
        expect(meta).toMatchObject({
            size: 5,
        })
        await expect(core.stats()).resolves.toMatchObject({
            count: 1,
            bytes: 5,
        })
    })

    it('writes and reads Blob values', async () => {
        const { core } = await createCore()
        const blob = new Blob([new Uint8Array([1, 2, 3])], {
            type: 'image/png',
        })

        await core.write('blob', blob, {
            dataImageId: 'blob',
        })

        const result = await core.read('blob', 'blob')

        expect(result).not.toBeNull()
        expect(result!.data).toBeInstanceOf(Blob)
        expect(result!.data.type).toBe('')
        expect(asBytes(await result!.data.arrayBuffer())).toEqual([1, 2, 3])

        const meta = await core.getMeta('blob')
        expect(meta).toMatchObject({
            size: 3,
        })
    })

    it('reads independent Blob copies, including empty and missing records', async () => {
        const { core } = await createCore({ maxFiles: 2 })
        await expect(core.read('missing', 'blob-copy')).resolves.toBeNull()
        await core.write('a', bytes(0, 128, 255), { dataImageId: 'original' })
        await core.write('empty', new ArrayBuffer(0), { dataImageId: 'empty' })
        const empty = await core.read('empty', 'blob-copy')
        expect(empty!.data.size).toBe(0)
        const copy = await core.read('a', 'blob-copy')
        expect(copy!.data).toBeInstanceOf(Blob)
        expect(copy!.data.type).toBe('')
        expect(copy!.meta.metadata.dataImageId).toBe('original')
        // Reading the copy participates in LRU just like other read targets.
        expect(
            (await core.write('b', 'new', { dataImageId: 'b' })).evicted
        ).toEqual(['empty'])
        await core.destroy()
        expect(asBytes(await copy!.data.arrayBuffer())).toEqual([0, 128, 255])
        expect(await empty!.data.text()).toBe('')
    })

    it('writes and reads File values', async () => {
        const { core } = await createCore()
        const file = new File([new Uint8Array([4, 5])], 'photo.png', {
            type: 'image/png',
            lastModified: 12_345,
        })

        await core.write('file', file, {
            dataImageId: 'file',
        })

        const result = await core.read('file', 'file')

        expect(result).not.toBeNull()
        expect(result!.data.name).toBe('file')
        expect(result!.data.type).toBe('')
        expect(asBytes(await result!.data.arrayBuffer())).toEqual([4, 5])

        const meta = await core.getMeta('file')
        expect(meta).toMatchObject({ size: 2 })
        expect(result!.data.lastModified).toBe(meta!.updatedAt)
    })

    it('rejects transfer for non-ArrayBuffer sources', async () => {
        const { core } = await createCore()

        await expect(
            core.write(
                'text',
                'hello',
                { dataImageId: 'text' },
                {
                    transfer: true,
                }
            )
        ).rejects.toMatchObject({
            code: 'INVALID_OPTION',
        })
    })

    it('reads into a caller-provided SharedArrayBuffer', async () => {
        const { core } = await createCore()

        await core.write('a', bytes(9, 8, 7, 6), {
            dataImageId: 'image-1',
        })

        const target = new SharedArrayBuffer(4)
        const result = await core.read('a', target)

        expect(result).not.toBeNull()
        expect(result!.data).toBe(target)
        expect(asBytes(target)).toEqual([9, 8, 7, 6])
    })

    it('allocates a SharedArrayBuffer when requested', async () => {
        const { core } = await createCore()

        await core.write('a', bytes(1, 2), { dataImageId: 'image-1' })

        const result = await core.read('a', 'sharedarraybuffer')

        expect(result).not.toBeNull()
        expect(result!.data).toBeInstanceOf(SharedArrayBuffer)
        expect(asBytes(result!.data)).toEqual([1, 2])
    })

    it('rejects a target that is too small', async () => {
        const { core } = await createCore()

        await core.write('a', bytes(1, 2, 3), {
            dataImageId: 'image-1',
        })

        await expect(
            core.read('a', new SharedArrayBuffer(2))
        ).rejects.toMatchObject({
            code: 'BUFFER_TOO_SMALL',
        })
    })

    it('preserves a record when reading fails with a temporary file lock', async () => {
        const { core, fileStore } = await createCore()
        await core.write('a', bytes(1, 2, 3), { dataImageId: 'image-1' })
        const before = await core.getMeta('a')
        const error = new DOMException(
            'File is locked',
            'NoModificationAllowedError'
        )
        vi.spyOn(fileStore, 'read').mockRejectedValueOnce(error)

        await expect(core.read('a', 'arraybuffer')).rejects.toBe(error)
        await expect(core.getMeta('a')).resolves.toEqual(before)
        await expect(fileStore.list()).resolves.toEqual(['file-1.bin'])
        await expect(core.stats()).resolves.toMatchObject({
            count: 1,
            bytes: 3,
        })
        const result = await core.read('a', 'arraybuffer')
        expect(asBytes(result!.data)).toEqual([1, 2, 3])
    })

    it('reports a missing file without deleting metadata', async () => {
        const { core, fileStore } = await createCore()
        await core.write('a', bytes(1, 2, 3), { dataImageId: 'image-1' })
        const [file] = await fileStore.list()
        await fileStore.remove(file)

        await expect(core.read('a', 'arraybuffer')).rejects.toMatchObject({
            code: 'FILE_MISSING',
            details: { id: 'a', file },
        })
        await expect(core.read('a', 'blob')).rejects.toMatchObject({
            code: 'FILE_MISSING',
            details: { id: 'a', file },
        })
        await expect(core.read('a', 'blob-copy')).rejects.toMatchObject({
            code: 'FILE_MISSING',
            details: { id: 'a', file },
        })
        await expect(core.readAt('a', 0, 1)).resolves.toBeNull()
        await expect(core.has('a')).resolves.toBe(true)
        await expect(core.getMeta('a')).resolves.not.toBeNull()
        await expect(core.stats()).resolves.toMatchObject({ count: 1 })
    })

    it('reports a corrupted file without deleting metadata', async () => {
        const { core, fileStore } = await createCore()
        await core.write('a', bytes(1, 2, 3), { dataImageId: 'image-1' })
        const [file] = await fileStore.list()
        await fileStore.write(file, bytes(1))

        await expect(core.read('a', 'arraybuffer')).rejects.toMatchObject({
            code: 'FILE_CORRUPTED',
            details: { id: 'a', file, expected: 3, actual: 1 },
        })
        await expect(core.read('a', 'blob')).rejects.toMatchObject({
            code: 'FILE_CORRUPTED',
            details: { id: 'a', file, expected: 3, actual: 1 },
        })
        await expect(core.read('a', 'blob-copy')).rejects.toMatchObject({
            code: 'FILE_CORRUPTED',
            details: { id: 'a', file, expected: 3, actual: 1 },
        })
        await expect(core.has('a')).resolves.toBe(true)
        await expect(core.stats()).resolves.toMatchObject({ count: 1 })
    })

    it('preserves a record when SharedArrayBuffer is unavailable', async () => {
        const { core, fileStore } = await createCore()
        await core.write('a', bytes(1, 2, 3), { dataImageId: 'image-1' })
        vi.stubGlobal('SharedArrayBuffer', undefined)

        await expect(core.read('a', 'sharedarraybuffer')).rejects.toMatchObject(
            {
                code: 'SAB_UNAVAILABLE',
            }
        )
        await expect(core.has('a')).resolves.toBe(true)
        await expect(fileStore.list()).resolves.toEqual(['file-1.bin'])
        const result = await core.read('a', 'arraybuffer')
        expect(asBytes(result!.data)).toEqual([1, 2, 3])
    })

    it('evicts the least recently used entry', async () => {
        const { core } = await createCore({ maxFiles: 2 })

        await core.write('a', bytes(1), { dataImageId: 'a' })
        await core.write('b', bytes(2), { dataImageId: 'b' })

        await core.read('a', 'arraybuffer')

        const write = await core.write('c', bytes(3), {
            dataImageId: 'c',
        })

        expect(write.evicted).toEqual(['b'])
        await expect(core.has('a')).resolves.toBe(true)
        await expect(core.has('b')).resolves.toBe(false)
        await expect(core.has('c')).resolves.toBe(true)
    })

    it('keeps a committed write when eviction fails and retries on prune', async () => {
        const { core } = await createCore({ maxFiles: 1 })

        await core.write('a', bytes(1), { dataImageId: 'a' })
        const eviction = vi
            .spyOn(MetaStore.prototype, 'evictTo')
            .mockRejectedValueOnce(new Error('eviction failed'))

        const result = await core.write('b', bytes(2), {
            dataImageId: 'b',
        })

        expect(result.meta.id).toBe('b')
        expect(result.evicted).toEqual([])
        await expect(core.stats()).resolves.toMatchObject({ count: 2 })

        eviction.mockRestore()

        await expect(core.prune()).resolves.toEqual(['a'])
        await expect(core.has('a')).resolves.toBe(false)
        await expect(core.has('b')).resolves.toBe(true)
    })

    it('does not touch LRU from getMeta', async () => {
        const { core } = await createCore({ maxFiles: 2 })

        await core.write('a', bytes(1), { dataImageId: 'a' })
        await core.write('b', bytes(2), { dataImageId: 'b' })

        await core.getMeta('a')

        const write = await core.write('c', bytes(3), {
            dataImageId: 'c',
        })

        expect(write.evicted).toEqual(['a'])
    })

    it('invalidates by indexed metadata', async () => {
        const { core } = await createCore()

        await core.write('a', bytes(1), { dataImageId: 'x' })
        await core.write('b', bytes(2), { dataImageId: 'x' })
        await core.write('c', bytes(3), { dataImageId: 'y' })

        const deleted = await core.invalidate('dataImageId', 'x')

        expect(deleted.sort()).toEqual(['a', 'b'])
        await expect(core.has('a')).resolves.toBe(false)
        await expect(core.has('b')).resolves.toBe(false)
        await expect(core.has('c')).resolves.toBe(true)
        await expect(core.stats()).resolves.toMatchObject({
            count: 1,
            bytes: 1,
        })
    })

    it('invalidates only by the requested indexed field', async () => {
        const { core } = await createCore({
            indexedFields: ['dataImageId', 'tag'],
        })

        await core.write('a', bytes(1), {
            dataImageId: 'x',
            tag: 't1',
        } as never)
        await core.write('b', bytes(2), {
            dataImageId: 'y',
            tag: 'x',
        } as never)
        await core.write('c', bytes(3), {
            dataImageId: 'x',
            tag: 'x',
        } as never)

        await expect(core.invalidate('dataImageId', 'x')).resolves.toEqual(
            expect.arrayContaining(['a', 'c'])
        )
        await expect(core.has('a')).resolves.toBe(false)
        await expect(core.has('c')).resolves.toBe(false)
        await expect(core.has('b')).resolves.toBe(true)
    })

    it('rejects invalidation by a non-indexed field', async () => {
        const { core } = await createCore()

        await expect(
            core.invalidate('other' as keyof Meta & string, 'x')
        ).rejects.toMatchObject({
            code: 'FIELD_NOT_INDEXED',
        })
    })

    it('rejects arrays in indexed fields', async () => {
        const { core } = await createCore()

        await expect(
            core.write('a', bytes(1), {
                dataImageId: ['x'] as never,
            })
        ).rejects.toMatchObject({
            code: 'UNSUPPORTED_INDEX_VALUE',
        })

        await expect(core.stats()).resolves.toMatchObject({
            count: 0,
            bytes: 0,
        })
    })

    it('stores flat metadata with arrays of primitives', async () => {
        const { core } = await createCore()
        const metadata = {
            dataImageId: 'a',
            tags: ['x', 'y'],
            values: [1, true, null],
        }

        await core.write('a', bytes(1), metadata as never)

        const result = await core.read('a', 'arraybuffer')
        expect(result!.meta.metadata).toEqual(metadata)
    })

    it('aborts a write before touching storage', async () => {
        const { core, fileStore } = await createCore()
        const controller = new AbortController()
        controller.abort()

        await expect(
            core.write(
                'a',
                bytes(1),
                { dataImageId: 'a' },
                { signal: controller.signal }
            )
        ).rejects.toMatchObject({ code: 'ABORTED' })

        await expect(core.stats()).resolves.toMatchObject({ count: 0 })
        await expect(fileStore.list()).resolves.toEqual([])
    })

    it('aborts a read without deleting metadata', async () => {
        const { core, fileStore } = await createCore()
        await core.write('a', bytes(1), { dataImageId: 'a' })
        const controller = new AbortController()
        controller.abort()

        await expect(
            core.read('a', 'arraybuffer', controller.signal)
        ).rejects.toMatchObject({ code: 'ABORTED' })

        await expect(core.has('a')).resolves.toBe(true)
        await expect(fileStore.list()).resolves.toEqual(['file-1.bin'])
    })

    it('detaches metadata from the caller before file I/O', async () => {
        const { core } = await createCore()
        const metadata = {
            dataImageId: 'a',
            tags: ['x'],
        }

        const write = core.write('a', bytes(1), metadata as never)
        metadata.tags.push('y')
        await write

        const result = await core.read('a', 'arraybuffer')
        expect(result!.meta.metadata).toEqual({
            dataImageId: 'a',
            tags: ['x'],
        })
    })

    it('rejects nested metadata values', async () => {
        const { core } = await createCore()

        await expect(
            core.write('a', bytes(1), {
                dataImageId: 'a',
                nested: { value: 1 },
            } as never)
        ).rejects.toMatchObject({
            code: 'INVALID_METADATA',
        })

        await expect(
            core.write('b', bytes(1), {
                dataImageId: 'b',
                nested: [[1]],
            } as never)
        ).rejects.toMatchObject({
            code: 'INVALID_METADATA',
        })
    })

    it('replaces an existing id without increasing the count', async () => {
        const { core, fileStore } = await createCore()

        await core.write('a', bytes(1, 2, 3), {
            dataImageId: 'a',
        })
        await core.write('a', bytes(4, 5), {
            dataImageId: 'a',
        })

        await expect(core.stats()).resolves.toMatchObject({
            count: 1,
            bytes: 2,
        })

        const result = await core.read('a', 'arraybuffer')
        expect(asBytes(result!.data)).toEqual([4, 5])
        await expect(fileStore.list()).resolves.toEqual(['file-2.bin'])
    })

    it('preserves old bytes, metadata and indexes when the write transaction aborts', async () => {
        const { core, fileStore } = await createCore()
        await core.write('a', bytes(1, 2), { dataImageId: 'old' })
        const before = await core.getMeta('a')
        const put = IDBObjectStore.prototype.put
        const spy = vi
            .spyOn(IDBObjectStore.prototype, 'put')
            .mockImplementation(function (
                this: IDBObjectStore,
                value: unknown,
                key?: IDBValidKey
            ) {
                const request = put.call(this, value, key)
                if (this.name === 'config') {
                    request.addEventListener(
                        'success',
                        () => this.transaction.abort(),
                        { once: true }
                    )
                }
                return request
            })

        await expect(
            core.write('a', bytes(9, 8, 7), { dataImageId: 'new' })
        ).rejects.toMatchObject({ name: 'AbortError' })
        spy.mockRestore()

        await expect(core.getMeta('a')).resolves.toEqual(before)
        await expect(core.stats()).resolves.toMatchObject({
            count: 1,
            bytes: 2,
        })
        await expect(fileStore.list()).resolves.toEqual(['file-1.bin'])
        const read = await core.read('a', 'arraybuffer')
        expect(asBytes(read!.data)).toEqual([1, 2])
        await expect(core.invalidate('dataImageId', 'new')).resolves.toEqual([])
        await expect(core.invalidate('dataImageId', 'old')).resolves.toEqual([
            'a',
        ])
    })

    it('removes orphan files and broken metadata on recover', async () => {
        const fileStore = new MemoryFileStore()
        const { core } = await createCore({ fileStore })

        await core.write('a', bytes(1, 2), { dataImageId: 'a' })
        await core.write('b', bytes(3), { dataImageId: 'b' })
        await fileStore.write('orphan.bin', bytes(9))
        await fileStore.remove('file-2.bin')

        const firstMeta = await core.getMeta('a')
        expect(firstMeta).not.toBeNull()

        core.close()

        const second = await StorageCore.create<Meta>({
            namespace: core.namespace,
            storageVersion: 1,
            indexedFields: ['dataImageId'],
            fileStore,
        })
        cores.push(second)

        await expect(fileStore.has('orphan.bin')).resolves.toBe(false)
        await expect(fileStore.list()).resolves.toEqual(['file-1.bin'])
        await expect(second.has('a')).resolves.toBe(true)
        await expect(second.has('b')).resolves.toBe(false)
    })

    it('destroys the namespace database and files', async () => {
        const { core, fileStore } = await createCore()

        await core.write('a', bytes(1), { dataImageId: 'a' })
        await core.destroy()

        await expect(fileStore.list()).resolves.toEqual([])
        await expect(core.stats()).rejects.toMatchObject({ code: 'CLOSED' })

        const reopened = await StorageCore.create<Meta>({
            namespace: core.namespace,
            storageVersion: 1,
            indexedFields: ['dataImageId'],
            fileStore,
        })
        cores.push(reopened)
        await expect(reopened.has('a')).resolves.toBe(false)
        await expect(reopened.stats()).resolves.toMatchObject({
            count: 0,
            bytes: 0,
        })
    })

    it('keeps the namespace configuration after clear', async () => {
        const { core, fileStore } = await createCore()

        await core.write('a', bytes(1), { dataImageId: 'a' })
        await core.clear()

        await expect(core.stats()).resolves.toMatchObject({
            count: 0,
            bytes: 0,
        })
        await expect(fileStore.list()).resolves.toEqual([])
        await expect(core.read('a', 'arraybuffer')).resolves.toBeNull()

        const reopened = await StorageCore.create<Meta>({
            namespace: core.namespace,
            storageVersion: 1,
            indexedFields: ['dataImageId'],
            fileStore,
        })
        cores.push(reopened)
        await expect(reopened.stats()).resolves.toMatchObject({
            count: 0,
            bytes: 0,
        })

        await expect(
            StorageCore.create<Meta>({
                namespace: core.namespace,
                storageVersion: 1,
                indexedFields: ['dataImageId'],
                maxFiles: 1,
                fileStore,
            })
        ).rejects.toMatchObject({ code: 'CONFIG_MISMATCH' })
    })

    it('rejects ids that are too long for an OPFS file name', async () => {
        const { core } = await createCore()

        await expect(
            core.write('a'.repeat(201), bytes(1), {
                dataImageId: 'long',
            })
        ).rejects.toMatchObject({
            code: 'INVALID_ID',
        })
    })

    it('deletes an entry', async () => {
        const { core } = await createCore()

        await core.write('a', bytes(1), { dataImageId: 'a' })

        await expect(core.delete('a')).resolves.toBe(true)
        await expect(core.delete('a')).resolves.toBe(false)
        await expect(core.read('a', 'arraybuffer')).resolves.toBeNull()
    })
})
