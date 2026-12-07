import { OpfsRecordStoreError, serializeError } from '../errors.js'
import { StorageCore } from '../storage/core.js'
import type {
    JsonObject,
    JsonPrimitive,
    ReadTarget,
    StoredMeta,
    WriteOptions,
    WriteSource,
} from '../types.js'
import { buildDbName, normalizeOptions } from '../storage/options.js'
import { throwIfAborted } from '../utils/abort.js'
import {
    acquireClientLock,
    countClients,
    withNamespaceLock,
} from './namespace-lock.js'
import type {
    CallRequest,
    CloseRequest,
    DestroyRequest,
    InitRequest,
    SessionRequest,
    WorkerResponse,
} from './protocol.js'

/** Context available to worker-side extension methods. */
export type ExtensionContext<M extends JsonObject> = {
    /** Namespace of the current store. */
    namespace: string
    /** Read metadata without touching LRU. */
    getMeta(id: string): Promise<StoredMeta<M> | null>
    /** Read a byte range; null when missing or out of range. */
    readAt(
        id: string,
        offset: number,
        length: number
    ): Promise<ArrayBuffer | null>
    /** Update LRU access time for a record. */
    touch(id: string): Promise<void>
}

/** Worker-side extension implementation. */
export type ExtensionHandler<M extends JsonObject> = (
    ctx: ExtensionContext<M>,
    ...args: any[]
) => unknown

/** Extension methods keyed by name. */
export type ExtensionMap<M extends JsonObject> = Record<
    string,
    ExtensionHandler<M>
>

/** Typed extension handlers for a worker entry. */
export type ExtensionHandlers<M extends JsonObject, Ext> = {
    [K in keyof Ext]: Ext[K] extends (...args: infer A) => infer R
        ? (ctx: ExtensionContext<M>, ...args: A) => R | Promise<R>
        : never
}

/** Options for `createOpfsRecordStoreWorker`. */
export type CreateOpfsRecordStoreWorkerOptions<
    M extends JsonObject,
    Ext = {},
> = {
    extensions?: ExtensionHandlers<M, Ext>
}

const CORE_METHODS = new Set([
    'write',
    'read',
    'getMeta',
    'has',
    'delete',
    'invalidate',
    'list',
    'stats',
    'prune',
    'clear',
])

const RESERVED_METHODS = new Set([
    ...CORE_METHODS,
    'init',
    'ready',
    'close',
    'readAt',
    'touch',
    'then',
    'toJSON',
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    'propertyIsEnumerable',
    'toLocaleString',
])

/** Internal RPC session; one dedicated worker owns one session. */
export function createStorageSession<
    M extends JsonObject = JsonObject,
    Ext = {},
