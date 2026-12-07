# opfs-record-store

Хранилище записей в OPFS для больших бинарных данных с плоскими JSON-метаданными,
индексированной инвалидацией и LRU-вытеснением.

Статус: `0.1.0` — экспериментальный API, может меняться.

[English version](README.md)

## Проблема

Браузер даёт два полезных, но часто неполных примитива для ряда кейсов:

- **OPFS** хорошо подходит для больших файлов, но не имеет метаданные, индексы и LRU.
- **IndexedDB** имеет индексы и транзакции, но плохо подходит для больших
  бинарных данных.

Приложениям, которым нужно кэшировать файлы,
нужно и то, и другое: байты на диске и метаданные для поиска. Библиотека хранит
байты в OPFS, метаданные — в IndexedDB. Если несколько вкладок используют один
namespace, их операции выполняются по очереди. Это обеспечивает Web Lock.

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

Порядок дженериков: метаданные, ключи индексов, расширения. При явном типе
метаданных используйте `<RecordMeta, 'group'>` (или объединение вроде
`'group' | 'revision'`), чтобы ограничить `invalidate()`. TypeScript не выводит
оставшиеся дженерики после указания `<M>`: форма `<M>(options)` по умолчанию
разрешает все ключи метаданных. Без явных дженериков ключи выводятся из
`indexedFields`, но метаданные имеют общий тип `JsonObject`. Во время выполнения
инвалидация разрешена только по полям, действительно указанным в `indexedFields`.

| Метод | Назначение |
| --- | --- |
| `write(id, source, metadata, { transfer?, signal? })` | Записать или заменить запись. |
| `read(id, target, { signal? })` | Прочитать байты или метаданные; вернёт `null`, если записи нет. |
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
  options?: { transfer?: boolean; signal?: AbortSignal }
): Promise<{ meta: StoredMeta<M>; evicted: string[] }>
```

`write()` и `read()` принимают опциональный `AbortSignal`. При отмене операция
завершается с `ABORTED` на ближайшей проверке. Если metadata уже закоммичена,
запись не откатывается. Прерванное чтение в переданный `SharedArrayBuffer` может
оставить его частично заполненным.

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
от OPFS-файла.

## Параметры

| Опция | Описание |
| --- | --- |
| `namespace` | Логическое пространство имён. |
| `storageVersion` | Пользовательская версия кэша. Новое значение начинает с пустого хранилища; старые данные остаются на диске. |
| `indexedFields` | Поля метаданных для `invalidate`. Только primitive верхнего уровня. |
| `maxFiles` | Лимит файлов; по умолчанию `Infinity`. При конечном значении включает LRU. |
| `workerFactory` | Опциональная фабрика кастомного dedicated worker. |

Встроенный worker загружается динамически из отдельного чанка и запускается
через Blob. При указанном `workerFactory` этот чанк не загружается, хотя может
остаться среди файлов сборки приложения. Фабрика возвращает объект синхронно;
операции ожидают инициализацию. Ошибка загрузки встроенного worker отклоняет
операции с кодом `WORKER_ERROR`.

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
CLOSED, ABORTED, METHOD_NOT_FOUND, DUPLICATE_METHOD, EXTENSION_ERROR

Хранилище:
QUOTA_EXCEEDED, PERMISSION_DENIED, STORAGE_IN_USE, STORAGE_LOCKED,
FILE_MISSING, FILE_CORRUPTED, METADATA_CORRUPTED, CONFIG_MISMATCH,
STORAGE_ERROR
```

## Кастомные методы worker

Extensions живут в бандле worker'а и доступны как типизированные методы клиента:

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

`ctx` — это `ExtensionContext<Meta>`, первый аргумент каждого extension. Его
создаёт библиотека внутри worker'а; клиент его не передаёт.

- `ctx.namespace` — текущий namespace.
- `ctx.getMeta(id)` — метаданные записи или `null`; LRU не обновляет.
- `ctx.readAt(id, offset, length)` — байты диапазона или `null`, если записи,
  файла или диапазона нет; LRU не обновляет.
- `ctx.touch(id)` — явно обновить LRU; при `maxFiles: Infinity` ничего не делает.

Все методы `ctx` выполняются в worker'е под тем же namespace lock, что и
остальные операции. Это не дополнительные RPC-вызовы клиента.

Подключите этот worker через `workerFactory`:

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

## Зачем Web Lock

Пока одна вкладка пишет файл, другие вкладки этого namespace ждут. Без лока две
вкладки могли бы одновременно писать один `id`, вытеснять записи.



## Поддержка браузеров

Нужны защищённый контекст, dedicated Worker, Web Locks, IndexedDB и OPFS
(`createSyncAccessHandle`, `getFile`). Для `SharedArrayBuffer` нужны COOP/COEP
заголовки.
