# opfs-record-store

Хранилище записей в OPFS для больших бинарных данных с плоскими JSON-метаданными,
индексированной инвалидацией и LRU-вытеснением.

Статус: `0.1.0` — экспериментальный API, может меняться.

[English version](README.md)

## Проблема

Браузер даёт два полезных, но часто неполных примитива для ряда кейсов:

- **OPFS** хорошо подходит для больших файлов, но не имеет метаданные, индексы и LRU.
- **IndexedDB** умеет индексы и транзакции, но плохо подходит для больших
  бинарных данных.

Приложениям, которым нужно кэшировать файлы,
нужно и то, и другое: байты на диске и метаданные для поиска. Библиотека хранит
байты в OPFS, метаданные — в IndexedDB, а доступ координирует через один
dedicated worker на вкладку и использует Web Lock для защиты от конкурентности.

## Установка

```sh
npm install opfs-record-store
```

## Быстрый старт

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

## API

```ts
createOpfsRecordStore<M extends JsonObject, Ext = {}>(
  options: OpfsRecordStoreOptions<M>
): RecordStoreWithExt<M, Ext>
```

| Метод | Назначение |
| --- | --- |
| `write(id, source, metadata, { transfer? })` | Записать или заменить запись. |
| `read(id, target)` | Прочитать байты или метаданные; вернёт `null`, если записи нет. |
| `getMeta(id)` | Вернуть метаданные без обновления LRU. |
| `has(id)` | Проверить только наличие метаданных. |
| `delete(id)` | Удалить метаданные и файл; вернёт `false`, если записи нет. |
| `invalidate(field, value)` | Удалить записи по индексированному полю. |
| `list()` | Список метаданных. |
| `stats()` | Вернуть `{ count, bytes, maxFiles }`. |
| `prune()` | Вытеснить LRU-записи до `maxFiles`. |
| `clear()` | Удалить записи, сохранив конфигурацию namespace. |
| `destroy()` | Удалить текущую БД и директорию OPFS, затем закрыть хранилище. |
| `close()` | Дождаться принятых операций и остановить worker. |

### `write()`

```ts
write(
  id: string,
  source: ArrayBuffer | SharedArrayBuffer | Blob | File | string,
  metadata: M,
  options?: { transfer?: boolean }
): Promise<{ meta: StoredMeta<M>; evicted: string[] }>
```

`transfer: true` работает только с `ArrayBuffer`: буфер передаётся worker'у без
копирования и отсоединяется у вызывающего. Metadata плоская, индексируемые поля —
primitive. Возвращает закоммиченные метаданные и id вытесненных записей.

### `read()`

| Target | Результат |
| --- | --- |
| `'arraybuffer'` | Новый `ArrayBuffer`. |
| `'sharedarraybuffer'` | Новый `SharedArrayBuffer`. |
| `'blob'` | `Blob`, привязанный к файлу. |
| `'blob-copy'` | Независимый `Blob`; читает весь файл в память. |
| `'file'` | `File`, привязанный к файлу. |
| `'text'` | Строка UTF-8. |
| `SharedArrayBuffer` | Заполняет переданный буфер. |

`read()` возвращает `{ data, meta }` или `null`, если метаданных нет. `'blob'` и
`'file'` могут стать нечитаемыми после изменения записи; `'blob-copy'` не зависит
от OPFS-файла. При конечном `maxFiles` успешный `read()` обновляет LRU.

## Web Lock

OPFS блокирует только отдельный файл через `createSyncAccessHandle`. Но запись,
удаление и инвалидация — это несколько шагов в OPFS и IndexedDB: файл, metadata,
индексы и LRU. Recovery и `clear()` затрагивают весь namespace. Поэтому каждый
worker выполняет все RPC под одним эксклюзивным локом:

```ts
navigator.locks.request(`namespace:${dbName}`, { mode: 'exclusive' }, work)
```

Пока одна вкладка пишет 200 MB, другие вкладки этого namespace ждут. Без лока две
вкладки могли бы одновременно писать один `id`, вытеснять записи, запускать
recovery или оставить metadata без файла. Дополнительно worker держит shared-лок
`client:<dbName>`; `destroy()` проверяет, что он единственный клиент.

## Параметры

| Опция | Описание |
| --- | --- |
| `namespace` | Логическое пространство имён. |
| `storageVersion` | Пользовательская версия кэша. Новое значение начинает с пустого хранилища; старые данные остаются на диске. |
| `indexedFields` | Поля метаданных для `invalidate`. Только primitive верхнего уровня. |
| `maxFiles` | Лимит файлов; по умолчанию `Infinity`. При конечном значении включает LRU. |
| `workerFactory` | Опциональная фабрика кастомного dedicated worker. |

Размещение:

```text
OPFS: opfs-record-store/<encoded-namespace>/v<encoded-storageVersion>/s<SCHEMA_VERSION>/files/
IDB:  opfs-record-store:<encoded-namespace>:v<encoded-storageVersion>:s<SCHEMA_VERSION>
```

`maxFiles` и `indexedFields` сохраняются в конфигурации. Чтобы изменить их,
используйте новый `storageVersion` или вызовите `destroy()` и откройте хранилище
заново. `clear()` конфигурацию не сбрасывает.

## Ошибки

Все отклонённые операции возвращают `OpfsRecordStoreError`. `code` — стабильный
контракт, `message` опционален, `details` содержит контекст. Сырые DOMException
не пересекают границу worker.

```text
Валидация:
INVALID_NAMESPACE, INVALID_ID, INVALID_STORAGE_VERSION, INVALID_MAX_FILES,
INVALID_BUFFER, INVALID_METADATA, INVALID_TARGET, INVALID_OPTION,
BUFFER_TOO_SMALL, FIELD_NOT_INDEXED, UNSUPPORTED_INDEX_VALUE

Окружение:
SAB_UNAVAILABLE, LOCKS_UNAVAILABLE, OPFS_UNAVAILABLE, WORKER_ERROR,
SERIALIZATION_ERROR

Lifecycle/extensions:
CLOSED, METHOD_NOT_FOUND, DUPLICATE_METHOD, EXTENSION_ERROR

Хранилище:
QUOTA_EXCEEDED, PERMISSION_DENIED, STORAGE_IN_USE, STORAGE_LOCKED,
FILE_MISSING, FILE_CORRUPTED, METADATA_CORRUPTED, CONFIG_MISMATCH,
STORAGE_ERROR
```

## Кастомные методы worker

Extensions живут в бандле worker'а и доступны как типизированные методы клиента:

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

Создайте worker из этой точки входа и передайте его через `workerFactory`.
Аргументы и результаты должны поддерживать structured clone. `ExtensionContext`
даёт `namespace`, `getMeta()`, `readAt()` и `touch()`.

## Поддержка браузеров

Нужны защищённый контекст, dedicated Worker, Web Locks, IndexedDB и OPFS
(`createSyncAccessHandle`, `getFile`). Для `SharedArrayBuffer` нужны COOP/COEP
заголовки.
