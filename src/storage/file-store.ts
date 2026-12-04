import type { StorageBuffer } from '../types.js'

/** Storage backend for raw record bytes. */
export interface FileStore {
    /** Write a complete buffer. */
    write(
        file: string,
        source: StorageBuffer,
        signal?: AbortSignal
    ): Promise<void>
    /** Stream a source of known size. */
    writeStream(
        file: string,
        stream: ReadableStream<Uint8Array>,
        size: number,
        signal?: AbortSignal
    ): Promise<void>
    /** Read exactly `size` bytes into the target. */
    read(
        file: string,
        target: ArrayBuffer | SharedArrayBuffer,
        size: number,
        signal?: AbortSignal
    ): Promise<void>
    /** Read a byte range. */
    readRange(
        file: string,
        offset: number,
        length: number,
        signal?: AbortSignal
    ): Promise<ArrayBuffer>
    /** Return a browser-backed Blob. */
    readBlob(file: string, signal?: AbortSignal): Promise<Blob>
    /** Remove a file if present. */
    remove(file: string): Promise<void>
    /** List file names. */
    list(): Promise<string[]>
    /** Remove all files, keeping the backend. */
    clear(): Promise<void>
    /** Remove the current store directory. */
    destroy(): Promise<void>
    /** Check file existence. */
    has(file: string): Promise<boolean>
}
