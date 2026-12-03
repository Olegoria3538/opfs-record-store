# opfs-record-store

Namespace-scoped OPFS record storage with flat JSON metadata, indexed invalidation and LRU eviction.

Status: `0.1.0` — experimental. The API is intentionally small and may still change.

## Features

- Stores `ArrayBuffer`, `SharedArrayBuffer`, `Blob`, `File` and `string` values in OPFS.
- Stores flat JSON metadata next to each file: primitives or arrays of primitives.
- `invalidate(field, value)` over declared metadata indexes.
- Optional LRU eviction with `maxFiles`.
- Coordinates tabs of the same namespace with Web Locks.
- Runs OPFS and IndexedDB work in a dedicated worker.
- Typed extension methods (for example, reading a binary field) via a custom worker entry.
- IndexedDB databases and OPFS directories isolated by namespace and version.
- No runtime dependencies: uses native OPFS and IndexedDB APIs.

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
  console.log(result.data, result.meta.size, result.meta.metadata)
}

await storage.invalidate('group', 'batch-1')
```

`createOpfsRecordStore()` validates options synchronously, before creating a
Worker or starting an initialization timer. Invalid options throw
`OpfsRecordStoreError` directly from the factory.

For valid options, the factory returns the storage instance immediately.
Initialization runs in the background; operations wait for it automatically. Errors opening
the storage reject operation promises, including calls made after initialization
has already failed. Creating the Worker itself can still throw synchronously
with `WORKER_ERROR`.

### Reading into a SharedArrayBuffer

If the size is known, allocate a `SharedArrayBuffer` and pass it as the target:

```ts
const meta = await storage.getMeta('record-1')
if (meta) {
  const target = new SharedArrayBuffer(meta.size)
  const result = await storage.read('record-1', target)

  if (result) {
    // result.data === target
  }
}
```

Or let the worker allocate one:

```ts
const result = await storage.read('record-1', 'sharedarraybuffer')
```

`read(id, 'sharedarraybuffer')` and `read(id, sharedArrayBuffer)` require cross-origin isolation (COOP/COEP). Without it the call rejects with `SAB_UNAVAILABLE`.

A page and its dedicated worker share one agent cluster, so `SharedArrayBuffer`
is passed to the worker by reference, not copied. OPFS sync access handles read
and write the SAB-backed view directly. A supplied target retains its identity
and any bytes beyond the record size. Do not mutate a source SAB until its
write resolves.

### Writing buffers

```ts
// Cloned into the worker.
await storage.write(id, arrayBuffer, metadata)

// Transferred into the worker; the caller's ArrayBuffer becomes detached.
await storage.write(id, arrayBuffer, metadata, { transfer: true })

// SharedArrayBuffer stays shared; the worker writes it directly.
await storage.write(id, sharedArrayBuffer, metadata)
```

### Blob, File and text

`Blob` and `File` are streamed into OPFS, without loading the whole value into memory:

```ts
await storage.write(id, blob, metadata)
await storage.write(id, file, metadata)

const blobResult = await storage.read(id, 'blob')
const copyResult = await storage.read(id, 'blob-copy')
const fileResult = await storage.read(id, 'file')
```

`'blob'` and `'file'` return file-backed objects without reading the whole file
into a JS buffer. They can become unreadable if the record is replaced, deleted,
invalidated, evicted by LRU, or removed by `clear()`/`destroy()`, including from
another tab. Wrapping a file-backed Blob in `new Blob([blob])` does not guarantee
an independent copy.

Use `'blob-copy'` when the result must outlive changes to storage. It reads all
bytes and creates an independent Blob inside the namespace lock, before `read()`
resolves. The copy has no MIME type, like `'blob'`. This allocates a full-size
ArrayBuffer in the worker and creates a Blob from it, increasing peak memory;
physical copying and Blob storage are browser-dependent. Input Blob/File writes
remain streamed.

The library does not persist `File.name`, `File.type` or `File.lastModified`
automatically. Put them in your own metadata if you need them:

```ts
type FileMeta = RecordMeta & {
  fileName: string
  mimeType: string
  fileLastModified: number
}

const files = createOpfsRecordStore<FileMeta>({
  namespace: 'files',
  storageVersion: 1,
  indexedFields: ['group'],
})

