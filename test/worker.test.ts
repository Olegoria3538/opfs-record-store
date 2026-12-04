import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StorageCore } from '../src/storage/core.js'
import { MemoryFileStore } from '../src/storage/memory-file-store.js'
import { createOpfsRecordStoreWorker } from '../src/worker/index.js'
import { createStorageSession } from '../src/worker/session.js'
import type { JsonObject } from '../src/types.js'
import type { WorkerRequest, WorkerResponse } from '../src/worker/protocol.js'
import type { WorkerScope } from '../src/worker/scope.js'

const releaseClient = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('../src/worker/namespace-lock.js', () => ({
    withNamespaceLock: async (_dbName: string, work: () => Promise<unknown>) =>
        work(),
    acquireClientLock: async () => releaseClient,
    countClients: async () => 1,
}))

const cores: Array<StorageCore<JsonObject>> = []

afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    for (const core of cores.splice(0)) core.close()
})

function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => {
        resolve = done
    })
    return { promise, resolve }
}

describe('storage worker queue', () => {
    it('closes the session and releases its client lock after partial destruction', async () => {
        const fileStore = new MemoryFileStore()
        const options = {
            namespace: crypto.randomUUID(),
            storageVersion: '1',
            indexedFields: ['group'],
            maxFiles: Infinity,
        }
        const core = await StorageCore.create<JsonObject>({
            ...options,
            fileStore,
        })
        cores.push(core)
        await core.write('a', 'original', { group: 'x' })
        vi.spyOn(StorageCore, 'create').mockResolvedValue(core)
        vi.spyOn(fileStore, 'destroy').mockRejectedValueOnce(
            new DOMException('Cannot delete files', 'NotAllowedError')
        )
        const session = createStorageSession()
        await expect(session({ type: 'init', options })).resolves.toEqual({
            type: 'ready',
        })
        await expect(
            session({ type: 'destroy', requestId: 1 })
        ).resolves.toMatchObject({
            type: 'fatal-error',
            error: { code: 'PERMISSION_DENIED' },
        })
        expect(releaseClient).toHaveBeenCalledOnce()
        expect(await fileStore.list()).toHaveLength(1)
        await expect(core.stats()).rejects.toMatchObject({ code: 'CLOSED' })
        await expect(
            session({ type: 'call', requestId: 2, method: 'stats', args: [] })
        ).resolves.toMatchObject({ ok: false, error: { code: 'CLOSED' } })
    })

    it('aborts an in-flight write through the worker', async () => {
        const fileStore = new MemoryFileStore()
        const options = {
            namespace: crypto.randomUUID(),
            storageVersion: '1',
            indexedFields: ['group'],
            maxFiles: Infinity,
        }
        const core = await StorageCore.create<JsonObject>({
            ...options,
            fileStore,
        })
        cores.push(core)
        vi.spyOn(StorageCore, 'create').mockResolvedValue(core)

        const started = deferred<void>()
        const release = deferred<void>()
        const ready = deferred<void>()
        const completed = deferred<void>()
        const responses: WorkerResponse[] = []
        const scope: WorkerScope = {
            onmessage: null,
            postMessage(message) {
                responses.push(message)
                if (message.type === 'ready') ready.resolve()
                if (message.type === 'response' && message.requestId === 1) {
                    completed.resolve()
                }
            },
        }
        vi.stubGlobal('self', scope)
        createOpfsRecordStoreWorker()

        const write = fileStore.write.bind(fileStore)
        vi.spyOn(fileStore, 'write').mockImplementation(
            async (file, source, signal) => {
                started.resolve()
                await release.promise
                return write(file, source, signal)
            }
        )

        const send = (data: WorkerRequest) =>
            scope.onmessage!({ data } as MessageEvent<WorkerRequest>)

        send({ type: 'init', options })
        await ready.promise
        send({
            type: 'call',
            requestId: 1,
            method: 'write',
            args: ['a', 'value', { group: 'x' }, {}],
        })
        await started.promise
        send({ type: 'abort', requestId: 1 })
        release.resolve()
        await completed.promise

        expect(responses.slice(1)).toMatchObject([
            {
                type: 'response',
                requestId: 1,
                ok: false,
                error: { code: 'ABORTED' },
            },
        ])
        await expect(fileStore.list()).resolves.toEqual([])
    })

    it('serializes an extension, reads, mutations and close, and continues after errors', async () => {
        const core = await StorageCore.create<JsonObject>({
            namespace: crypto.randomUUID(),
            storageVersion: 1,
            indexedFields: ['group'],
            fileStore: new MemoryFileStore(),
        })
        cores.push(core)
        await core.write('a', 'original', { group: 'x' })
        vi.spyOn(StorageCore, 'create').mockResolvedValue(core)
        const close = vi.spyOn(core, 'close')
        const started = deferred<void>()
        const release = deferred<void>()
        const ready = deferred<void>()
        const completed = deferred<void>()
        const responses: WorkerResponse[] = []
        const scope: WorkerScope = {
            onmessage: null,
            postMessage(message) {
                responses.push(message)
                if (message.type === 'ready') ready.resolve()
                if (message.type === 'response' && message.requestId === 7)
                    completed.resolve()
            },
        }
        vi.stubGlobal('self', scope)
        createOpfsRecordStoreWorker<
            { group: string },
            { hold(): string; fail(): never }
        >({
            extensions: {
                async hold(ctx) {
                    started.resolve()
                    await release.promise
                    return (await ctx.getMeta('a'))!.metadata.group
                },
                fail() {
                    throw new Error('expected failure')
                },
            },
        })
        const send = (data: WorkerRequest) =>
            scope.onmessage!({ data } as MessageEvent<WorkerRequest>)
        send({
            type: 'init',
            options: {
                namespace: core.namespace,
                storageVersion: '1',
                indexedFields: ['group'],
                maxFiles: Infinity,
            },
        })
        await ready.promise
        send({ type: 'call', requestId: 1, method: 'hold', args: [] })
        await started.promise
        send({
            type: 'call',
            requestId: 2,
            method: 'read',
            args: ['a', 'text'],
        })
        send({ type: 'call', requestId: 3, method: 'fail', args: [] })
        send({ type: 'call', requestId: 4, method: 'clear', args: [] })
        send({ type: 'call', requestId: 5, method: 'has', args: ['a'] })
        send({ type: 'close', requestId: 6 })
        send({ type: 'call', requestId: 7, method: 'has', args: ['a'] })

        // An IndexedDB round trip lets incorrectly concurrent handlers run.
        await core.stats()
        expect(responses).toEqual([{ type: 'ready' }])
        expect(close).not.toHaveBeenCalled()
        release.resolve()
        await completed.promise

        expect(responses.slice(1)).toMatchObject([
            { requestId: 1, ok: true, value: 'x' },
            { requestId: 2, ok: true, value: { data: 'original' } },
            {
                requestId: 3,
                ok: false,
                error: {
                    code: 'EXTENSION_ERROR',
                    message: 'Extension "fail" failed',
                },
            },
            { requestId: 4, ok: true },
            { requestId: 5, ok: true, value: false },
            { requestId: 6, ok: true },
            { requestId: 7, ok: false, error: { code: 'CLOSED' } },
        ])
        expect(close).toHaveBeenCalledOnce()
    })
})
