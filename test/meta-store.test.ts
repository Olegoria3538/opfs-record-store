import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { MetaStore } from '../src/storage/meta-store.js'
import { SCHEMA_VERSION } from '../src/constants.js'

type Meta = { group: string; tag: string }
const stores: MetaStore<Meta>[] = []

afterEach(() => {
    for (const store of stores.splice(0)) store.close()
})

function makeStore(
    dbName: string,
    indexedFields: Array<keyof Meta>,
    maxFiles = Infinity
) {
    const store = new MetaStore<Meta>({
        dbName,
        namespace: dbName,
        storageVersion: '1',
        schemaVersion: SCHEMA_VERSION,
        indexedFields,
        maxFiles,
    })
    stores.push(store)
    return store
}

describe('metadata namespace configuration', () => {
    it('rejects different indexedFields instead of rebuilding', async () => {
        const name = crypto.randomUUID()
        const original = makeStore(name, ['group'])
        await original.open()
        await original.putReady({
            id: 'a',
            namespace: name,
            file: 'a.1.bin',
            size: 2,
            now: 1,
            metadata: { group: 'old', tag: 'keep' },
        })
        original.close()

        const reopened = makeStore(name, ['tag'])
        await expect(reopened.open()).rejects.toMatchObject({
            code: 'CONFIG_MISMATCH',
        })

        const restored = makeStore(name, ['group'])
        await restored.open()
        expect(
            (await restored.deleteByIndex('group', 'old')).map(
                record => record.id
            )
        ).toEqual(['a'])
    })

    it('rejects different maxFiles', async () => {
        const name = crypto.randomUUID()
        const original = makeStore(name, ['group'], 2)
        await original.open()
        original.close()

        const reopened = makeStore(name, ['group'], 3)
        await expect(reopened.open()).rejects.toMatchObject({
            code: 'CONFIG_MISMATCH',
        })
    })
})