await files.write(id, file, {
  group: 'batch-1',
  revision: 1,
  fileName: file.name,
  mimeType: file.type,
  fileLastModified: file.lastModified,
})
```

`read('file')` reconstructs a `File` with the record `id` as its name and
`updatedAt` as `lastModified`. `read('blob')` returns a plain `Blob` without a
MIME type.

Strings are encoded as UTF-8:

```ts
await storage.write(id, 'hello', metadata)

const textResult = await storage.read(id, 'text')
console.log(textResult?.data) // "hello"
```

Reading `'text'` decodes bytes as UTF-8, including data originally written from a buffer or Blob.

## Memory behavior

Buffer paths avoid full-file copies where the platform allows it:

- `write(id, sharedArrayBuffer)` keeps the SAB shared with the dedicated worker; the worker writes it directly.
- `write(id, arrayBuffer, metadata, { transfer: true })` transfers the buffer instead of cloning it. Without `transfer`, `postMessage` clones the `ArrayBuffer` once.
- `write(id, blobOrFile, metadata)` streams the `Blob`/`File` into OPFS in chunks; it does not build a full in-memory copy.
- `read(id, targetSharedArrayBuffer)` reads directly into the supplied SAB. This is the lowest-allocation read path.
- `read(id, 'arraybuffer')` allocates one `ArrayBuffer` in the worker and transfers it to the page; it is not copied again.
- `read(id, 'sharedarraybuffer')` allocates one SAB in the worker and shares it with the page.
- `read(id, 'blob')` and `read(id, 'file')` return file-backed objects; bytes are not copied into a JS buffer, but removing the source file can make the result unreadable.
- `read(id, 'blob-copy')` returns an independent Blob, using a full-size ArrayBuffer plus Blob creation in the worker.
- ArrayBuffer and SharedArrayBuffer read results already contain the bytes when `read()` resolves and do not depend on the OPFS file. Changing a returned buffer does not update storage; call `write()` to persist changes. Do not access a supplied SAB target concurrently with an unfinished read.
- OPFS I/O uses 8 MiB views/chunks. `read(id, 'text')` necessarily allocates a byte buffer plus the decoded string.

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

  invalidate<K extends keyof M & string>(
    name: K,
    value: M[K]
  ): Promise<string[]>

  list(): Promise<StoredMeta<M>[]>
  stats(): Promise<{ count: number; bytes: number; maxFiles: number }>
  prune(): Promise<string[]>
  clear(): Promise<void>
  destroy(): Promise<void>
  close(): Promise<void>
}
```

`WriteSource`:

```ts
type WriteSource =
  | ArrayBuffer
  | SharedArrayBuffer
  | Blob
  | File
  | string
```

`JsonObject` metadata:

```ts
type JsonPrimitive = string | number | boolean | null
type JsonValue = JsonPrimitive | JsonPrimitive[]
type JsonObject = { [key: string]: JsonValue }
```

Metadata is flat: top-level values may be primitives or arrays of primitives.
Nested objects and nested arrays are rejected with `INVALID_METADATA`.
Indexed fields must be primitives; arrays cannot be indexed.

`StoredMeta`:

```ts
type StoredMeta<M> = {
  id: string
  namespace: string
  size: number
  createdAt: number
  updatedAt: number
  lastAccessedAt: number
  metadata: M
}
```

## Options

| Option | Description |
| --- | --- |
| `namespace` | Storage namespace. Files live under `opfs-record-store/<encoded-namespace>/v<encoded-storageVersion>/s<SCHEMA_VERSION>/files/`. |
| `storageVersion` | User-controlled cache version. Bump it to start with an empty database and file directory. |
| `indexedFields` | Required metadata fields used by `invalidate`. Only top-level primitive values are indexable. |
| `maxFiles` | Maximum files in the namespace. Defaults to `Infinity`. `write()` and `prune()` evict the least recently used entries. |
| `workerFactory` | Optional `() => Worker` for a custom dedicated worker entry. |

## IndexedDB name

```text
opfs-record-store:<encoded-namespace>:v<encoded-storageVersion>:s<SCHEMA_VERSION>
```

