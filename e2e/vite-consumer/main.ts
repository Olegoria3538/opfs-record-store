import {
    createOpfsRecordStore,
    type JsonObject,
    type OpfsRecordStoreOptions,
} from 'opfs-record-store'
import type { Extensions, Meta } from './custom.worker'

async function run() {
    if (!new URLSearchParams(location.search).has('custom-only')) {
        const storage = createOpfsRecordStore<Meta, 'group'>({
            namespace: `vite-default-${crypto.randomUUID()}`,
            storageVersion: 1,
            indexedFields: ['group'],
        })
        try {
            await storage.write('a', 'default worker', { group: 'test' })
            if ((await storage.read('a', 'text'))?.data !== 'default worker') {
                throw new Error('default worker returned incorrect bytes')
            }
            const copy = await storage.read('a', 'blob-copy')
            const blob: Blob = copy!.data
            await storage.clear()
            if ((await blob.text()) !== 'default worker') {
                throw new Error('blob-copy depends on a deleted OPFS file')
            }
        } finally {
            await storage.close()
        }
    }

    const customNamespace = `vite-custom-${crypto.randomUUID()}`
    const custom = createOpfsRecordStore<Meta, 'group', Extensions>({
        namespace: customNamespace,
        storageVersion: 1,
        indexedFields: ['group'],
        workerFactory: () =>
            new Worker(new URL('./custom.worker.ts', import.meta.url), {
                type: 'module',
            }),
    })
    const peer = createOpfsRecordStore<Meta, 'group', Extensions>({
        namespace: customNamespace,
        storageVersion: 1,
        indexedFields: ['group'],
        workerFactory: () =>
            new Worker(new URL('./custom.worker.ts', import.meta.url), {
                type: 'module',
            }),
    })
    try {
        await custom.write('a', new Uint8Array([42, 7]).buffer, {
            group: 'test',
        })
        if ((await peer.firstByte('a')) !== 42) {
            throw new Error('custom worker returned incorrect bytes')
        }
        await custom.clear()
    } finally {
        await custom.close()
        await peer.close()
    }
}

run().then(
    () => {
        document.body.dataset.result = 'ok'
        document.body.textContent = 'Default and custom dedicated workers OK'
    },
    error => {
        document.body.dataset.result = 'error'
        document.body.textContent = error?.stack ?? String(error)
    }
)

// Used by the browser runner to exercise the installed package across tabs.
Object.assign(window, {
    openStorage: (options: OpfsRecordStoreOptions<JsonObject>) =>
        createOpfsRecordStore({
            ...options,
            ...(location.search.includes('custom')
                ? {
                      workerFactory: () =>
                          new Worker(
                              new URL('./custom.worker.ts', import.meta.url),
                              { type: 'module' }
                          ),
                  }
                : {}),
        }),
})
