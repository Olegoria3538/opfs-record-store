import type { StorageBuffer } from '../types.js'

export interface FileStore {
    write(file: string, source: StorageBuffer): Promise<void>
    writeStream(
        file: string,
        stream: ReadableStream<Uint8Array>,
        size: number
    ): Promise<void>
    read(
        file: string,
        target: ArrayBuffer | SharedArrayBuffer,
        size: number
    ): Promise<void>
    readRange(
        file: string,
        offset: number,
        length: number
    ): Promise<ArrayBuffer>
    readBlob(file: string): Promise<Blob>
    remove(file: string): Promise<void>
    list(): Promise<string[]>
    clear(): Promise<void>
    destroy(): Promise<void>
    has(file: string): Promise<boolean>
}
