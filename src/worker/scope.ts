import type { WorkerRequest, WorkerResponse } from './protocol.js'

export type WorkerScope = {
    onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
    postMessage(message: WorkerResponse, transfer?: Transferable[]): void
    close?: () => void
}

export function getWorkerScope(): WorkerScope {
    return self as unknown as WorkerScope
}
