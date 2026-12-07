import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkerRequest, WorkerResponse } from '../src/worker/protocol.js'

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.doUnmock('../src/worker/default?worker&inline')
    vi.resetModules()
})

function deferred() {
    let resolve!: () => void
    const promise = new Promise<void>(done => {
        resolve = done
    })
    return { promise, resolve }
}

async function setup(failure?: 'import' | 'constructor') {
    vi.resetModules()
    vi.stubGlobal('Worker', class {})
    const entered = deferred()
    const loading = deferred()
    const messages: WorkerRequest[] = []
    const worker = {
        onmessage: null as ((event: { data: WorkerResponse }) => void) | null,
        onerror: null,
        onmessageerror: null,
        terminate: vi.fn(),
        postMessage(message: WorkerRequest) {
            messages.push(message)
            if (message.type === 'abort') return
            queueMicrotask(() =>
                worker.onmessage!({
                    data:
                        message.type === 'init'
                            ? { type: 'ready' }
                            : {
                                  type: 'response',
                                  requestId: message.requestId,
                                  ok: true,
                                  value: true,
                              },
                })
            )
        },
    }
    const construct = vi.fn(function () {
        if (failure === 'constructor') throw new Error('constructor failed')
        return worker
    })
    const load = vi.fn(async () => {
        entered.resolve()
        await loading.promise
        if (failure === 'import') throw new Error('download failed')
        return { default: construct }
    })
    vi.doMock('../src/worker/default?worker&inline', load)
    const { createOpfsRecordStore, OpfsRecordStore } =
        await import('../src/client.js')
    const options = {
        namespace: 'lazy-test',
        storageVersion: 1,
        indexedFields: [],
    }
    return {
        createOpfsRecordStore,
        OpfsRecordStore,
        options,
        worker,
        messages,
        construct,
        load,
        entered,
        loading,
    }
}

describe('lazy default worker', () => {
    it('never loads the default module for a custom factory', async () => {
        const test = await setup()
        const storage = test.createOpfsRecordStore({
            ...test.options,
            workerFactory: () => test.worker as unknown as Worker,
        })
        await expect(storage.has('a')).resolves.toBe(true)
        await storage.close()
        expect(test.load).not.toHaveBeenCalled()
        expect(test.construct).not.toHaveBeenCalled()
        expect(test.worker.terminate).toHaveBeenCalledOnce()
    })

    it.each(['close', 'destroy'] as const)(
        'drains accepted work before %s during module loading',
        async method => {
            const test = await setup()
            const storage = test.createOpfsRecordStore(test.options)
            expect(storage).toBeInstanceOf(test.OpfsRecordStore)
            expect(storage).not.toBeInstanceOf(Promise)
            const operation = storage.has('a')
            const closing = storage[method]()
            await test.entered.promise
            expect(test.messages).toEqual([])
            expect(test.construct).not.toHaveBeenCalled()
            test.loading.resolve()
            await expect(operation).resolves.toBe(true)
            await closing
            expect(test.messages.map(message => message.type)).toEqual([
                'init',
                'call',
                method,
            ])
            expect(test.worker.terminate).toHaveBeenCalledOnce()
        }
    )

    it.each(['import', 'constructor'] as const)(
        'reports a failed %s to pending and future operations',
        async failure => {
            const test = await setup(failure)
            const storage = test.createOpfsRecordStore(test.options)
            const rejected = expect(storage.has('a')).rejects.toMatchObject({
                code: 'WORKER_ERROR',
            })
            await test.entered.promise
            test.loading.resolve()
            await rejected
            await expect(storage.stats()).rejects.toMatchObject({
                code: 'WORKER_ERROR',
            })
            await storage.close()
            expect(test.messages).toEqual([])
        }
    )

    it('waits for a slow module without an initialization timeout', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const test = await setup()
        const storage = test.createOpfsRecordStore(test.options)
        const operation = storage.has('a')
        const settled = vi.fn()
        void operation.then(settled, settled)
        const closing = storage.close()
        await test.entered.promise
        await vi.advanceTimersByTimeAsync(60_000)
        expect(settled).not.toHaveBeenCalled()
        expect(test.construct).not.toHaveBeenCalled()
        test.loading.resolve()
        await expect(operation).resolves.toBe(true)
        await closing
        expect(test.construct).toHaveBeenCalledOnce()
        expect(test.worker.terminate).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('cancels a request before the module finishes loading', async () => {
        const test = await setup()
        const storage = test.createOpfsRecordStore(test.options)
        const controller = new AbortController()
        const rejected = expect(
            storage.read('a', 'text', { signal: controller.signal })
        ).rejects.toMatchObject({ code: 'ABORTED' })
        await test.entered.promise
        controller.abort()
        await rejected
        test.loading.resolve()
        await storage.close()
        expect(test.messages.map(message => message.type)).toEqual([
            'init',
            'close',
        ])
    })
})
