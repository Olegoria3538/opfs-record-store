import {
    deserializeError,
    OpfsRecordStoreError,
    toOpfsRecordStoreError,
} from './errors.js'
import type {
    InitOptions,
    JsonObject,
    OpfsRecordStoreOptions,
    ReadOptions,
    ReadResult,
    ReadTarget,
    StoredMeta,
    WriteOptions,
    WriteResult,
    WriteSource,
} from './types.js'
import { isArrayBuffer, isSharedArrayBuffer } from './utils/buffer.js'
import { normalizeOptions } from './storage/options.js'
import type { WorkerRequest, WorkerResponse } from './worker/protocol.js'

type PendingRequest = {
    resolve: (value: unknown) => void
    reject: (error: Error) => void
}

/** Map worker extension methods to async client methods. */
export type RemoteExt<Ext> = {
    [K in keyof Ext]: Ext[K] extends (...args: infer A) => infer R
        ? (...args: A) => Promise<Awaited<R>>
        : never
}

/** Store with typed extension methods attached. */
export type RecordStoreWithExt<
    M extends JsonObject,
    K extends keyof M & string = keyof M & string,
    Ext = {},
> = OpfsRecordStore<M, K> & RemoteExt<Ext>

/** Namespace-scoped OPFS record store. */
export class OpfsRecordStore<
    M extends JsonObject,
    K extends keyof M & string = keyof M & string,
