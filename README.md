# opfs-record-store

OPFS-backed record storage for large binary values with flat JSON metadata,
indexed invalidation and LRU eviction.

Status: `0.1.0` — experimental, API may change.

[Русская версия](README.ru.md)

## Problem

Browsers provide two useful but incomplete primitives:

- **OPFS** is good for large files, but has no metadata, indexes or LRU.
- **IndexedDB** has indexes and transactions, but is a poor fit for large
  binary payloads.

Apps that cache snapshots, images or exported files need both: bytes on disk and
searchable metadata. This library keeps bytes in OPFS and metadata in
IndexedDB, then coordinates access through one dedicated worker per tab and a
Web Lock per namespace.

## What it provides

- `ArrayBuffer`, `SharedArrayBuffer`, `Blob`, `File` and `string` values.
- Flat JSON metadata with indexed `invalidate(field, value)`.
- Optional LRU eviction with `maxFiles`.
- Zero-copy `SharedArrayBuffer` reads and writes.
- Recovery after crashes and interrupted writes.
- Multi-tab coordination through Web Locks.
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

Options are validated synchronously. For valid options, the factory returns
immediately; initialization runs in the worker and calls wait for readiness.
Initialization failures reject current and later operations. Worker creation can
throw synchronously with `WORKER_ERROR`.

## API

```ts
createOpfsRecordStore<M extends JsonObject, Ext = {}>(
  options: OpfsRecordStoreOptions<M>
): RecordStoreWithExt<M, Ext>
```

| Method | Purpose |
| --- | --- |
| `write(id, source, metadata, { transfer? })` | Write or replace a record. Returns metadata and evicted ids. |
| `read(id, target)` | Read bytes or metadata; `null` when the record is absent. |
| `getMeta(id)` | Return metadata without touching LRU. |
| `has(id)` | Check metadata existence only. |
| `delete(id)` | Delete metadata and file; `false` when absent. |
| `invalidate(field, value)` | Delete records by indexed metadata. Returns ids. |
| `list()` | List metadata for the namespace. |
| `stats()` | Return `{ count, bytes, maxFiles }`. |
| `prune()` | Evict LRU records down to `maxFiles`. |
| `clear()` | Delete records, keep namespace config. |
| `destroy()` | Delete the current database and OPFS directory, then close. |
| `close()` | Wait for accepted work, then stop the worker. |
| `call(method, ...args)` | Call a custom worker extension. |

### Read targets

| Target | Result |
| --- | --- |
| `'arraybuffer'` | New `ArrayBuffer`, transferred from the worker. |
| `'sharedarraybuffer'` | New `SharedArrayBuffer`, shared with the page. |
| `'blob'` | File-backed `Blob`; may become unreadable if the record changes. |
| `'blob-copy'` | Independent `Blob`; reads the full file into memory. |
| `'file'` | File-backed `File`; may become unreadable if the record changes. |
| `'text'` | UTF-8 decoded string. |
| `SharedArrayBuffer` | Fills the supplied SAB; lowest-allocation read. |

`'blob'` and `'file'` do not copy bytes into JS, but replacing, deleting,
evicting, invalidating or clearing the record can invalidate them, including
changes from another tab. Use `'blob-copy'` when the result must outlive
storage changes.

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

Metadata is flat: top-level primitives or arrays of primitives. Nested objects
and nested arrays are rejected with `INVALID_METADATA`. Indexed fields must be
primitives; arrays cannot be indexed. `read('file')` uses the record id as its
name; `File.name`, `File.type` and `File.lastModified` are not persisted.

## Options

| Option | Description |
| --- | --- |
| `namespace` | Logical storage namespace. |
| `storageVersion` | User-controlled cache version. Bump to start empty; old data stays on disk. |
| `indexedFields` | Metadata fields used by `invalidate`. Top-level primitives only. |
| `maxFiles` | File limit; defaults to `Infinity`. Enables LRU when finite. |
| `workerFactory` | Optional custom dedicated worker factory. |

Storage layout:

```text
OPFS: opfs-record-store/<encoded-namespace>/v<encoded-storageVersion>/s<SCHEMA_VERSION>/files/
IDB:  opfs-record-store:<encoded-namespace>:v<encoded-storageVersion>:s<SCHEMA_VERSION>
```

