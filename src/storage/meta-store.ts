import {
    deleteDatabase,
    openDatabase,
    requestResult,
    runTransaction,
} from './indexed-db.js'
import { OpfsRecordStoreError } from '../errors.js'
import type { JsonObject, JsonPrimitive, StoredMeta } from '../types.js'
import { encodeIndexValue, isIndexableValue } from './index-encoding.js'

export type MetaRecord<M extends JsonObject> = StoredMeta<M> & {
    file: string
    accessSeq: number
}

type MetaIndexRecord = {
    key: [string, string, string]
    name: string
    value: string
    id: string
}

type ConfigRecord = {
    key: 'config'
    namespace: string
    storageVersion: string
    schemaVersion: number
    indexedFields: string[]
    maxFiles: number
    count: number
    bytes: number
    nextUseSeq: number
}

export type MetaStoreOptions<M extends JsonObject> = {
    dbName: string
    namespace: string
    storageVersion: string
    schemaVersion: number
    indexedFields: readonly (keyof M & string)[]
    maxFiles: number
}

export type PutReadyInput<M extends JsonObject> = {
    id: string
    namespace: string
    file: string
    size: number
    metadata: M
    now: number
}

export type PutReadyResult<M extends JsonObject> = {
    record: MetaRecord<M>
    oldFile: string | null
}

/** IndexedDB metadata, indexes and namespace configuration. */
export class MetaStore<M extends JsonObject> {
    private readonly options: MetaStoreOptions<M>
    private readonly indexedFields: string[]
    private db: IDBDatabase | null = null

    constructor(options: MetaStoreOptions<M>) {
        this.options = options
        this.indexedFields = normalizeFields(options.indexedFields)
    }

    /** Open the database and validate or create the namespace config. */
    async open(): Promise<void> {
        if (this.db) return

        this.db = await openDatabase(
            this.options.dbName,
            this.options.schemaVersion,
            database => {
                if (!database.objectStoreNames.contains('files')) {
                    const files = database.createObjectStore('files', {
                        keyPath: 'id',
                    })
                    files.createIndex('by-access-seq', 'accessSeq')
                    files.createIndex('by-created-at', 'createdAt')
                    files.createIndex('by-updated-at', 'updatedAt')
                }

                if (!database.objectStoreNames.contains('metaIndex')) {
                    const metaIndex = database.createObjectStore('metaIndex', {
                        keyPath: 'key',
                    })
                    metaIndex.createIndex('by-name-value', ['name', 'value'])
                }

                if (!database.objectStoreNames.contains('config')) {
                    database.createObjectStore('config', {
                        keyPath: 'key',
                    })
                }
            }
        )

        try {
            await this.ensureConfig()
        } catch (error) {
            this.close()
            throw error
        }
    }

    /** Close the database. */
    close(): void {
        this.db?.close()
        this.db = null
    }

    /** Close and delete the database. */
    async destroy(): Promise<void> {
        const dbName = this.options.dbName
        this.close()
        await deleteDatabase(dbName)
    }

    /** Return the full metadata record. */
    async getRecord(id: string): Promise<MetaRecord<M> | null> {
        return runTransaction(this.database, 'files', 'readonly', async tx => {
            const record = await requestResult<MetaRecord<M> | undefined>(
                tx.objectStore('files').get(id)
            )
            return record ?? null
        })
    }

    /** Check whether metadata exists. */
    async has(id: string): Promise<boolean> {
        return runTransaction(this.database, 'files', 'readonly', async tx => {
            const key = await requestResult(tx.objectStore('files').getKey(id))
            return key !== undefined
        })
    }

    /** List full metadata records, newest access first. */
    async listRecords(): Promise<Array<MetaRecord<M>>> {
        const records = await runTransaction(
            this.database,
            'files',
            'readonly',
            tx =>
                requestResult<Array<MetaRecord<M>>>(
                    tx.objectStore('files').getAll()
                )
        )
        return records.sort((a, b) => b.accessSeq - a.accessSeq)
    }