>(
    options: CreateOpfsRecordStoreWorkerOptions<M, Ext> = {}
): (request: SessionRequest, signal?: AbortSignal) => Promise<WorkerResponse> {
    const extensions = (options.extensions ?? {}) as ExtensionMap<M>
    const extensionNames = Object.keys(extensions)

    for (const name of extensionNames) {
        if (RESERVED_METHODS.has(name)) {
            throw new OpfsRecordStoreError(
                'DUPLICATE_METHOD',
                `Extension method "${name}" conflicts with a core method`
            )
        }
    }

    let corePromise: Promise<StorageCore<M>> | null = null
    let dbName = ''
    let releaseClient: (() => Promise<void>) | null = null
    let closed = false

    return async (request: SessionRequest, signal?: AbortSignal) => {
        try {
            if (request.type === 'init') return await handleInit(request)
            if (request.type === 'close') return await handleClose(request)
            if (request.type === 'destroy') return await handleDestroy(request)
            return await handleCall(request, signal)
        } catch (error) {
            return request.type === 'init'
                ? { type: 'init-error', error: serializeError(error) }
                : {
                      type: 'response',
                      requestId: request.requestId,
                      ok: false,
                      error: serializeError(error),
                  }
        }
    }

    async function handleInit(request: InitRequest): Promise<WorkerResponse> {
        if (closed) {
            throw new OpfsRecordStoreError('CLOSED', 'Storage worker is closed')
        }

        if (corePromise) {
            throw new OpfsRecordStoreError(
                'WORKER_ERROR',
                'Storage worker is already initialized'
            )
        }

        const normalized = normalizeOptions(request.options)
        dbName = buildDbName(normalized.namespace, normalized.storageVersion)

        corePromise = withNamespaceLock(dbName, async () => {
            releaseClient = await acquireClientLock(dbName)

            try {
                return await StorageCore.create<M>({
                    ...normalized,
                    indexedFields: normalized.indexedFields as Array<
                        keyof M & string
                    >,
                })
            } catch (error) {
                await releaseClient?.()
                releaseClient = null
                throw error
            }
        })

        await corePromise
        return { type: 'ready' }
    }

    async function handleCall(
        request: CallRequest,
        signal?: AbortSignal
    ): Promise<WorkerResponse> {
        if (closed) {
            throw new OpfsRecordStoreError('CLOSED', 'Storage worker is closed')
        }

        const core = await getCore()
        const value = await withNamespaceLock(
            dbName,
            async () => {
                throwIfAborted(signal)

                if (CORE_METHODS.has(request.method)) {
                    return callCoreMethod(
                        core,
                        request.method,
                        request.args,
                        signal
                    )
                }

                const handler = extensions[request.method]

                if (!handler) {
                    throw new OpfsRecordStoreError(
                        'METHOD_NOT_FOUND',
                        `Unknown storage method "${request.method}"`
                    )
                }

                try {
                    return await handler(
                        createExtensionContext(core),
                        ...request.args
                    )
                } catch (error) {
                    if (error instanceof OpfsRecordStoreError) throw error

                    throw new OpfsRecordStoreError(
                        'EXTENSION_ERROR',
                        `Extension "${request.method}" failed`,
                        {
                            method: request.method,
                            name:
                                error instanceof Error ? error.name : undefined,
                            message:
                                error instanceof Error
                                    ? error.message
                                    : String(error),
                        },
                        { cause: error }
                    )
                }
            },
            signal
        )

        return {
            type: 'response',
            requestId: request.requestId,
            ok: true,
            value,
        }
    }

    async function handleClose(request: CloseRequest): Promise<WorkerResponse> {
        if (corePromise) {
            const core = await corePromise.catch(() => null)
            core?.close()
        }

        await releaseClient?.()
        releaseClient = null
        closed = true
        return {
            type: 'response',
            requestId: request.requestId,
            ok: true,
            value: undefined,
        }
    }

    async function handleDestroy(
        request: DestroyRequest
    ): Promise<WorkerResponse> {
        if (closed) {
            throw new OpfsRecordStoreError('CLOSED', 'Storage worker is closed')
        }

        const core = await getCore()

        return withNamespaceLock(dbName, async () => {
            if ((await countClients(dbName)) > 1) {
                throw new OpfsRecordStoreError(
                    'STORAGE_IN_USE',
                    'Close other tabs using this namespace before calling destroy()'
                )
            }

            try {
                await core.destroy()
                return {
                    type: 'response',
                    requestId: request.requestId,
                    ok: true,
                    value: undefined,
                }
            } catch (error) {
                // Deletion may be partial; this session must not be reused.
                return { type: 'fatal-error', error: serializeError(error) }
            } finally {
                closed = true
                core.close()
                await releaseClient?.()
                releaseClient = null
            }
        })
    }

    async function getCore(): Promise<StorageCore<M>> {
        if (!corePromise) {
            throw new OpfsRecordStoreError(
                'WORKER_ERROR',
                'Storage worker is not initialized'
            )
        }

        return corePromise
    }

    function createExtensionContext(core: StorageCore<M>): ExtensionContext<M> {
        return {
            namespace: core.namespace,
            getMeta: id => core.getMeta(id),
            readAt: (id, offset, length) => core.readAt(id, offset, length),
            touch: id => core.touch(id),
        }
    }
}

async function callCoreMethod<M extends JsonObject>(
    core: StorageCore<M>,
    method: string,
    args: unknown[],
    signal?: AbortSignal
): Promise<unknown> {
    throwIfAborted(signal)

    switch (method) {
        case 'write':
            return core.write(
                args[0] as string,
                args[1] as WriteSource,
                args[2] as M,
                {
                    ...(args[3] as WriteOptions | undefined),
                    signal,
                }
            )
        case 'read':
            return core.read(args[0] as string, args[1] as ReadTarget, signal)
        case 'getMeta':
            return core.getMeta(args[0] as string)
        case 'has':
            return core.has(args[0] as string)
        case 'delete':
            return core.delete(args[0] as string)
        case 'invalidate':
            return core.invalidate(args[0] as string, args[1] as JsonPrimitive)
        case 'list':
            return core.list()
        case 'stats':
            return core.stats()
        case 'prune':
            return core.prune()
        case 'clear':
            return core.clear()
        default:
            throw new OpfsRecordStoreError(
                'METHOD_NOT_FOUND',
                `Unknown storage method "${method}"`
            )
    }
}