> {
    private worker: Worker | null = null
    private readonly pending = new Map<number, PendingRequest>()
    private pendingCount = 0
    private readonly idleResolvers = new Set<() => void>()
    private readonly ready: Promise<void>
    private nextRequestId = 0
    private closed = false
    private destroying = false
    private workerError: Error | null = null
    private resolveInit!: () => void
    private rejectInit!: (error: Error) => void

    private constructor(options: OpfsRecordStoreOptions<M, K>) {
        const initOptions = normalizeOptions(options)
        let worker: Worker | undefined

        try {
            if (options.workerFactory) {
                worker = options.workerFactory()
            } else if (typeof Worker === 'undefined') {
                throw new OpfsRecordStoreError(
                    'WORKER_ERROR',
                    'Worker is unavailable in this environment'
                )
            }
        } catch (error) {
            throw workerCreationError(error)
        }

        this.ready = new Promise<void>((resolve, reject) => {
            this.resolveInit = resolve
            this.rejectInit = reject
        })
        void this.ready.catch(() => undefined)

        if (worker) {
            this.initializeWorker(worker, initOptions)
        } else {
            void this.initializeDefaultWorker(initOptions)
        }
    }

    private async initializeDefaultWorker(options: InitOptions): Promise<void> {
        try {
            const { default: DefaultWorker } =
                await import('./worker/default?worker&inline')
            this.initializeWorker(new DefaultWorker(), options)
        } catch (error) {
            this.failWorker(workerCreationError(error))
        }
    }

    private initializeWorker(worker: Worker, options: InitOptions): void {
        this.worker = worker
        worker.onmessage = event => {
            this.handleMessage(event.data)
        }
        worker.onerror = event => {
            this.failWorker(
                new OpfsRecordStoreError(
                    'WORKER_ERROR',
                    event.message || 'Storage worker failed'
                )
            )
        }
        worker.onmessageerror = () => {
            this.failWorker(
                new OpfsRecordStoreError(
                    'WORKER_ERROR',
                    'Storage worker message could not be deserialized'
                )
            )
        }

        try {
            worker.postMessage({
                type: 'init',
                options,
            } satisfies WorkerRequest)
        } catch (error) {
            this.failWorker(
                new OpfsRecordStoreError(
                    'WORKER_ERROR',
                    'Failed to initialize storage worker',
                    undefined,
                    { cause: error }
                )
            )
        }
    }

    /** Create a store and attach its typed extensions; invalid options throw synchronously. */
    static create<
        M extends JsonObject,
        K extends keyof M & string = keyof M & string,
        Ext = {},
    >(options: OpfsRecordStoreOptions<M, K>): RecordStoreWithExt<M, K, Ext> {
        return attachExtensions<M, K, Ext>(new OpfsRecordStore<M, K>(options))
    }

    /**
     * Write or replace a record.
     * Use `transfer: true` with an ArrayBuffer to avoid cloning it.
     */
    async write(
        id: string,
        source: WriteSource,
        metadata: M,
        options: WriteOptions = {}
    ): Promise<WriteResult<M>> {
        if (options.transfer && !isArrayBuffer(source)) {
            throw new OpfsRecordStoreError(
                'INVALID_OPTION',
                'transfer is only supported for ArrayBuffer'
            )
        }

        const { signal, ...workerOptions } = options
        const transfer =
            options.transfer && isArrayBuffer(source) ? [source] : []

        return this.request<WriteResult<M>>(
            'write',
            [id, source, metadata, workerOptions],
            transfer,
            signal
        )
    }

    /** Read as an ArrayBuffer; null when the record is absent. */
    async read(
        id: string,
        target: 'arraybuffer',
        options?: ReadOptions
    ): Promise<ReadResult<M, ArrayBuffer> | null>
    /** Read as a SharedArrayBuffer. */
    async read(
        id: string,
        target: 'sharedarraybuffer',
        options?: ReadOptions
    ): Promise<ReadResult<M, SharedArrayBuffer> | null>
    /** Read a file-backed Blob; deleting/replacing/evicting the record may make it unreadable. */
    async read(
        id: string,
        target: 'blob',
        options?: ReadOptions
    ): Promise<ReadResult<M, Blob> | null>
    /** Read an independent Blob copy; fully reads the file into memory under the namespace lock. */
    async read(
        id: string,
        target: 'blob-copy',
        options?: ReadOptions
    ): Promise<ReadResult<M, Blob> | null>
    /** Read a file-backed File; deleting/replacing/evicting the record may make it unreadable. */
    async read(
        id: string,
        target: 'file',
        options?: ReadOptions
    ): Promise<ReadResult<M, File> | null>
    /** Read as UTF-8 text. */
    async read(
        id: string,
        target: 'text',
        options?: ReadOptions
    ): Promise<ReadResult<M, string> | null>
    /** Read directly into a caller-supplied SharedArrayBuffer. */
    async read(
        id: string,
        target: SharedArrayBuffer,
        options?: ReadOptions
    ): Promise<ReadResult<M, SharedArrayBuffer> | null>
    async read(
        id: string,
        target: ReadTarget,
        options?: ReadOptions
    ): Promise<ReadResult<
        M,
        ArrayBuffer | SharedArrayBuffer | Blob | File | string
    > | null> {
        const result = await this.request<ReadResult<
            M,
            ArrayBuffer | SharedArrayBuffer | Blob | File | string
        > | null>('read', [id, target], [], options?.signal)

        if (result && isSharedArrayBuffer(target)) {
            return { data: target, meta: result.meta }
        }

        return result
    }

    /** Return metadata without reading bytes or touching LRU. */
    async getMeta(id: string): Promise<StoredMeta<M> | null> {
        return this.request<StoredMeta<M> | null>('getMeta', [id])
    }

    /** Check metadata existence; does not verify the file. */
    async has(id: string): Promise<boolean> {
        return this.request<boolean>('has', [id])
    }

    /** Delete a record and its file; false when it did not exist. */
    async delete(id: string): Promise<boolean> {
        return this.request<boolean>('delete', [id])
    }

    /** Delete records whose indexed field equals the value. */
    async invalidate<F extends K>(name: F, value: M[F]): Promise<string[]> {
        return this.request<string[]>('invalidate', [name, value])
    }

    /** List metadata for every record in the namespace. */
    async list(): Promise<Array<StoredMeta<M>>> {
        return this.request<Array<StoredMeta<M>>>('list', [])
    }

    /** Return record count, total bytes and the `maxFiles` limit. */
    async stats(): Promise<{
        count: number
        bytes: number
        maxFiles: number
    }> {
        return this.request('stats', [])
    }

    /** Evict least recently used records down to `maxFiles`. */
    async prune(): Promise<string[]> {
        return this.request<string[]>('prune', [])
    }

    /** Delete all records and files, keeping namespace configuration. */
    async clear(): Promise<void> {
        await this.request<void>('clear', [])
    }

    /** Call a custom worker extension method. */
    call<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
        return this.request<T>(method, args)
    }

    /** Wait for accepted work, then stop the worker. */
    async close(): Promise<void> {
        if (this.closed || this.destroying) return
        this.closed = true

        try {
            await this.ready.catch(() => undefined)
            // Wait for every operation accepted before close() was called.
            // New operations are rejected by the `closed` check above.
            await this.waitForIdle()
            if (!this.workerError) {
                await this.sendControl('close').catch(() => undefined)
            }
        } finally {
            this.worker?.terminate()
            this.rejectAll(
                new OpfsRecordStoreError('CLOSED', 'Storage is closed')
            )
        }
    }

    private request<T>(
        method: string,
        args: unknown[],
        transfer: Transferable[] = [],
        signal?: AbortSignal
    ): Promise<T> {
        if (this.workerError) return Promise.reject(this.workerError)

        if (this.closed || this.destroying) {
            return Promise.reject(
                new OpfsRecordStoreError(
                    'CLOSED',
                    this.destroying
                        ? 'Storage is being destroyed'
                        : 'Storage is closed'
                )
            )
        }

        if (signal?.aborted) {
            return Promise.reject(
                new OpfsRecordStoreError('ABORTED', 'Operation aborted')
            )
        }

        return this.track(
            new Promise<T>((resolve, reject) => {
                let settled = false
                let requestId: number | null = null

                const cleanup = () => {
                    signal?.removeEventListener('abort', onAbort)
                }

                const finish = (settle: () => void) => {
                    if (settled) return
                    settled = true
                    cleanup()
                    settle()
                }

                const onAbort = () => {
                    if (requestId === null) {
                        finish(() =>
                            reject(
                                new OpfsRecordStoreError(
                                    'ABORTED',
                                    'Operation aborted'
                                )
                            )
                        )
                        return
                    }
                    if (!this.pending.has(requestId)) return

                    try {
                        this.worker!.postMessage({
                            type: 'abort',
                            requestId,
                        } satisfies WorkerRequest)
                    } catch {
                        // The worker error path rejects the pending request.
                    }
                }

                signal?.addEventListener('abort', onAbort, { once: true })

                this.ready.then(
                    () => {
                        if (settled) return

                        if (this.workerError) {
                            const error = this.workerError
                            finish(() => reject(error))
                            return
                        }

                        if (signal?.aborted) {
                            finish(() =>
                                reject(
                                    new OpfsRecordStoreError(
                                        'ABORTED',
                                        'Operation aborted'
                                    )
                                )
                            )
                            return
                        }

                        const id = ++this.nextRequestId
                        requestId = id

                        this.pending.set(id, {
                            resolve: value => finish(() => resolve(value as T)),
                            reject: error => finish(() => reject(error)),
                        })

                        try {
                            this.worker!.postMessage(
                                {
                                    type: 'call',
                                    requestId: id,
                                    method,
                                    args,
                                } satisfies WorkerRequest,
                                transfer
                            )
                        } catch (error) {
                            this.pending.delete(id)
                            finish(() => reject(toOpfsRecordStoreError(error)))
                        }
                    },
                    error => finish(() => reject(error as Error))
                )
            })
        )
    }

    private track<T>(promise: Promise<T>): Promise<T> {
        this.pendingCount++

        const finish = () => {
            this.pendingCount--

            if (this.pendingCount === 0) {
                for (const resolve of this.idleResolvers) resolve()
                this.idleResolvers.clear()
            }
        }

        void promise.then(finish, finish)
        return promise
    }

    private waitForIdle(): Promise<void> {
        if (this.pendingCount === 0) return Promise.resolve()

        return new Promise(resolve => {
            this.idleResolvers.add(resolve)
        })
    }

    /** Delete the current database and OPFS directory, then stop the worker. */
    async destroy(): Promise<void> {
        if (this.closed || this.destroying) {
            throw new OpfsRecordStoreError('CLOSED', 'Storage is closed')
        }

        this.destroying = true

        try {
            await this.ready.catch(() => undefined)
            await this.waitForIdle()

            if (this.workerError) throw this.workerError

            await this.sendControl('destroy')
            this.closed = true
        } catch (error) {
            this.destroying = false
            throw error
        } finally {
            if (this.closed) {
                this.worker?.terminate()
                this.rejectAll(
                    new OpfsRecordStoreError('CLOSED', 'Storage is closed')
                )
            }
        }
    }

    private sendControl(type: 'close' | 'destroy'): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            const requestId = ++this.nextRequestId

            this.pending.set(requestId, {
                resolve: () => resolve(),
                reject,
            })

            try {
                this.worker!.postMessage({
                    type,
                    requestId,
                } satisfies WorkerRequest)
            } catch (error) {
                this.pending.delete(requestId)
                reject(toOpfsRecordStoreError(error))
            }
        })
    }

    private handleMessage(message: WorkerResponse): void {
        if (message.type === 'ready') {
            this.resolveInit()
            return
        }

        if (message.type === 'init-error' || message.type === 'fatal-error') {
            this.failWorker(deserializeError(message.error))
            return
        }

        const pending = this.pending.get(message.requestId)

        if (!pending) return

        this.pending.delete(message.requestId)

        if (message.ok) {
            pending.resolve(message.value)
        } else {
            pending.reject(deserializeError(message.error))
        }
    }

    private failWorker(error: Error): void {
        if (this.workerError) return
        this.workerError = error
        this.closed = true
        this.worker?.terminate()
        this.rejectInit(error)
        this.rejectAll(error)
    }

    private rejectAll(error: Error): void {
        for (const pending of this.pending.values()) {
            pending.reject(error)
        }
        this.pending.clear()
    }
}

