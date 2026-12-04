# opfs-record-store

Хранилище записей в OPFS для больших бинарных данных с плоскими JSON-метаданными,
индексированной инвалидацией и LRU-вытеснением.

Статус: `0.1.0` — экспериментальный API, может меняться.

[English version](README.md)

## Проблема

Браузер даёт два полезных, но неполных примитива:

- **OPFS** хорошо подходит для больших файлов, но не умеет метаданные, индексы и LRU.
- **IndexedDB** умеет индексы и транзакции, но плохо подходит для больших
  бинарных данных.

Приложениям, которые кэшируют снапшоты, изображения или экспортированные файлы,
нужно и то, и другое: байты на диске и метаданные для поиска. Библиотека хранит
байты в OPFS, метаданные — в IndexedDB, а доступ координирует через один
dedicated worker на вкладку и Web Lock на namespace.

## Что даёт

- `ArrayBuffer`, `SharedArrayBuffer`, `Blob`, `File` и `string`.
- Плоские JSON-метаданные с `invalidate(field, value)` по индексам.
- Опциональное LRU-вытеснение через `maxFiles`.
- Zero-copy чтение и запись `SharedArrayBuffer`.
- Восстановление после падений и прерванных записей.
- Координация вкладок через Web Locks.
- Без runtime-зависимостей.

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

Опции валидируются синхронно. При валидных опциях фабрика сразу возвращает
хранилище; инициализация идёт в worker, а вызовы ждут готовности. Ошибка
инициализации отклоняет текущие и последующие операции. Создание worker может
синхронно выбросить `WORKER_ERROR`.

## API

```ts
createOpfsRecordStore<M extends JsonObject, Ext = {}>(
  options: OpfsRecordStoreOptions<M>
): RecordStoreWithExt<M, Ext>
```

| Метод | Назначение |
| --- | --- |
| `write(id, source, metadata, { transfer? })` | Записать или заменить запись. Возвращает метаданные и вытесненные id. |
| `read(id, target)` | Прочитать байты или метаданные; `null`, если записи нет. |
| `getMeta(id)` | Вернуть метаданные без обновления LRU. |
| `has(id)` | Проверить только наличие метаданных. |
| `delete(id)` | Удалить метаданные и файл; `false`, если записи нет. |
| `invalidate(field, value)` | Удалить записи по индексированному полю. Возвращает id. |
| `list()` | Список метаданных namespace. |
| `stats()` | Вернуть `{ count, bytes, maxFiles }`. |
| `prune()` | Вытеснить LRU-записи до `maxFiles`. |
| `clear()` | Удалить записи, сохранив конфигурацию namespace. |
| `destroy()` | Удалить текущую БД и директорию OPFS, затем закрыть хранилище. |
| `close()` | Дождаться принятых операций и остановить worker. |
| `call(method, ...args)` | Вызвать кастомный extension worker'а. |

### Режимы чтения

| Target | Результат |
| --- | --- |
| `'arraybuffer'` | Новый `ArrayBuffer`, переданный из worker. |
| `'sharedarraybuffer'` | Новый `SharedArrayBuffer`, разделяемый со страницей. |
| `'blob'` | `Blob`, привязанный к файлу; может стать нечитаемым при изменении записи. |
| `'blob-copy'` | Независимый `Blob`; читает весь файл в память. |
| `'file'` | `File`, привязанный к файлу; может стать нечитаемым при изменении записи. |
| `'text'` | Строка, декодированная как UTF-8. |
| `SharedArrayBuffer` | Заполняет переданный SAB; минимальное число аллокаций. |

`'blob'` и `'file'` не копируют байты в JS, но замена, удаление, LRU-вытеснение,
`invalidate()` или `clear()` могут сделать их нечитаемыми, в том числе из другой
вкладки. Используйте `'blob-copy'`, если результат должен пережить изменения
хранилища.

### Типы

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

