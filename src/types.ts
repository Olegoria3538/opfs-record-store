/** JSON-safe primitive value. */
export type JsonPrimitive = string | number | boolean | null

/** A primitive or an array of primitives; nested values are not allowed. */
export type JsonValue = JsonPrimitive | JsonPrimitive[]

/** Flat JSON metadata object. */
export type JsonObject = { [key: string]: JsonValue }

/** Raw buffer types accepted by the store. */
export type StorageBuffer = ArrayBuffer | SharedArrayBuffer

/** Values accepted by `write()`. */
export type WriteSource = ArrayBuffer | SharedArrayBuffer | Blob | File | string

/** Targets accepted by `read()`. */
export type ReadTarget =
    | 'arraybuffer'
    | 'sharedarraybuffer'
    | 'blob'
    | 'blob-copy'
    | 'file'
    | 'text'
    | SharedArrayBuffer

/** Record metadata returned by the store. */
export type StoredMeta<M extends JsonObject> = {
    id: string
    namespace: string
    size: number
    createdAt: number
    updatedAt: number
    lastAccessedAt: number
    metadata: M
}

/** Result of a successful `read()`. */
export type ReadResult<M extends JsonObject, T> = {
    data: T
    meta: StoredMeta<M>
}

/** Result of a successful `write()`. */
export type WriteResult<M extends JsonObject> = {
    meta: StoredMeta<M>
    evicted: string[]
}

/** Write options. */
export type WriteOptions = {
    /**
     * Transfer an ArrayBuffer to the worker instead of cloning it.
     * The caller's buffer becomes detached. Only valid for ArrayBuffer.
     */
    transfer?: boolean
    /** Abort the write before or during file I/O. */
    signal?: AbortSignal
}

/** Read options. */
export type ReadOptions = {
    /** Abort the read before or during file I/O. */
    signal?: AbortSignal
}

/** Options accepted by `createOpfsRecordStore()`. */
export type OpfsRecordStoreOptions<
    M extends JsonObject,
    K extends keyof M & string = keyof M & string,
> = {
    /** Logical storage namespace. */
    namespace: string
    /**
     * User-controlled cache namespace version. Bump it to start with a new
     * empty database and file directory. Old namespaces are left on disk.
     */
    storageVersion: string | number
    /**
     * Metadata fields that are indexed for invalidate(name, value).
     * Only top-level primitive values are supported.
     */
    indexedFields: readonly K[]
    /**
     * Maximum number of files in the namespace. Defaults to Infinity.
     */
    maxFiles?: number
    /**
     * Optional custom dedicated Worker factory.
     */
    workerFactory?: () => Worker
}

export type InitOptions = {
    namespace: string
    storageVersion: string
    indexedFields: string[]
    maxFiles: number
}
