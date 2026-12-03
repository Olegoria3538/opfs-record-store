export type JsonPrimitive = string | number | boolean | null

export type JsonValue =
    JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }

export type JsonObject = { [key: string]: JsonValue }

export type StorageBuffer = ArrayBuffer | SharedArrayBuffer

export type WriteSource = ArrayBuffer | SharedArrayBuffer | Blob | File | string

export type ReadTarget =
    | 'arraybuffer'
    | 'sharedarraybuffer'
    | 'blob'
    | 'file'
    | 'text'
    | SharedArrayBuffer

export type StoredMeta<M extends JsonObject> = {
    id: string
    namespace: string
    size: number
    createdAt: number
    updatedAt: number
    lastAccessedAt: number
    metadata: M
}

export type ReadResult<M extends JsonObject, T> = {
    data: T
    meta: StoredMeta<M>
}

export type WriteResult<M extends JsonObject> = {
    meta: StoredMeta<M>
    evicted: string[]
}

export type WriteOptions = {
    /**
     * Transfer an ArrayBuffer to the worker instead of cloning it.
     * The caller's buffer becomes detached. Only valid for ArrayBuffer.
     */
    transfer?: boolean
}

export type OpfsRecordStoreOptions<M extends JsonObject> = {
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
    indexedFields: readonly (keyof M & string)[]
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