/**
 * Create a store synchronously; operations await initialization.
 * Default worker loading/creation failures reject operations with `WORKER_ERROR`.
 * @throws {OpfsRecordStoreError} When options are invalid, Worker is unavailable, or a custom worker factory throws.
 */
export function createOpfsRecordStore<
    M extends JsonObject,
    K extends keyof M & string = keyof M & string,
    Ext = {},
>(options: OpfsRecordStoreOptions<M, K>): RecordStoreWithExt<M, K, Ext> {
    return OpfsRecordStore.create<M, K, Ext>(options)
}

function attachExtensions<
    M extends JsonObject,
    K extends keyof M & string = keyof M & string,
    Ext = {},
>(storage: OpfsRecordStore<M, K>): RecordStoreWithExt<M, K, Ext> {
    return new Proxy(storage, {
        get(target, property, receiver) {
            if (property === 'then') return undefined

            if (Reflect.has(target, property)) {
                return Reflect.get(target, property, receiver)
            }

            if (typeof property !== 'string') return undefined

            return (...args: unknown[]) => target.call(property, ...args)
        },
    }) as RecordStoreWithExt<M, K, Ext>
}

function workerCreationError(error: unknown): OpfsRecordStoreError {
    if (error instanceof OpfsRecordStoreError) return error
    return new OpfsRecordStoreError(
        'WORKER_ERROR',
        'Failed to create storage worker',
        { name: error instanceof Error ? error.name : undefined },
        { cause: error }
    )
}