- `storageVersion` is provided by the application.
- `SCHEMA_VERSION` is internal to the library.
- Changing either version creates a new empty database and a separate OPFS directory. Recovery, `clear()` and `destroy()` only affect the current namespace/version/schema. Old databases and directories are left on disk. There is no automatic migration in `0.1.0`.
- The versioned OPFS layout uses internal schema `4`. Schema 4 renames the public `domain` option to `namespace`; id-prefixed file names and the namespace `maxFiles` config came from schema 3. Older schemas are left untouched and start with an empty cache.
- `maxFiles` and `indexedFields` are part of the persisted configuration. To change them, bump `storageVersion` (old data stays on disk) or call `destroy()` (removes the current version) before reopening. `clear()` deletes records but keeps the configuration, so it does not allow changing these options.

## LRU behavior

- `write()` marks the new record as the most recently used.
- When `maxFiles` is finite, every successful `read()` updates `lastAccessedAt` and the internal access sequence.
- `getMeta()`, `has()` and `list()` do not affect LRU.
- `readAt()` used by extensions does not affect LRU; call `ctx.touch(id)` explicitly.
- `write()` commits the record first, then evicts the least recently used records.
  Eviction is best-effort: if it fails, the write still succeeds and the next
  `write()` or `prune()` retries it.
- `prune()` performs the same eviction explicitly.
- Initialization runs recovery (removes orphan files and broken metadata); it does not prune.

## Errors

Every rejected operation returns `OpfsRecordStoreError`. `code` is the stable
contract; `message` is an optional human-readable description and may be empty.
`details` is optional structured context.

| Code | Meaning |
| --- | --- |
| `INVALID_NAMESPACE` | `namespace` is empty or invalid. |
| `INVALID_ID` | Record id is empty, too long or cannot be encoded. |
| `INVALID_STORAGE_VERSION` | `storageVersion` is not a string or finite number. |
| `INVALID_MAX_FILES` | `maxFiles` is not `Infinity` or a positive integer. |
| `INVALID_BUFFER` | Write source or stream has an unsupported type or size. |
| `INVALID_METADATA` | Metadata is not a valid JSON object or index configuration is invalid. |
| `INVALID_TARGET` | Unknown `read()` target or a target unavailable in this environment. |
| `INVALID_OPTION` | Unsupported option combination. |
| `BUFFER_TOO_SMALL` | Supplied `SharedArrayBuffer` target is smaller than the record. |
| `FIELD_NOT_INDEXED` | `invalidate()` uses a field not listed in `indexedFields`. |
| `UNSUPPORTED_INDEX_VALUE` | Indexed metadata value is not a primitive. |
| `SAB_UNAVAILABLE` | `SharedArrayBuffer` cannot be used in this context. |
| `LOCKS_UNAVAILABLE` | Web Locks API or `query()` is missing. |
| `OPFS_UNAVAILABLE` | OPFS or `createSyncAccessHandle` is missing. |
| `WORKER_ERROR` | Dedicated worker failed, timed out or cannot be created. |
| `SERIALIZATION_ERROR` | A message or value cannot be structured-cloned. |
| `CLOSED` | The instance was closed or destroyed. |
| `METHOD_NOT_FOUND` | Unknown worker method. |
| `DUPLICATE_METHOD` | Extension name conflicts with a core method. |
| `EXTENSION_ERROR` | An extension threw a non-`OpfsRecordStoreError`. |
| `QUOTA_EXCEEDED` | OPFS or IndexedDB reported `QuotaExceededError`. |
| `PERMISSION_DENIED` | Storage access was denied (`NotAllowedError` or `SecurityError`). |
| `STORAGE_IN_USE` | Another library client holds the namespace; `destroy()` refuses before starting deletion. |
| `STORAGE_LOCKED` | An OPFS file is locked by another sync access handle. |
| `FILE_MISSING` | Metadata exists but its OPFS file is missing. Metadata is not deleted. |
| `FILE_CORRUPTED` | File size or contents do not match metadata. Metadata is not deleted. |
| `METADATA_CORRUPTED` | IndexedDB metadata or configuration is inconsistent. |
| `CONFIG_MISMATCH` | Another tab uses a different `maxFiles` or `indexedFields` configuration. |
| `STORAGE_ERROR` | Any other storage failure. `details.name` keeps the original error name. |

Raw DOMExceptions do not cross the worker boundary.

## Multi-tab coordination

