# opfs-record-store

OPFS record storage with flat JSON metadata, indexed invalidation and optional
LRU eviction.

Status: `0.1.0` — experimental, API may change.

## Features

- Bytes live in OPFS, metadata lives in IndexedDB.
- Stores `ArrayBuffer`, `SharedArrayBuffer`, `Blob`, `File` and `string`.
- Flat JSON metadata: primitives or arrays of primitives.
- `invalidate(field, value)` over declared metadata indexes.
- Optional LRU eviction with `maxFiles`.
- One dedicated worker per tab, coordinated by Web Locks.
- Typed worker-side extensions.
- No runtime dependencies.

## Install

```sh
npm install opfs-record-store
```

## Quick start

```ts
import { createOpfsRecordStore } from 'opfs-record-store'

type RecordMeta = {
  group: string
  revision: number
}

const storage = createOpfsRecordStore<RecordMeta>({
  namespace: 'records',
  storageVersion: 1,
  indexedFields: ['group'],
  maxFiles: 9,
})

await storage.write(
  'record-1',
  new Uint8Array([1, 2, 3]).buffer,
  { group: 'batch-1', revision: 1 }
)

const result = await storage.read('record-1', 'arraybuffer')

if (result) {
  console.log(result.data, result.meta.metadata)
}

await storage.invalidate('group', 'batch-1')
await storage.close()
```

`createOpfsRecordStore()` validates options synchronously: invalid options throw
`OpfsRecordStoreError` directly. For valid options it returns immediately;
initialization runs in the worker and calls wait for readiness automatically.
Initialization failures reject the current and later operations. Worker creation
can also throw synchronously with `WORKER_ERROR`.

## API

```ts
function createOpfsRecordStore<M extends JsonObject, Ext = {}>(
  options: OpfsRecordStoreOptions<M>
): RecordStoreWithExt<M, Ext>

class OpfsRecordStore<M extends JsonObject> {
  write(
    id: string,
    source: WriteSource,
    metadata: M,
    options?: { transfer?: boolean }
  ): Promise<{ meta: StoredMeta<M>; evicted: string[] }>

  read(id: string, target: 'arraybuffer'): Promise<ReadResult<M, ArrayBuffer> | null>
  read(id: string, target: 'sharedarraybuffer'): Promise<ReadResult<M, SharedArrayBuffer> | null>
  read(id: string, target: 'blob'): Promise<ReadResult<M, Blob> | null>
  read(id: string, target: 'blob-copy'): Promise<ReadResult<M, Blob> | null>
  read(id: string, target: 'file'): Promise<ReadResult<M, File> | null>
  read(id: string, target: 'text'): Promise<ReadResult<M, string> | null>
  read(id: string, target: SharedArrayBuffer): Promise<ReadResult<M, SharedArrayBuffer> | null>

  getMeta(id: string): Promise<StoredMeta<M> | null>
  has(id: string): Promise<boolean>
  delete(id: string): Promise<boolean>
  invalidate<K extends keyof M & string>(name: K, value: M[K]): Promise<string[]>

  list(): Promise<StoredMeta<M>[]>
  stats(): Promise<{ count: number; bytes: number; maxFiles: number }>
  prune(): Promise<string[]>
  clear(): Promise<void>
  destroy(): Promise<void>
  close(): Promise<void>

  call<T = unknown>(method: string, ...args: unknown[]): Promise<T>
}
```

### Types

```ts
type JsonPrimitive = string | number | boolean | null
type JsonValue = JsonPrimitive | JsonPrimitive[]
type JsonObject = { [key: string]: JsonValue }

type WriteSource =
  | ArrayBuffer
  | SharedArrayBuffer
  | Blob
  | File
  | string

type ReadTarget =
  | 'arraybuffer'
  | 'sharedarraybuffer'
  | 'blob'
  | 'blob-copy'
  | 'file'
  | 'text'
  | SharedArrayBuffer

type StoredMeta<M> = {
  id: string
  namespace: string
  size: number
  createdAt: number
  updatedAt: number
  lastAccessedAt: number
  metadata: M
}

type ReadResult<M, T> = { data: T; meta: StoredMeta<M> }
```

Metadata is flat. Nested objects and nested arrays are rejected with
`INVALID_METADATA`. Indexed fields must be primitives; arrays cannot be indexed.

`read('blob')` and `read('file')` are file-backed: replacing, deleting, evicting,
invalidating or clearing the record can make them unreadable, including changes
from another tab. Use `read('blob-copy')` for an independent Blob. It reads the
whole file into an ArrayBuffer inside the namespace lock, increasing peak memory.

## Options

| Option | Description |
| --- | --- |
| `namespace` | Logical storage namespace. |
| `storageVersion` | User-controlled cache version. Bump to start empty; old data stays on disk. |
| `indexedFields` | Metadata fields used by `invalidate`. Top-level primitives only. |
| `maxFiles` | File limit; defaults to `Infinity`. Enables LRU when finite. |
| `workerFactory` | Optional custom dedicated worker factory. |

Storage paths:

```text
OPFS: opfs-record-store/<encoded-namespace>/v<encoded-storageVersion>/s<SCHEMA_VERSION>/files/
IDB:  opfs-record-store:<encoded-namespace>:v<encoded-storageVersion>:s<SCHEMA_VERSION>
```

`maxFiles` and `indexedFields` are persisted. To change them, use a new
`storageVersion` or call `destroy()` and reopen. `clear()` keeps the config.

## Behavior

- `write()` commits the record, then evicts LRU entries best-effort.
- `prune()` performs the same eviction explicitly.
- `read()` updates LRU only when `maxFiles` is finite.
- `getMeta()`, `has()` and `list()` do not touch LRU.
- Initialization runs recovery: removes orphan files and metadata whose file is
  missing. It does not prune.
