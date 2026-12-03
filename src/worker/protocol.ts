import type { SerializedError } from '../errors.js'
import type { InitOptions } from '../types.js'

export type InitRequest = {
    type: 'init'
    options: InitOptions
}

export type CallRequest = {
    type: 'call'
    requestId: number
    method: string
    args: unknown[]
}

export type CloseRequest = {
    type: 'close'
    requestId: number
}

export type DestroyRequest = {
    type: 'destroy'
    requestId: number
}

export type WorkerRequest =
    InitRequest | CallRequest | CloseRequest | DestroyRequest

export type WorkerResponse =
    | {
          type: 'fatal-error'
          error: SerializedError
      }
    | {
          type: 'ready'
      }
    | {
          type: 'init-error'
          error: SerializedError
      }
    | {
          type: 'response'
          requestId: number
          ok: true
          value: unknown
      }
    | {
          type: 'response'
          requestId: number
          ok: false
          error: SerializedError
      }