    /** List public metadata records. */
    async list(): Promise<Array<StoredMeta<M>>> {
        const records = await this.listRecords()
        return records.map(toStoredMeta)
    }

    /** Commit a written file and update config/indexes atomically. */
    async putReady(input: PutReadyInput<M>): Promise<PutReadyResult<M>> {
        return runTransaction(
            this.database,
            ['files', 'metaIndex', 'config'],
            'readwrite',
            async tx => {
                const files = tx.objectStore('files')
                const metaIndex = tx.objectStore('metaIndex')
                const configStore = tx.objectStore('config')

                const config = await requestResult<ConfigRecord | undefined>(
                    configStore.get('config')
                )

                if (!config) {
                    throw new OpfsRecordStoreError(
                        'METADATA_CORRUPTED',
                        'Metadata config is missing'
                    )
                }

                const existing = (await requestResult(files.get(input.id))) as
                    MetaRecord<M> | undefined

                const newIndexEntries = buildIndexEntries(
                    input.id,
                    input.metadata,
                    this.indexedFields
                )
                const oldIndexEntries = existing
                    ? buildIndexEntries(
                          existing.id,
                          existing.metadata,
                          this.indexedFields
                      )
                    : []

                for (const entry of oldIndexEntries) {
                    await requestResult(metaIndex.delete(entry.key))
                }

                const accessSeq = config.nextUseSeq + 1
                const record: MetaRecord<M> = {
                    id: input.id,
                    namespace: input.namespace,
                    size: input.size,
                    createdAt: existing?.createdAt ?? input.now,
                    updatedAt: input.now,
                    lastAccessedAt: input.now,
                    metadata: input.metadata,
                    file: input.file,
                    accessSeq,
                }

                await requestResult(files.put(record))

                for (const entry of newIndexEntries) {
                    await requestResult(metaIndex.put(entry))
                }

                config.count = existing ? config.count : config.count + 1
                config.bytes = config.bytes - (existing?.size ?? 0) + input.size
                config.nextUseSeq = accessSeq
                await requestResult(configStore.put(config))

                return {
                    record,
                    oldFile: existing?.file ?? null,
                }
            }
        )
    }

    /** Delete one metadata record. */
    async deleteById(id: string): Promise<MetaRecord<M> | null> {
        const records = await this.deleteByIds([id])
        return records[0] ?? null
    }

    /** Delete several metadata records in one transaction. */
    async deleteByIds(ids: readonly string[]): Promise<Array<MetaRecord<M>>> {
        const uniqueIds = [...new Set(ids)]

        if (uniqueIds.length === 0) return []

        return runTransaction(
            this.database,
            ['files', 'metaIndex', 'config'],
            'readwrite',
            async tx => {
                const files = tx.objectStore('files')
                const metaIndex = tx.objectStore('metaIndex')
                const configStore = tx.objectStore('config')

                const config = await requestResult<ConfigRecord | undefined>(
                    configStore.get('config')
                )

                if (!config) {
                    throw new OpfsRecordStoreError(
                        'METADATA_CORRUPTED',
                        'Metadata config is missing'
                    )
                }

                const deleted: Array<MetaRecord<M>> = []

                for (const id of uniqueIds) {
                    const record = (await requestResult(files.get(id))) as
                        MetaRecord<M> | undefined

                    if (!record) continue

                    const indexEntries = buildIndexEntries(
                        record.id,
                        record.metadata,
                        this.indexedFields
                    )

                    for (const entry of indexEntries) {
                        await requestResult(metaIndex.delete(entry.key))
                    }

                    await requestResult(files.delete(id))

                    config.count = Math.max(0, config.count - 1)
                    config.bytes = Math.max(0, config.bytes - record.size)
                    deleted.push(record)
                }

                await requestResult(configStore.put(config))

                return deleted
            }
        )
    }