Метаданные плоские: значения верхнего уровня — primitive или массив primitive.
Вложенные объекты и массивы отклоняются с `INVALID_METADATA`. Индексируемые поля
должны быть primitive; массивы индексировать нельзя. `read('file')` использует id
записи как имя; `File.name`, `File.type` и `File.lastModified` не сохраняются.

## Опции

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

## Семантика

- `write()` сначала коммитит запись, затем best-effort вытесняет LRU. Ошибка
  вытеснения не отклоняет уже закоммиченную запись.
- `prune()` выполняет вытеснение явно.
- `read()` обновляет LRU только при конечном `maxFiles`.
- `getMeta()`, `has()` и `list()` LRU не трогают.
- При инициализации выполняется recovery: удаляются файлы-сироты и метаданные
  без файла. Prune при этом не выполняется.
- `read()` возвращает `null`, если метаданных нет.
- Отсутствующий или повреждённый файл отклоняет чтение с `FILE_MISSING` или
  `FILE_CORRUPTED`; метаданные не удаляются. `has()` и `getMeta()` проверяют
  только метаданные.
- `clear()` удаляет записи, но сохраняет конфигурацию namespace.
- `destroy()` удаляет текущую БД и директорию OPFS, затем закрывает экземпляр.
  Если namespace держит другой клиент библиотеки, возвращается `STORAGE_IN_USE`
  до начала удаления. Внешнее соединение IndexedDB, блокирующее уже начатое
  удаление, ожидается без таймаута. Если удаление падает после начала, экземпляр
  закрывается, потому что хранилище может быть частично удалено.
- Строки кодируются и декодируются как UTF-8.

Все операции одного namespace сериализуются одним эксклюзивным Web Lock.
Медленное чтение или запись 200 MB блокирует другие вкладки этого namespace.
Каждый worker также держит shared-lock `client:<dbName>` для проверки `destroy()`.

## Память

- `write(id, sharedArrayBuffer)` разделяет SAB с worker; копирования нет.
- `write(id, arrayBuffer, metadata, { transfer: true })` передаёт буфер.
  Без `transfer` `postMessage` клонирует ArrayBuffer один раз.
- `write(id, blobOrFile, metadata)` стримит данные чанками в OPFS.
- `read(id, targetSharedArrayBuffer)` читает прямо в переданный SAB.
- `read(id, 'arraybuffer')` выделяет один буфер в worker и передаёт его.
- `read(id, 'sharedarraybuffer')` выделяет один SAB и разделяет его.
- `read(id, 'blob' | 'file')` возвращает file-backed объекты без копирования байтов.
- `read(id, 'blob-copy')` использует полноразмерный ArrayBuffer и создание Blob.
- `read(id, 'text')` выделяет byte buffer и декодированную строку.
- OPFS I/O использует 8 MiB views/chunks.
- ArrayBuffer/SAB результаты содержат байты уже к моменту завершения `read()` и
  не зависят от OPFS-файла. Их изменение не обновляет хранилище; нужен `write()`.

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

`STORAGE_ERROR` — запасной код. Ориентируйтесь на `error.code`, а не на
`message`.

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

Проверено в Chromium, Firefox и Playwright WebKit, включая multi-tab и
`destroy()`. Playwright WebKit — не Safari; реальный Safari/iOS не проверялся.

## Ограничения

- Нет транзакций между записями и запросов, кроме `invalidate()`.
- Нет управления квотой; ошибки браузера приходят как `QUOTA_EXCEEDED`.
- Нет автоматических миграций и очистки старых версий.
- Метаданные плоские: без вложенных объектов и массивов.
- `id` должен кодироваться не длиннее 200 символов (`INVALID_ID`).
- Замороженная вкладка, держащая namespace lock, блокирует другие вкладки.
- `close()` ждёт принятые операции и не имеет таймаута.

## Разработка

Нужен Node.js 20.19+ или 22.12+.

```sh
npm install
npm run typecheck
npm test
npm run build
npm run e2e
```

Docker запускает полный набор тестов без установки зависимостей на хост:

```sh
docker compose build
docker compose run --rm test
# или
npm run docker:test
```
