import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import {
    openDatabase,
    requestResult,
    runTransaction,
} from '../src/storage/indexed-db.js'

const databases: IDBDatabase[] = []

afterEach(() => {
    for (const database of databases.splice(0)) database.close()
})

async function createDatabase() {
    const database = await openDatabase(crypto.randomUUID(), 1, db => {
        db.createObjectStore('records')
    })
    databases.push(database)
    return database
}

const read = (database: IDBDatabase, key: string) =>
    runTransaction(database, 'records', 'readonly', tx =>
        requestResult(tx.objectStore('records').get(key))
    )

describe('native IndexedDB transactions', () => {
    it('resolves only after the transaction completes', async () => {
        const database = await createDatabase()
        let committed = false
        const value = await runTransaction(
            database,
            'records',
            'readwrite',
            async tx => {
                tx.addEventListener('complete', () => {
                    committed = true
                })
                await requestResult(
                    tx.objectStore('records').put('value', 'key')
                )
                expect(committed).toBe(false)
                return 'result'
            }
        )
        expect(committed).toBe(true)
        expect(value).toBe('result')
        await expect(read(database, 'key')).resolves.toBe('value')
    })

    it('rejects an abort after the last request succeeds and rolls back', async () => {
        const database = await createDatabase()
        await expect(
            runTransaction(database, 'records', 'readwrite', async tx => {
                await requestResult(
                    tx.objectStore('records').put('value', 'key')
                )
                tx.abort()
                return 'not committed'
            })
        ).rejects.toMatchObject({ name: 'AbortError' })
        await expect(read(database, 'key')).resolves.toBeUndefined()
    })

    it('rolls back earlier writes when a callback throws', async () => {
        const database = await createDatabase()
        const failure = new Error('validation failed')
        await expect(
            runTransaction(database, 'records', 'readwrite', async tx => {
                await requestResult(
                    tx.objectStore('records').put('value', 'key')
                )
                throw failure
            })
        ).rejects.toBe(failure)
        await expect(read(database, 'key')).resolves.toBeUndefined()
    })

    it('propagates request errors and rolls back the transaction', async () => {
        const database = await createDatabase()
        await expect(
            runTransaction(database, 'records', 'readwrite', async tx => {
                const store = tx.objectStore('records')
                await requestResult(store.add('first', 'key'))
                await requestResult(store.add('duplicate', 'key'))
            })
        ).rejects.toMatchObject({ name: 'ConstraintError' })
        await expect(read(database, 'key')).resolves.toBeUndefined()
    })

    it('preserves the previous schema when upgrade throws', async () => {
        const database = await createDatabase()
        const name = database.name
        database.close()
        const failure = new Error('upgrade failed')
        await expect(
            openDatabase(name, 2, db => {
                db.createObjectStore('new-store')
                throw failure
            })
        ).rejects.toBe(failure)
        const reopened = await openDatabase(name, 1, () => {
            throw new Error('existing schema must not be recreated')
        })
        databases.push(reopened)
        expect(reopened.version).toBe(1)
        expect([...reopened.objectStoreNames]).toEqual(['records'])
    })
})