- `read()` returns `null` when metadata is absent.
- A missing or corrupt file rejects with `FILE_MISSING` or `FILE_CORRUPTED` and
  does not delete metadata. `has()` and `getMeta()` only check metadata.
- `read('file')` uses the record id as its name. `File.name`, `File.type` and
  `File.lastModified` are not persisted; put them in metadata if needed.
- `clear()` removes records but keeps the namespace config.
- `destroy()` removes the current database and OPFS directory, then closes the
  instance. If another library client holds the namespace, it rejects with
  `STORAGE_IN_USE` before deletion. An external IndexedDB connection blocking an
  already-started deletion is waited for; there is no timeout. If deletion fails
  after it starts, the instance closes because storage may be partial. Later
  calls reject with `CLOSED`.
- Strings are encoded and decoded as UTF-8.

All operations of one namespace are serialized by a single exclusive Web Lock.
A slow 200 MB read or write blocks other tabs of the same namespace. Each worker
also holds a shared `client:<dbName>` lock for `destroy()` checks.

## Memory

- `write(id, sharedArrayBuffer)` shares the SAB with the worker; no copy.
- `write(id, arrayBuffer, metadata, { transfer: true })` transfers the buffer.
  Without `transfer`, the ArrayBuffer is cloned once by `postMessage`.
- `write(id, blobOrFile, metadata)` streams chunks into OPFS.
- `read(id, targetSharedArrayBuffer)` reads directly into the supplied SAB.
- `read(id, 'arraybuffer')` allocates one buffer in the worker and transfers it.
- `read(id, 'sharedarraybuffer')` allocates one SAB and shares it.
- `read(id, 'blob' | 'file')` returns file-backed objects, with the lifetime
  caveat above; no bytes are copied into a JS buffer.
- `read(id, 'blob-copy')` returns an independent Blob using a full-size
  ArrayBuffer plus Blob creation in the worker.
- ArrayBuffer and SharedArrayBuffer results contain the bytes when `read()`
  resolves and do not depend on the OPFS file. Mutating them does not update
  storage; call `write()` to persist changes. Do not access a supplied SAB
  target while its `read()` is still running.
- `read(id, 'text')` allocates a byte buffer and a decoded string.
- OPFS I/O uses 8 MiB views/chunks.

## Errors

All rejected operations return `OpfsRecordStoreError`. `code` is the stable
contract; `message` is optional; `details` carries context. Raw DOMExceptions
do not cross the worker boundary.

```text
Validation:
INVALID_NAMESPACE, INVALID_ID, INVALID_STORAGE_VERSION, INVALID_MAX_FILES,
INVALID_BUFFER, INVALID_METADATA, INVALID_TARGET, INVALID_OPTION,
BUFFER_TOO_SMALL, FIELD_NOT_INDEXED, UNSUPPORTED_INDEX_VALUE

Environment:
SAB_UNAVAILABLE, LOCKS_UNAVAILABLE, OPFS_UNAVAILABLE, WORKER_ERROR,
SERIALIZATION_ERROR

Lifecycle/extensions:
CLOSED, METHOD_NOT_FOUND, DUPLICATE_METHOD, EXTENSION_ERROR

Storage:
QUOTA_EXCEEDED, PERMISSION_DENIED, STORAGE_IN_USE, STORAGE_LOCKED,
FILE_MISSING, FILE_CORRUPTED, METADATA_CORRUPTED, CONFIG_MISMATCH,
STORAGE_ERROR
```

`STORAGE_ERROR` is the fallback. Check `error.code`, not `message`, in
application logic.

## Custom worker methods

Extensions must be registered in the worker bundle:

```ts
// storage.worker.ts
import { createOpfsRecordStoreWorker } from 'opfs-record-store/worker'

type Meta = { group: string }
type Ext = { firstByte(id: string): number | null }

createOpfsRecordStoreWorker<Meta, Ext>({
  extensions: {
    async firstByte(ctx, id) {
      const bytes = await ctx.readAt(id, 0, 1)
      return bytes ? new Uint8Array(bytes)[0] : null
    },
  },
})
```

Pass the worker to the client:

```ts
const storage = createOpfsRecordStore<Meta, Ext>({
  namespace: 'records',
  storageVersion: 1,
  indexedFields: ['group'],
  workerFactory: () =>
    new Worker(new URL('./storage.worker.ts', import.meta.url), {
      type: 'module',
    }),
})

await storage.firstByte('record-1')
```

Extension arguments and results must be structured-cloneable. `ExtensionContext`
provides `namespace`, `getMeta()`, `readAt()` and `touch()`.

## Browser support

Requires a secure context, dedicated Worker, Web Locks, IndexedDB and OPFS
(`createSyncAccessHandle`, `getFile`). `SharedArrayBuffer` requires COOP/COEP
headers.

Tested in Chromium, Firefox and Playwright WebKit, including multi-tab and
`destroy()`. Playwright WebKit is not Safari; real Safari/iOS is not verified.

## Limitations

- Metadata is flat: no nested objects or arrays.
- `read('text')` always decodes as UTF-8.
- `id` must encode to at most 200 characters (`INVALID_ID`).
- No automatic schema migration; old versions are not removed.
- A frozen tab holding the namespace lock blocks other tabs.
- `close()` waits for accepted operations and has no timeout.

## Development

Requires Node.js 20.19+ or 22.12+.

```sh
npm install
npm run typecheck
npm test
npm run build
npm run e2e
```

Docker runs the full suite without host installs:

```sh
docker compose build
docker compose run --rm test
# or
npm run docker:test
```