`maxFiles` and `indexedFields` are persisted. To change them, use a new
`storageVersion` or call `destroy()` and reopen. `clear()` keeps the config.

## Semantics

- `write()` commits the record, then evicts LRU entries best-effort. A failed
  eviction does not reject an already committed write.
- `prune()` performs eviction explicitly.
- `read()` updates LRU only when `maxFiles` is finite.
- `getMeta()`, `has()` and `list()` do not touch LRU.
- Initialization runs recovery: removes orphan files and metadata whose file is
  missing. It does not prune.
- `read()` returns `null` when metadata is absent.
- Missing or corrupt files reject with `FILE_MISSING` or `FILE_CORRUPTED`;
  metadata is not deleted. `has()` and `getMeta()` only check metadata.
- `clear()` removes records but keeps the namespace config.
- `destroy()` removes the current database and OPFS directory, then closes the
  instance. If another library client holds the namespace, it rejects with
  `STORAGE_IN_USE` before deletion. An external IndexedDB connection blocking an
  already-started deletion is waited for; there is no timeout. If deletion fails
  after it starts, the instance closes because storage may be partial.
- Strings are encoded and decoded as UTF-8.

All operations of one namespace are serialized by one exclusive Web Lock. A slow
200 MB read or write blocks other tabs of the same namespace. Each worker also
holds a shared `client:<dbName>` lock for `destroy()` checks.

## Memory

- `write(id, sharedArrayBuffer)` shares the SAB with the worker; no copy.
- `write(id, arrayBuffer, metadata, { transfer: true })` transfers the buffer.
  Without `transfer`, `postMessage` clones the ArrayBuffer once.
- `write(id, blobOrFile, metadata)` streams chunks into OPFS.
- `read(id, targetSharedArrayBuffer)` reads directly into the supplied SAB.
- `read(id, 'arraybuffer')` allocates one buffer in the worker and transfers it.
- `read(id, 'sharedarraybuffer')` allocates one SAB and shares it.
- `read(id, 'blob' | 'file')` returns file-backed objects without copying bytes.
- `read(id, 'blob-copy')` uses a full-size ArrayBuffer plus Blob creation.
- `read(id, 'text')` allocates a byte buffer and a decoded string.
- OPFS I/O uses 8 MiB views/chunks.
- ArrayBuffer/SAB results contain the bytes when `read()` resolves and do not
  depend on the OPFS file. Mutating them does not update storage; call `write()`.

## Errors

All rejected operations return `OpfsRecordStoreError`. `code` is the stable
contract; `message` is optional; `details` carries context. Raw DOMExceptions do
not cross the worker boundary.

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

`STORAGE_ERROR` is the fallback. Branch on `error.code`, not `message`.

## Custom worker methods

Extensions live in the worker bundle and are exposed as typed client methods:

```ts
// storage.worker.ts
import { createOpfsRecordStoreWorker } from 'opfs-record-store/worker'

type Ext = { firstByte(id: string): number | null }

createOpfsRecordStoreWorker<{ group: string }, Ext>({
  extensions: {
    async firstByte(ctx, id) {
      const bytes = await ctx.readAt(id, 0, 1)
      return bytes ? new Uint8Array(bytes)[0] : null
    },
  },
})
```

Create the worker from this entry and pass it with `workerFactory`. Arguments
and results must be structured-cloneable. `ExtensionContext` provides
`namespace`, `getMeta()`, `readAt()` and `touch()`.

## Browser support

Requires a secure context, dedicated Worker, Web Locks, IndexedDB and OPFS
(`createSyncAccessHandle`, `getFile`). `SharedArrayBuffer` requires COOP/COEP
headers.

Tested in Chromium, Firefox and Playwright WebKit, including multi-tab and
`destroy()`. Playwright WebKit is not Safari; real Safari/iOS is not verified.

## Limitations

- No cross-record transactions or queries beyond `invalidate()`.
- No quota manager; browser quota errors surface as `QUOTA_EXCEEDED`.
- No automatic schema migration or cleanup of old versions.
- Metadata is flat: no nested objects or arrays.
- `id` must encode to at most 200 characters (`INVALID_ID`).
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
