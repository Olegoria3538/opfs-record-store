import { serializeError } from '../errors.js'
import type { JsonObject } from '../types.js'
import { extractTransfer } from '../utils/transfer.js'
import { getWorkerScope } from './scope.js'
import {
    createStorageSession,
    type CreateOpfsRecordStoreWorkerOptions,
} from './session.js'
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
    let queue = Promise.resolve()
    scope.onmessage = event => {
        queue = queue
            .then(async () => {
                const response = await handle(event.data)
                try {
                    scope.postMessage(
                        response,
                        response.type === 'response' && response.ok
                            ? extractTransfer(response.value)
                            : []
                    )
                } catch (error) {
                    const request = event.data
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
            })
            .catch(() => undefined)
    }
}
