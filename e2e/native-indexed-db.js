import { createOpfsRecordStore } from '/dist/index.js'

export async function testNativeIndexedDB() {
    const namespace = `e2e-indexed-db-${crypto.randomUUID()}`
    const open = indexedFields =>
        createOpfsRecordStore({
            namespace,
            storageVersion: 1,
            indexedFields,
        })

    let storage = open(['dataImageId'])
    try {
        await storage.write('a', 'first', {
            dataImageId: 'original',
            tag: 'match',
        })
        await storage.write('b', 'second', {
            dataImageId: 'original',
            tag: 'match',
        })
        await storage.write('c', 'third', { dataImageId: 'keep' })
        await storage.close()

        // A namespace has one fixed index configuration.
        storage = open(['tag'])
        let mismatch
        try {
            await storage.stats()
        } catch (error) {
            mismatch = error
        }
        if (mismatch?.code !== 'CONFIG_MISMATCH') {
            throw new Error('different indexedFields were accepted')
        }
        await storage.close()

        storage = open(['dataImageId'])
        const deleted = await storage.invalidate('dataImageId', 'original')
        if (deleted.sort().join(',') !== 'a,b') {
            throw new Error('native IndexedDB index lookup lost entries')
        }
        const stats = await storage.stats()
        if (
            stats.count !== 1 ||
            stats.bytes !== 5 ||
            (await storage.read('c', 'text'))?.data !== 'third'
        ) {
            throw new Error(
                'metadata transaction produced inconsistent records'
            )
        }
        await storage.clear()
    } finally {
        await storage.close()
    }
}
