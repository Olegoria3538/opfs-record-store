import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOpfsRecordStore, OpfsRecordStore } from '../src/client.js'
import { OpfsRecordStoreError } from '../src/errors.js'
import type { JsonObject, OpfsRecordStoreOptions } from '../src/types.js'
import type { WorkerRequest, WorkerResponse } from '../src/worker/protocol.js'

afterEach(() => vi.useRealTimers())

async function flushMicrotasks(): Promise<void> {
    for (let index = 0; index < 8; index++) {
        await Promise.resolve()
    }
}

function createClient(autoReady = true) {
    const messages: WorkerRequest[] = []
    const worker = {
        onmessage: null as ((event: { data: WorkerResponse }) => void) | null,
        onerror: null as ((event: { message: string }) => void) | null,
        onmessageerror: null as (() => void) | null,
        terminate: vi.fn(),
        postMessage(message: WorkerRequest) {
            messages.push(message)
            if (message.type === 'init' && autoReady) {
                queueMicrotask(() =>
                    worker.onmessage!({ data: { type: 'ready' } })
                )
            }
        },
    }
    const storage = createOpfsRecordStore({
        namespace: 'client-test',
        storageVersion: 1,
        indexedFields: [],
        workerFactory: () => worker as unknown as Worker,
    })
    return { storage, worker, messages }
}

describe('client close', () => {
    it('waits for queued work longer than one second before terminating', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const { storage, worker, messages } = createClient()
        const read = storage.read('a', 'text')
        const close = storage.close()
        const finished = vi.fn()
        void close.then(finished)
        await vi.advanceTimersByTimeAsync(2_000)

        expect(messages.map(message => message.type)).toEqual(['init', 'call'])
        expect(worker.terminate).not.toHaveBeenCalled()
        expect(finished).not.toHaveBeenCalled()
        await expect(storage.has('a')).rejects.toMatchObject({ code: 'CLOSED' })

        worker.onmessage!({
            data: { type: 'response', requestId: 1, ok: true, value: null },
        })
        await expect(read).resolves.toBeNull()
        await Promise.resolve()
        expect(messages.map(message => message.type)).toEqual([
            'init',
            'call',
            'close',
        ])
        worker.onmessage!({
            data: {
                type: 'response',
                requestId: 2,
                ok: true,
                value: undefined,
            },
        })
        await close
        expect(worker.terminate).toHaveBeenCalledOnce()
    })

    it('settles close and pending work if the worker fails while draining', async () => {
        const { storage, worker, messages } = createClient()
        const pending = storage.has('a')
        const rejected = expect(pending).rejects.toMatchObject({
            code: 'WORKER_ERROR',
        })
        const close = storage.close()
        await Promise.resolve()
        await Promise.resolve()
        expect(messages.some(message => message.type === 'call')).toBe(true)
        worker.onerror!({ message: 'worker crashed' })
        await rejected
        await close
        await expect(storage.has('a')).rejects.toMatchObject({
            code: 'WORKER_ERROR',
        })
    })
})

