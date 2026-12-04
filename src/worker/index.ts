import { serializeError } from '../errors.js'
import type { JsonObject } from '../types.js'
import { extractTransfer } from '../utils/transfer.js'
import { getWorkerScope } from './scope.js'
import {
    createStorageSession,
    type CreateOpfsRecordStoreWorkerOptions,
} from './session.js'
import type { WorkerRequest } from './protocol.js'
export type {
    CreateOpfsRecordStoreWorkerOptions,
    ExtensionContext,
    ExtensionHandler,
    ExtensionHandlers,
    ExtensionMap,
} from './session.js'

/** Register storage RPC and optional extensions on the worker scope. */
export function createOpfsRecordStoreWorker<
    M extends JsonObject = JsonObject,
    Ext = {},
>(options: CreateOpfsRecordStoreWorkerOptions<M, Ext> = {}): void {
    const scope = getWorkerScope()
    const handle = createStorageSession(options)
    const controllers = new Map<number, AbortController>()
    let queue = Promise.resolve()

    scope.onmessage = event => {
        const request = event.data as WorkerRequest

        if (request.type === 'abort') {
            controllers.get(request.requestId)?.abort()
            return
        }

        if (request.type === 'call') {
            controllers.set(request.requestId, new AbortController())
        }

        queue = queue
            .then(async () => {
                const controller =
                    request.type === 'call'
                        ? controllers.get(request.requestId)
                        : undefined

                try {
                    const response = await handle(request, controller?.signal)

                    try {
                        scope.postMessage(
                            response,
                            response.type === 'response' && response.ok
                                ? extractTransfer(response.value)
                                : []
                        )
                    } catch (error) {
                        scope.postMessage(
                            request.type === 'init'
                                ? {
                                      type: 'init-error',
                                      error: serializeError(error),
                                  }
                                : {
                                      type: 'response',
                                      requestId: request.requestId,
                                      ok: false,
                                      error: serializeError(error),
                                  }
                        )
                    }
                } finally {
                    if (request.type === 'call') {
                        controllers.delete(request.requestId)
                    }
                }
            })
            .catch(() => undefined)
    }
}