Each tab owns a dedicated Worker. Tabs coordinate through one exclusive
`namespace:<dbName>` Web Lock.

Every operation is serialized by that lock:

- write: file I/O, metadata commit and eviction;
- read: metadata lookup, OPFS read and LRU touch;
- delete, invalidate, clear, prune;
- list, stats, getMeta, has and extensions;
- initialization/recovery.

There are no per-record locks. This makes `clear()` wait for an active write
instead of racing it, and keeps commit + eviction in one critical section. The
tradeoff is that a slow 200 MB read or write blocks other tabs of the same
namespace until it finishes.

- Different record IDs share storage without overwriting each other.
- Writes to the same ID replace the whole record; the last processed write wins.
- `maxFiles`, LRU, `invalidate()` and `clear()` apply to the entire namespace,
  including records created by other tabs. There are no change notifications.
- All clients must agree on `maxFiles` and `indexedFields`. A different
  configuration rejects initialization with `CONFIG_MISMATCH`; it does not
  change the active storage.
- A failed request does not stop later requests.

A page/worker crash releases the Web Lock automatically. The next initialization
runs recovery under the same lock; there can be no concurrent write while it
removes orphan files. There is no time-based stale-write cleanup.

Each worker also holds one shared `client:<dbName>` Web Lock for its lifetime.
`destroy()` uses it to check that no other tab is connected to the namespace.

`close()` rejects new calls, waits for every already-accepted operation to
settle, then asks the worker to close. There is no fixed close timeout.

`clear()` deletes records and files but keeps the namespace and its
configuration. `destroy()` deletes the current IndexedDB database and OPFS
directory, closes the instance and releases its worker. It is final: subsequent
calls reject with `CLOSED`. If another tab or worker still uses the same
namespace, `destroy()` rejects with `STORAGE_IN_USE` and deletes nothing. New
clients cannot connect between that check and deletion because both
initialization and `destroy()` run under the namespace lock. Old versions and
schemas are not removed; there is no built-in cleanup for them yet.

If a connection opened directly through IndexedDB blocks an already-started
deletion, `destroy()` waits for it to close while holding the namespace lock.
There is no timeout: rejecting a Promise would not cancel the browser's deletion
request. An actual error after deletion starts rejects `destroy()` and closes
the instance, since IndexedDB and OPFS may already be partially deleted.

`read()` returns `null` when the record has no metadata. File access errors,
unavailable SharedArrayBuffer and invalid targets reject the request without
deleting the record.

If metadata exists but the OPFS file is missing, `read()` rejects with
`FILE_MISSING`. The library does not delete the metadata: this is an
inconsistent state that the application should resolve. Call `delete(id)` if the
record is unrecoverable, or restore the file. A file whose size does not match
metadata rejects with `FILE_CORRUPTED`. `has()` and `getMeta()` only inspect
metadata; they do not prove that the bytes are readable.

Normal library operations should not produce this state: the file is written and
flushed before metadata is committed, deletion removes metadata first, and all
operations of one namespace are serialized by a Web Lock. It can still happen
after external OPFS modification, browser storage eviction or a storage bug.

## Custom worker methods

Extensions must live in the worker bundle: functions cannot cross `postMessage`. Create a custom worker entry:

```ts
// storage.worker.ts
import { createOpfsRecordStoreWorker } from 'opfs-record-store/worker'

export type RecordMeta = {
  group: string
  revision: number
}

export type Ext = {
  readUint16(id: string, offset: number): number | null
}

createOpfsRecordStoreWorker<RecordMeta, Ext>({
  extensions: {
    async readUint16(ctx, id, offset) {
      const bytes = await ctx.readAt(id, offset, 2)
      if (!bytes) return null

      await ctx.touch(id)
      return new DataView(bytes).getUint16(0, true) // little-endian
    },
  },
})
```

Then pass the worker factory on the client:

```ts
import { createOpfsRecordStore } from 'opfs-record-store'
import type { RecordMeta, Ext } from './storage.worker'

const storage = createOpfsRecordStore<RecordMeta, Ext>({
  namespace: 'records',
  storageVersion: 1,
  indexedFields: ['group'],
  maxFiles: 9,
  workerFactory: () =>
    new Worker(new URL('./storage.worker.ts', import.meta.url), {
      type: 'module',
    }),
})

const value = await storage.readUint16('record-1', 0)
```