    /** Delete records matching an indexed field value. */
    async deleteByIndex(
        name: string,
        value: JsonPrimitive
    ): Promise<Array<MetaRecord<M>>> {
        const encoded = encodeIndexValue(value)
        const entries = await runTransaction(
            this.database,
            'metaIndex',
            'readonly',
            tx =>
                requestResult<MetaIndexRecord[]>(
                    tx
                        .objectStore('metaIndex')
                        .index('by-name-value')
                        .getAll(IDBKeyRange.only([name, encoded]))
                )
        )
        return this.deleteByIds(entries.map(entry => entry.id))
    }

    /** Update access time and sequence for LRU. */
    async touch(id: string, now: number): Promise<MetaRecord<M> | null> {
        return runTransaction(
            this.database,
            ['files', 'config'],
            'readwrite',
            async tx => {
                const files = tx.objectStore('files')
                const configStore = tx.objectStore('config')

                const config = await requestResult<ConfigRecord | undefined>(
                    configStore.get('config')
                )

                if (!config) {
                    throw new OpfsRecordStoreError(
                        'METADATA_CORRUPTED',
                        'Metadata config is missing'
                    )
                }

                const record = (await requestResult(files.get(id))) as
                    MetaRecord<M> | undefined

                if (!record) {
                    return null
                }

                const accessSeq = config.nextUseSeq + 1
                record.accessSeq = accessSeq
                record.lastAccessedAt = now
                await requestResult(files.put(record))

                config.nextUseSeq = accessSeq
                await requestResult(configStore.put(config))

                return record
            }
        )
    }

    /** Delete least recently used records down to `maxFiles`. */
    async evictTo(maxFiles: number): Promise<Array<MetaRecord<M>>> {
        if (!Number.isFinite(maxFiles)) return []

        return runTransaction(
            this.database,
            ['files', 'metaIndex', 'config'],
            'readwrite',
            async tx => {
                const files = tx.objectStore('files')
                const metaIndex = tx.objectStore('metaIndex')
                const configStore = tx.objectStore('config')

                const config = await requestResult<ConfigRecord | undefined>(
                    configStore.get('config')
                )

                if (!config) {
                    throw new OpfsRecordStoreError(
                        'METADATA_CORRUPTED',
                        'Metadata config is missing'
                    )
                }

                if (config.count <= maxFiles) {
                    return []
                }

                let remaining = config.count - maxFiles
                const evicted: Array<MetaRecord<M>> = []
                let lastAccessSeq: number | undefined

                while (remaining > 0) {
                    const range =
                        lastAccessSeq === undefined
                            ? null
                            : IDBKeyRange.lowerBound(lastAccessSeq, true)
                    const cursor =
                        await requestResult<IDBCursorWithValue | null>(
                            files.index('by-access-seq').openCursor(range)
                        )

                    if (!cursor) break

                    const record = cursor.value as MetaRecord<M>
                    const indexEntries = buildIndexEntries(
                        record.id,
                        record.metadata,
                        this.indexedFields
                    )

                    for (const entry of indexEntries) {
                        await requestResult(metaIndex.delete(entry.key))
                    }

                    await requestResult(cursor.delete())
                    config.count = Math.max(0, config.count - 1)
                    config.bytes = Math.max(0, config.bytes - record.size)
                    evicted.push(record)
                    lastAccessSeq = record.accessSeq
                    remaining--
                }

                await requestResult(configStore.put(config))

                return evicted
            }
        )
    }

    /** Return stored record count and byte total. */
    async stats(): Promise<{
        count: number
        bytes: number
    }> {
        const config = await this.getConfig()
        return {
            count: config.count,
            bytes: config.bytes,
        }
    }

    /** Delete records and indexes, keeping config. */
    async clear(): Promise<void> {
        return runTransaction(
            this.database,
            ['files', 'metaIndex', 'config'],
            'readwrite',
            async tx => {
                const configStore = tx.objectStore('config')
                const config = await requestResult<ConfigRecord | undefined>(
                    configStore.get('config')
                )
                if (!config) {
                    throw new OpfsRecordStoreError(
                        'METADATA_CORRUPTED',
                        'Metadata config is missing'
                    )
                }
                await requestResult(tx.objectStore('files').clear())
                await requestResult(tx.objectStore('metaIndex').clear())
                config.count = 0
                config.bytes = 0
                config.nextUseSeq = 0
                await requestResult(configStore.put(config))
            }
        )
    }

