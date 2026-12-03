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
    await testBlockedDestroy()
}

async function testBlockedDestroy() {
    const namespace = `e2e-blocked-destroy-${crypto.randomUUID()}`
    const options = { namespace, storageVersion: 1, indexedFields: [] }
    const storage = createOpfsRecordStore(options)
    let blocker
    let deletion
    try {
        await storage.write('a', 'original', {})
        const database = (await indexedDB.databases()).find(db =>
            db.name.startsWith(`opfs-record-store:${namespace}:`)
        )
        blocker = await new Promise((resolve, reject) => {
            const request = indexedDB.open(database.name)
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
        })
        const requested = new Promise(resolve => {
            blocker.onversionchange = resolve
        })
        let settled = false
        deletion = storage.destroy().then(
            () => {
                settled = true
                return { ok: true }
            },
            error => {
                settled = true
                return { ok: false, error }
            }
        )
        await requested
        // Allow the worker to receive blocked and deliver any premature reply.
        await new Promise(resolve => setTimeout(resolve, 50))
        if (settled)
            throw new Error(
                'destroy settled while IndexedDB deletion was blocked'
            )
        await navigator.locks.request(
            `${database.name}:namespace`,
            { ifAvailable: true },
            lock => {
                if (lock)
                    throw new Error(
                        'destroy released the namespace before deletion finished'
                    )
            }
        )
        blocker.close()
        const result = await deletion
        if (!result.ok) throw result.error
        const reopened = createOpfsRecordStore(options)
        try {
            if ((await reopened.stats()).count !== 0)
                throw new Error('destroy did not delete the database')
            await reopened.destroy()
        } finally {
            await reopened.close()
        }
    } finally {
        blocker?.close()
        await deletion
        await storage.close()
    }
}
