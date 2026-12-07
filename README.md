# opfs-record-store

OPFS record storage for large binary values with flat JSON metadata, indexed
invalidation and LRU eviction.

Status: `0.1.0` — experimental, API may change.

[Русская версия](README.ru.md)

## Problem

Browsers provide two useful but incomplete primitives:

- **OPFS** is good for large files, but has no metadata, indexes or LRU.
- **IndexedDB** has indexes and transactions, but is a poor fit for large
  binary payloads.

Apps that need to cache files need both: bytes on disk and searchable metadata.
The library keeps bytes in OPFS and metadata in IndexedDB. If several tabs use
the same namespace, their operations run one at a time. Web Locks enforce this.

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

const storage = createOpfsRecordStore<RecordMeta, 'group'>({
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

## API

```ts
createOpfsRecordStore<
  M extends JsonObject,
  K extends keyof M & string = keyof M & string,
  Ext = {}
>(options: OpfsRecordStoreOptions<M, K>): RecordStoreWithExt<M, K, Ext>
```

Generic parameters are metadata, indexed keys, then extensions. With explicit
metadata, use `<RecordMeta, 'group'>` (or a union such as `'group' | 'revision'`)
to restrict `invalidate()`. TypeScript does not infer the remaining generic
parameters after you supply `<M>`: `<M>(options)` defaults to all metadata keys.
With no explicit generics, indexed keys are inferred from `indexedFields`,
but metadata keeps the broad `JsonObject` type. At runtime, only fields actually
listed in `indexedFields` can be used for invalidation.

| Method | Purpose |
| --- | --- |
| `write(id, source, metadata, { transfer?, signal? })` | Write or replace a record. |
| `read(id, target, { signal? })` | Read bytes or metadata; `null` when the record is absent. |
| `getMeta(id)` | Return metadata without touching LRU. |
| `has(id)` | Check metadata existence only. |
| `delete(id)` | Delete metadata and file; `false` when absent. |
| `invalidate(field, value)` | Delete records by indexed metadata. |
| `list()` | List metadata. |
| `stats()` | Return `{ count, bytes, maxFiles }`. |
| `prune()` | Evict LRU records down to `maxFiles`. |
| `clear()` | Delete records, keep namespace config. |
| `destroy()` | Delete the current database and OPFS directory, then close. |
| `close()` | Wait for accepted work, then stop the worker. |

### `write()`

```ts
write(
  id: string,
  source: ArrayBuffer | SharedArrayBuffer | Blob | File | string,
  metadata: M,
  options?: { transfer?: boolean; signal?: AbortSignal }
): Promise<{ meta: StoredMeta<M>; evicted: string[] }>
```

`write()` and `read()` accept an optional `AbortSignal`. Aborting rejects with
`ABORTED` when the operation reaches its next checkpoint. Once a write has
committed metadata, it is not rolled back. An aborted read into a supplied
`SharedArrayBuffer` may leave it partially filled.

### `read()`

| Target | Result |
| --- | --- |
| `'arraybuffer'` | New `ArrayBuffer`. |
| `'sharedarraybuffer'` | New `SharedArrayBuffer`. |
| `'blob'` | File-backed `Blob`. |
| `'blob-copy'` | Independent `Blob`; reads the full file into memory. |
| `'file'` | File-backed `File`. |
| `'text'` | UTF-8 string. |
| `SharedArrayBuffer` | Fills the supplied buffer. |

`read()` returns `{ data, meta }` or `null` when metadata is absent. `'blob'` and
`'file'` may become unreadable after the record changes; `'blob-copy'` does not
depend on the OPFS file.

## Options

| Option | Description |
| --- | --- |
| `namespace` | Logical storage namespace. |
| `storageVersion` | User-controlled cache version. Bump to start empty; old data stays on disk. |
| `indexedFields` | Metadata fields used by `invalidate`. Top-level primitives only. |
| `maxFiles` | File limit; defaults to `Infinity`. Enables LRU when finite. |
| `workerFactory` | Optional custom dedicated worker factory. |

The default worker is loaded dynamically from a separate chunk and started as
a Blob worker. With `workerFactory`, that chunk is not loaded. It may still be
emitted by the app's build. The factory returns synchronously; operations wait
for initialization. Default worker loading failures reject operations with
`WORKER_ERROR`.

Storage layout:

```text
OPFS: opfs-record-store/<encoded-namespace>/v<encoded-storageVersion>/s<SCHEMA_VERSION>/files/
IDB:  opfs-record-store:<encoded-namespace>:v<encoded-storageVersion>:s<SCHEMA_VERSION>
```

`maxFiles` and `indexedFields` are persisted. To change them, use a new
`storageVersion` or call `destroy()` and reopen. `clear()` keeps the config.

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
CLOSED, ABORTED, METHOD_NOT_FOUND, DUPLICATE_METHOD, EXTENSION_ERROR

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
import {
  createOpfsRecordStoreWorker,
  type ExtensionContext,
} from 'opfs-record-store/worker'

export type Meta = { group: string }
export type Ext = { firstByte(id: string): number | null }

createOpfsRecordStoreWorker<Meta, Ext>({
  extensions: {
    async firstByte(ctx: ExtensionContext<Meta>, id: string) {
      const meta = await ctx.getMeta(id)
      if (!meta) return null

      const bytes = await ctx.readAt(id, 0, 1)
      if (!bytes) return null

      await ctx.touch(id)
      return new Uint8Array(bytes)[0]
    },
  },
})
```

`ctx` is an `ExtensionContext<Meta>`, the first argument of every extension. The
library creates it inside the worker; the client does not pass it.

- `ctx.namespace` — current namespace.
- `ctx.getMeta(id)` — record metadata or `null`; does not touch LRU.
- `ctx.readAt(id, offset, length)` — range bytes or `null` when the record, file
  or range is missing; does not touch LRU.
- `ctx.touch(id)` — explicitly update LRU; no-op when `maxFiles` is `Infinity`.

All `ctx` calls run in the worker under the same namespace lock as other
operations. They are not additional client RPC calls.

Connect the worker through `workerFactory`:

```ts
// storage.ts
import { createOpfsRecordStore } from 'opfs-record-store'
import type { Ext, Meta } from './storage.worker'

const storage = createOpfsRecordStore<Meta, 'group', Ext>({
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

`new URL(..., import.meta.url)` requires worker bundling support in the build
tool (Vite, Webpack, Rollup, etc.). Arguments and results must be structured
cloneable. `ExtensionContext` provides `namespace`, `getMeta()`, `readAt()` and
`touch()`.

## Why Web Lock

While one tab writes a file, other tabs of the same namespace wait. Without the
lock, two tabs could write the same `id` or evict records concurrently.

## Browser support

Requires a secure context, dedicated Worker, Web Locks, IndexedDB and OPFS
(`createSyncAccessHandle`, `getFile`). `SharedArrayBuffer` requires COOP/COEP
headers.