describe('client abort', () => {
    it.each(['ready', 'init-error'] as const)(
        'aborts before initialization finishes with %s',
        async type => {
            vi.useFakeTimers()
            const { storage, worker, messages } = createClient(false)
            const controller = new AbortController()
            const settled = vi.fn()
            const read = storage.read('a', 'text', {
                signal: controller.signal,
            })
            void read.then(settled, settled)

            controller.abort()
            await flushMicrotasks()
            expect(settled).toHaveBeenCalledWith(
                expect.objectContaining({ code: 'ABORTED' })
            )

            worker.onmessage!({
                data:
                    type === 'ready'
                        ? { type }
                        : {
                              type,
                              error: { name: 'Error', code: 'WORKER_ERROR' },
                          },
            })
            await flushMicrotasks()
            expect(messages.map(message => message.type)).toEqual(['init'])
            await expect(read).rejects.toMatchObject({ code: 'ABORTED' })
        }
    )

    it('rejects an already aborted operation without sending a call', async () => {
        const { storage, messages } = createClient()
        const controller = new AbortController()
        controller.abort()

        await expect(
            storage.read('a', 'arraybuffer', {
                signal: controller.signal,
            })
        ).rejects.toMatchObject({ code: 'ABORTED' })

        expect(messages.map(message => message.type)).toEqual(['init'])
    })

    it('sends abort and rejects with the worker ABORTED response', async () => {
        const { storage, worker, messages } = createClient()
        const controller = new AbortController()
        const read = storage.read('a', 'arraybuffer', {
            signal: controller.signal,
        })
        const settled = vi.fn()
        void read.then(settled, settled)

        await flushMicrotasks()
        expect(messages.map(message => message.type)).toEqual(['init', 'call'])

        controller.abort()
        await flushMicrotasks()

        const abort = messages.find(message => message.type === 'abort')!
        expect(abort).toEqual({ type: 'abort', requestId: 1 })
        // The worker must stop touching caller-owned buffers before rejection.
        expect(settled).not.toHaveBeenCalled()

        worker.onmessage!({
            data: {
                type: 'response',
                requestId: 1,
                ok: false,
                error: {
                    name: 'OpfsRecordStoreError',
                    code: 'ABORTED',
                    message: 'aborted',
                },
            },
        })

        await expect(read).rejects.toMatchObject({ code: 'ABORTED' })
    })
})

describe('client destroy', () => {
    it('terminates on a fatal destroy error and rejects future operations', async () => {
        const { storage, worker, messages } = createClient()
        const destroy = storage.destroy()
        const rejected = expect(destroy).rejects.toMatchObject({
            code: 'PERMISSION_DENIED',
        })
        await flushMicrotasks()
        worker.onmessage!({
            data: {
                type: 'fatal-error',
                error: {
                    name: 'OpfsRecordStoreError',
                    code: 'PERMISSION_DENIED',
                    message: 'Cannot delete files',
                },
            },
        })
        await rejected
        expect(worker.terminate).toHaveBeenCalled()
        await expect(storage.stats()).rejects.toMatchObject({
            code: 'PERMISSION_DENIED',
        })
        expect(messages.map(message => message.type)).toEqual([
            'init',
            'destroy',
        ])
    })

    it('waits for accepted work, sends destroy and terminates', async () => {
        const { storage, worker, messages } = createClient()
        const pending = storage.has('a')
        const destroy = storage.destroy()

        await flushMicrotasks()
        expect(messages.map(message => message.type)).toEqual(['init', 'call'])
        expect(worker.terminate).not.toHaveBeenCalled()

        worker.onmessage!({
            data: { type: 'response', requestId: 1, ok: true, value: true },
        })
        await pending
        await Promise.resolve()
        expect(messages.map(message => message.type)).toEqual([
            'init',
            'call',
            'destroy',
        ])

        worker.onmessage!({
            data: {
                type: 'response',
                requestId: 2,
                ok: true,
                value: undefined,
            },
        })
        await destroy
        expect(worker.terminate).toHaveBeenCalledOnce()
        await expect(storage.stats()).rejects.toMatchObject({ code: 'CLOSED' })
    })

    it('remains usable when destroy is rejected', async () => {
        const { storage, worker, messages } = createClient()
        const destroy = storage.destroy()

        await flushMicrotasks()
        expect(messages.map(message => message.type)).toEqual([
            'init',
            'destroy',
        ])

        worker.onmessage!({
            data: {
                type: 'response',
                requestId: 1,
                ok: false,
                error: {
                    name: 'OpfsRecordStoreError',
                    code: 'STORAGE_IN_USE',
                    message: 'busy',
                },
            },
        })
        await expect(destroy).rejects.toMatchObject({
            code: 'STORAGE_IN_USE',
        })
        expect(worker.terminate).not.toHaveBeenCalled()

        const call = storage.has('a')
        await flushMicrotasks()
        const callMessage = messages.find(message => message.type === 'call')!

        worker.onmessage!({
            data: {
                type: 'response',
                requestId: callMessage.requestId,
                ok: true,
                value: true,
            },
        })
        await expect(call).resolves.toBe(true)

        const close = storage.close()
        await flushMicrotasks()
        const closeMessage = messages.find(message => message.type === 'close')!

        worker.onmessage!({
            data: {
                type: 'response',
                requestId: closeMessage.requestId,
                ok: true,
                value: undefined,
            },
        })
        await close
    })
})