    /** Return the namespace config. */
    async getConfig(): Promise<ConfigRecord> {
        const config = await runTransaction(
            this.database,
            'config',
            'readonly',
            tx =>
                requestResult<ConfigRecord | undefined>(
                    tx.objectStore('config').get('config')
                )
        )
        if (!config) {
            throw new OpfsRecordStoreError(
                'METADATA_CORRUPTED',
                'Metadata config is missing'
            )
        }
        return config
    }

    private async ensureConfig(): Promise<void> {
        const normalized = this.indexedFields
        const config = await runTransaction(
            this.database,
            ['files', 'config'],
            'readwrite',
            async tx => {
                const configStore = tx.objectStore('config')
                const existing = await requestResult<ConfigRecord | undefined>(
                    configStore.get('config')
                )
                if (existing) return existing

                const records = await requestResult<Array<MetaRecord<M>>>(
                    tx.objectStore('files').getAll()
                )
                const initial: ConfigRecord = {
                    key: 'config',
                    namespace: this.options.namespace,
                    storageVersion: this.options.storageVersion,
                    schemaVersion: this.options.schemaVersion,
                    indexedFields: normalized,
                    maxFiles: this.options.maxFiles,
                    count: records.length,
                    bytes: records.reduce(
                        (sum, record) => sum + record.size,
                        0
                    ),
                    nextUseSeq: records.reduce(
                        (max, record) => Math.max(max, record.accessSeq),
                        0
                    ),
                }
                await requestResult(configStore.put(initial))
                return initial
            }
        )
        if (
            config.namespace !== this.options.namespace ||
            config.storageVersion !== this.options.storageVersion ||
            config.schemaVersion !== this.options.schemaVersion
        ) {
            throw new OpfsRecordStoreError(
                'METADATA_CORRUPTED',
                'Metadata config does not match the requested storage namespace'
            )
        }
        if (!sameFields(config.indexedFields, normalized)) {
            throw new OpfsRecordStoreError(
                'CONFIG_MISMATCH',
                'indexedFields must match the existing namespace configuration'
            )
        }

        if (config.maxFiles !== this.options.maxFiles) {
            throw new OpfsRecordStoreError(
                'CONFIG_MISMATCH',
                'maxFiles must match the existing namespace configuration'
            )
        }
    }

    private get database(): IDBDatabase {
        if (!this.db) {
            throw new OpfsRecordStoreError(
                'CLOSED',
                'Metadata store is not open'
            )
        }

        return this.db
    }
}

function buildIndexEntries<M extends JsonObject>(
    id: string,
    metadata: M,
    indexedFields: readonly string[]
): MetaIndexRecord[] {
    const entries: MetaIndexRecord[] = []
    const record = metadata as Record<string, unknown>

    for (const name of indexedFields) {
        const value = record[name]

        if (value === undefined) continue

        if (!isIndexableValue(value)) {
            throw new OpfsRecordStoreError(
                'UNSUPPORTED_INDEX_VALUE',
                `Metadata field "${name}" is indexed and must be a string, finite number, boolean or null`,
                { field: name, id }
            )
        }

        const encoded = encodeIndexValue(value)

        entries.push({
            key: [name, encoded, id],
            name,
            value: encoded,
            id,
        })
    }

    return entries
}

function normalizeFields(fields: readonly string[]): string[] {
    return [...new Set(fields)].sort()
}

function sameFields(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false
    return a.every((value, index) => value === b[index])
}

/** Convert an internal record to the public metadata shape. */
export function toStoredMeta<M extends JsonObject>(
    record: MetaRecord<M>
): StoredMeta<M> {
    return {
        id: record.id,
        namespace: record.namespace,
        size: record.size,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        lastAccessedAt: record.lastAccessedAt,
        metadata: record.metadata,
    }
}
