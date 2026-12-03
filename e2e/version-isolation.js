import { createOpfsRecordStore } from '/dist/index.js'

export async function testVersionIsolation() {
    const namespace = `e2e-versions-${crypto.randomUUID()}/a.b`
    const encodedNamespace = encodeURIComponent(namespace).replace(/\./g, '%2E')
    const root = await navigator.storage.getDirectory()
    const library = await root.getDirectoryHandle('opfs-record-store', {
        create: true,
    })
    const directory = await library.getDirectoryHandle(encodedNamespace, {
        create: true,
    })

    // Both the original unversioned layout and a different schema's files
    // must survive opening/recovering/clearing the current namespace.
    const legacy = await directory.getDirectoryHandle('files', { create: true })
    await writeFixture(legacy, 'legacy.bin', 'legacy data')
    const version = await directory.getDirectoryHandle('v1', { create: true })
    const siblingSchema = await version.getDirectoryHandle('s1', {
        create: true,
    })
    const siblingFiles = await siblingSchema.getDirectoryHandle('files', {
        create: true,
    })
    await writeFixture(siblingFiles, 'sibling.bin', 'other schema')

    // A minimal legacy metadata fixture detects reuse of the old database.
    const legacyDb = await new Promise((resolve, reject) => {
        const request = indexedDB.open(
            `opfs-record-store:${encodedNamespace}:v1:s1`,
            1
        )
        request.onupgradeneeded = () =>
            request.result.createObjectStore('files', { keyPath: 'id' })
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
        const tx = legacyDb.transaction('files', 'readwrite')
        tx.objectStore('files').put({ id: 'legacy', file: 'legacy.bin' })
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
    })

    const versions = [1, 2, '../2']
    const stores = []
    const open = storageVersion =>
        createOpfsRecordStore({
            namespace,
            storageVersion,
            indexedFields: ['dataImageId'],
        })
    const check = async (storage, expected) => {
        const result = await storage.read('same-id', 'text')
        if (
            result?.data !== expected ||
            result.meta.metadata.dataImageId !== expected
        ) {
            throw new Error(`version isolation failed: expected ${expected}`)
        }
    }

    try {
        for (const storageVersion of versions) {
            const storage = open(storageVersion)
            stores.push(storage)
            if (
                (await storage.stats()).count !== 0 ||
                (await storage.has('same-id'))
            ) {
                throw new Error('new version is not empty')
            }
            const value = String(storageVersion)
            await storage.write('same-id', value, { dataImageId: value })
            for (let i = 0; i < stores.length; i++)
                await check(stores[i], String(versions[i]))
        }

        // Recovery on reopening each version must preserve all versions.
        for (let i = 0; i < stores.length; i++) {
            await stores[i].close()
            stores[i] = open(versions[i])
            for (let j = 0; j < stores.length; j++)
                await check(stores[j], String(versions[j]))
        }

        await stores[0].clear()
        if (await stores[0].has('same-id'))
            throw new Error('clear did not clear its version')
        await check(stores[1], '2')
        await check(stores[2], '../2')
        await stores[0].write('same-id', 'new v1', { dataImageId: 'new v1' })
        await stores[1].clear()
        await check(stores[0], 'new v1')
        await check(stores[2], '../2')
        await stores[0].clear()
        await stores[2].clear()

        const legacyFile = await legacy.getFileHandle('legacy.bin')
        const siblingFile = await siblingFiles.getFileHandle('sibling.bin')
        if (
            (await (await legacyFile.getFile()).text()) !== 'legacy data' ||
            (await (await siblingFile.getFile()).text()) !== 'other schema'
        ) {
            throw new Error('another layout or schema was changed')
        }
        const oldRecord = await new Promise((resolve, reject) => {
            const request = legacyDb
                .transaction('files')
                .objectStore('files')
                .get('legacy')
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
        })
        if (oldRecord?.file !== 'legacy.bin')
            throw new Error('legacy metadata was changed')
    } finally {
        legacyDb.close()
        await Promise.all(stores.map(storage => storage.close()))
    }
}

async function writeFixture(directory, name, text) {
    const file = await directory.getFileHandle(name, { create: true })
    const writer = await file.createWritable()
    await writer.write(text)
    await writer.close()
}