describe('synchronous factory', () => {
    it.each([
        [{ storageVersion: NaN }, 'INVALID_STORAGE_VERSION'],
        [{ storageVersion: Infinity }, 'INVALID_STORAGE_VERSION'],
        [{ storageVersion: -Infinity }, 'INVALID_STORAGE_VERSION'],
        [{ storageVersion: undefined }, 'INVALID_STORAGE_VERSION'],
        [{ storageVersion: null }, 'INVALID_STORAGE_VERSION'],
        [{ storageVersion: '' }, 'INVALID_STORAGE_VERSION'],
        [{ indexedFields: undefined }, 'INVALID_METADATA'],
        [{ indexedFields: null }, 'INVALID_METADATA'],
        [{ indexedFields: 'group' }, 'INVALID_METADATA'],
        [{ indexedFields: [42] }, 'INVALID_METADATA'],
        [{ indexedFields: ['group', null] }, 'INVALID_METADATA'],
        [{ indexedFields: [''] }, 'INVALID_METADATA'],
        [{ namespace: '' }, 'INVALID_NAMESPACE'],
        [{ maxFiles: 0 }, 'INVALID_MAX_FILES'],
    ])(
        'rejects invalid options %j before allocating resources',
        (invalid, code) => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
            const workerFactory = vi.fn(
                () =>
                    ({
                        terminate: vi.fn(),
                        postMessage: vi.fn(),
                    }) as unknown as Worker
            )
            const options = {
                namespace: 'test',
                storageVersion: 1,
                indexedFields: [],
                ...invalid,
                workerFactory,
            } as unknown as OpfsRecordStoreOptions<JsonObject>

            for (const create of [
                createOpfsRecordStore,
                OpfsRecordStore.create,
            ]) {
                let caught: unknown
                try {
                    create(options)
                } catch (error) {
                    caught = error
                }
                expect(caught).toBeInstanceOf(OpfsRecordStoreError)
                expect(caught).toMatchObject({ code })
            }
            expect(workerFactory).not.toHaveBeenCalled()
            expect(vi.getTimerCount()).toBe(0)
        }
    )

    it('returns an instance immediately and holds calls until initialization completes', async () => {
        const { storage, worker, messages } = createClient(false)
        expect(messages[0]).toEqual({
            type: 'init',
            options: {
                namespace: 'client-test',
                storageVersion: '1',
                indexedFields: [],
                maxFiles: Infinity,
            },
        })
        expect(storage).toBeInstanceOf(OpfsRecordStore)
        expect(storage).not.toBeInstanceOf(Promise)
        const has = storage.has('a')
        const read = storage.read('a', 'text')
        const close = storage.close()
        await Promise.resolve()
        expect(messages.map(message => message.type)).toEqual(['init'])
        await expect(storage.has('b')).rejects.toMatchObject({ code: 'CLOSED' })

        worker.onmessage!({ data: { type: 'ready' } })
        await Promise.resolve()
        await Promise.resolve()
        expect(messages.map(message => message.type)).toEqual([
            'init',
            'call',
            'call',
        ])
        worker.onmessage!({
            data: { type: 'response', requestId: 1, ok: true, value: false },
        })
        worker.onmessage!({
            data: { type: 'response', requestId: 2, ok: true, value: null },
        })
        await expect(has).resolves.toBe(false)
        await expect(read).resolves.toBeNull()
        await Promise.resolve()
        expect(messages.map(message => message.type)).toEqual([
            'init',
            'call',
            'call',
            'close',
        ])
        worker.onmessage!({
            data: {
                type: 'response',
                requestId: 3,
                ok: true,
                value: undefined,
            },
        })
        await close
        expect(worker.terminate).toHaveBeenCalledOnce()
    })

    it('rejects waiting and future operations with the initialization error', async () => {
        const { storage, worker, messages } = createClient(false)
        const pending = expect(storage.has('a')).rejects.toMatchObject({
            code: 'INVALID_NAMESPACE',
            message: 'invalid namespace',
        })
        worker.onmessage!({
            data: {
                type: 'init-error',
                error: {
                    name: 'OpfsRecordStoreError',
                    code: 'INVALID_NAMESPACE',
                    message: 'invalid namespace',
                },
            },
        })
        await pending
        await expect(storage.read('a', 'text')).rejects.toMatchObject({
            code: 'INVALID_NAMESPACE',
        })
        await storage.close()
        expect(messages.map(message => message.type)).toEqual(['init'])
        expect(worker.terminate).toHaveBeenCalledOnce()
    })

    it('observes an idle initialization failure before the first operation', async () => {
        const { storage, worker } = createClient(false)
        worker.onmessage!({
            data: {
                type: 'init-error',
                error: {
                    name: 'OpfsRecordStoreError',
                    code: 'STORAGE_ERROR',
                    message: 'cannot open storage',
                },
            },
        })
        // Give the runtime a turn to report any unhandled promise rejection.
        await new Promise(resolve => setTimeout(resolve, 0))
        await expect(storage.stats()).rejects.toMatchObject({
            code: 'STORAGE_ERROR',
            message: 'cannot open storage',
        })
        await storage.close()
    })

    it('waits for worker readiness without an initialization timeout', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const { storage, worker } = createClient(false)
        const finished = vi.fn()
        const close = storage.close()
        void close.then(finished)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(finished).not.toHaveBeenCalled()
        expect(worker.terminate).not.toHaveBeenCalled()
        worker.onerror!({ message: 'worker failed during initialization' })
        await close
        await expect(storage.stats()).rejects.toMatchObject({
            code: 'WORKER_ERROR',
        })
        expect(worker.terminate).toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(0)
    })

    it('wraps worker factory failures as WORKER_ERROR', () => {
        let caught: unknown

        try {
            createOpfsRecordStore({
                namespace: 'test',
                storageVersion: 1,
                indexedFields: [],
                workerFactory: () => {
                    throw new Error('factory failed')
                },
            })
        } catch (error) {
            caught = error
        }

        expect(caught).toMatchObject({
            code: 'WORKER_ERROR',
            details: { name: 'Error' },
        })
    })

    it('wraps postMessage clone failures as SERIALIZATION_ERROR', async () => {
        const worker = {
            onmessage: null as
                ((event: { data: WorkerResponse }) => void) | null,
            onerror: null,
            onmessageerror: null,
            terminate: vi.fn(),
            postMessage(message: WorkerRequest) {
                if (message.type === 'init') {
                    queueMicrotask(() =>
                        worker.onmessage!({ data: { type: 'ready' } })
                    )
                    return
                }

                throw new DOMException('Cannot clone', 'DataCloneError')
            },
        }
        const storage = createOpfsRecordStore({
            namespace: 'test',
            storageVersion: 1,
            indexedFields: [],
            workerFactory: () => worker as unknown as Worker,
        })

        await expect(storage.has('a')).rejects.toMatchObject({
            code: 'SERIALIZATION_ERROR',
        })
        await storage.close()
        expect(worker.terminate).toHaveBeenCalledOnce()
    })

    it('terminates the worker if sending init fails', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const worker = {
            terminate: vi.fn(),
            postMessage() {
                throw new DOMException('Cannot clone', 'DataCloneError')
            },
        }
        const storage = createOpfsRecordStore({
            namespace: 'test',
            storageVersion: 1,
            indexedFields: [],
            workerFactory: () => worker as unknown as Worker,
        })
        await expect(storage.has('a')).rejects.toMatchObject({
            code: 'WORKER_ERROR',
        })
        await storage.close()
        expect(worker.terminate).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
    })
})