Extensions run inside the dedicated worker. Extension arguments and results
must be structured-cloneable. SharedArrayBuffer can be passed to a dedicated
worker without copying.

Extension context:

```ts
type ExtensionContext<M> = {
  namespace: string
  getMeta(id: string): Promise<StoredMeta<M> | null>
  readAt(id: string, offset: number, length: number): Promise<ArrayBuffer | null>
  touch(id: string): Promise<void>
}
```

If you do not pass `workerFactory`, the default worker is used and has no extensions. Calling an unregistered extension rejects with `METHOD_NOT_FOUND`.

## Browser support

- Requires a secure context (HTTPS or localhost), a dedicated Worker, Web Locks,
  IndexedDB and OPFS (`createSyncAccessHandle`, `getFile`).
- `FileSystemSyncAccessHandle` is exposed only in dedicated workers. A
  SharedWorker cannot perform the synchronous OPFS I/O this library relies on.
- `ArrayBuffer` mode does not require cross-origin isolation.
- `SharedArrayBuffer` mode requires `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.
- Browser E2E is verified in Chromium, Firefox and Playwright WebKit. WebKit uses
  a persistent Playwright profile; its default ephemeral context refuses OPFS.
  Running WebKit locally requires `npx playwright install-deps` and
  `npx playwright install webkit`; the Docker image includes both.
- Multi-tab coordination, shared LRU and `destroy()` are tested in Chromium,
  Firefox and Playwright WebKit.
- Playwright WebKit is not Safari. Real Safari and iOS Safari are not verified
  yet; use [docs/safari-ios-checklist.md](docs/safari-ios-checklist.md) on a
  device before claiming support.
- Safari private browsing may refuse OPFS. Initialization then rejects with
  `OPFS_UNAVAILABLE`, `PERMISSION_DENIED` or `STORAGE_ERROR`; when the browser
  throws a DOMException, `details.name` keeps its name.

## Limitations

- `Blob`/`File` input is streamed into OPFS, but there is no public API for arbitrary `ReadableStream` sources yet.
- `read('text')` always decodes as UTF-8.
- Metadata is flat: top-level primitives or arrays of primitives. Nested objects/arrays are rejected.
- Metadata indexes support only top-level `string | number | boolean | null` values.
- `id` must encode to at most 200 characters so the OPFS file name fits; otherwise `write` rejects with `INVALID_ID`.
- No automatic schema migration. `storageVersion` and `SCHEMA_VERSION` changes create new databases.
- Old databases and file directories are not deleted automatically.
- All operations in one namespace serialize through a single Web Lock. A slow
  large read or write blocks other tabs until it finishes.
- Web Locks are required. A frozen tab that holds the lock blocks the namespace
  until the browser releases it.

## Development

Building requires Node.js 20.19+ on the 20.x line, or 22.12+.
The test runner requires Node.js 22.12+ (22.x), 24.x or 26+.
Vite library mode builds the JavaScript entries and the default dedicated Worker;
TypeScript emits declarations separately.

```sh
npm install
npm run typecheck
npm test
npm run build
npm run e2e           # Chromium/Chrome
npm run e2e:firefox   # Playwright Firefox
npm run e2e:webkit    # Playwright WebKit; needs install-deps
```

Everything above can run inside Docker without installing Node or browsers on
the host:

```sh
docker compose build
docker compose run --rm test
# or
npm run docker:test
```

The image is based on `mcr.microsoft.com/playwright:v1.65.2-noble` and includes
Chromium, Firefox, WebKit and their system dependencies. The entrypoint points
`CHROME_BIN` at the bundled Chromium for the Puppeteer-based tests.

`npm run e2e` serves the built package with COOP/COEP headers and exercises
real OPFS, IndexedDB, LRU, invalidation and a custom `readPixel` worker
extension in headless Chrome. It also packs the library, installs it into a
temporary Vite app, checks its TypeScript declarations and tests default and
custom dedicated workers after an application build deployed under a nested
base path. Three-tab tests cover concurrent reads/writes, metadata consistency,
shared LRU, configuration conflicts, SAB targets, independent Blob copies, `destroy()` and its
`STORAGE_IN_USE` guard, closing tabs and reopening clients.

Architecture decisions and AI workflow notes live in `docs/`.
