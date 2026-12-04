export {
    createOpfsRecordStore,
    OpfsRecordStore,
    type RemoteExt,
    type RecordStoreWithExt,
} from './client.js'
export {
    isOpfsRecordStoreError,
    OpfsRecordStoreError,
    type OpfsRecordStoreErrorCode,
    type SerializedError,
} from './errors.js'
export type {
    JsonObject,
    JsonPrimitive,
    JsonValue,
    OpfsRecordStoreOptions,
    ReadOptions,
    ReadResult,
    ReadTarget,
    StorageBuffer,
    StoredMeta,
    WriteOptions,
    WriteResult,
    WriteSource,
} from './types.js'
export type {
    ExtensionContext,
    ExtensionHandler,
    ExtensionMap,
} from './worker/index.js'
