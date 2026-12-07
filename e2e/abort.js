import { createOpfsRecordStore } from '/dist/index.js'

export async function testAbort() {
    await testWaitingLock()
    if (!crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
        return { waitingLock: true, io: 'SAB unavailable' }
    }

    let active
    const storage = createOpfsRecordStore({
        namespace: `e2e-abort-io-${crypto.randomUUID()}`,
        storageVersion: 1,
        indexedFields: [],
        workerFactory() {
            const worker = new Worker(
                new URL('./abort.worker.js', import.meta.url),
                {
                    type: 'module',
                }
            )
            worker.addEventListener('message', ({ data }) => {
                if (data.type !== 'io-checkpoint' || !active) return
                active.controller.abort()
                Atomics.store(active.gate, 0, 1)
                Atomics.notify(active.gate, 0)
            })
            return worker
        },
    })

    async function cancelDuringIO(method, operation) {
        const gate = new Int32Array(new SharedArrayBuffer(4))
        const controller = new AbortController()
        active = { gate, controller }
        try {
            await storage.call('armAbort', method, gate.buffer)
            await expectAborted(operation(controller.signal))
        } finally {
            active = undefined
        }
    }

    try {
        const size = 32 * 1024 * 1024
        const source = new Uint8Array(size).fill(7)
        await storage.write('record', source.buffer, { revision: 1 })
        const target = new SharedArrayBuffer(size)
        await cancelDuringIO('read', signal =>
            storage.read('record', target, { signal })
        )
        const bytes = new Uint8Array(target)
        if (bytes[0] !== 7 || bytes[size - 1] !== 0) {
            throw new Error('Read was not aborted during file I/O')
        }
        const snapshot = bytes.slice()
        await storage.stats()
        if (!bytes.every((value, index) => value === snapshot[index])) {
            throw new Error('Worker changed the SAB after rejecting the read')
        }

        source.fill(9)
        await cancelDuringIO('write', signal =>
            storage.write('record', source.buffer, { revision: 2 }, { signal })
        )
        const original = await storage.read('record', 'arraybuffer')
        if (
            original?.meta.metadata.revision !== 1 ||
            !new Uint8Array(original.data).every(value => value === 7) ||
            (await storage.stats()).count !== 1
        ) {
            throw new Error('Aborted overwrite changed the existing record')
        }
    } finally {
        await storage.destroy()
    }
    return { waitingLock: true, io: true }
}

async function testWaitingLock() {
    const namespace = `e2e-abort-lock-${crypto.randomUUID()}`
    const storage = createOpfsRecordStore({
        namespace,
        storageVersion: 1,
        indexedFields: [],
    })
    let release
    let blocker
    try {
        await storage.write('record', 'original', {})
        const database = (await indexedDB.databases()).find(db =>
            db.name.startsWith(`opfs-record-store:${namespace}:`)
        )
        const lockName = `${database.name}:namespace`
        let acquired
        const ready = new Promise(resolve => {
            acquired = resolve
        })
        blocker = navigator.locks.request(lockName, async () => {
            acquired()
            await new Promise(resolve => {
                release = resolve
            })
        })
        await ready
        const controller = new AbortController()
        const read = storage.read('record', 'text', {
            signal: controller.signal,
        })
        void read.catch(() => undefined)
        // Observe the actual lock request before cancelling it.
        const deadline = performance.now() + 5_000
        while (
            !(await navigator.locks.query()).pending.some(
                lock => lock.name === lockName
            )
        ) {
            if (performance.now() > deadline) {
                throw new Error('Namespace lock request did not arrive')
            }
            await new Promise(resolve => setTimeout(resolve, 0))
        }
        controller.abort()
        await expectAborted(read)
        if (
            (await navigator.locks.query()).pending.some(
                lock => lock.name === lockName
            )
        ) {
            throw new Error('Aborted lock request is still queued')
        }
    } finally {
        release?.()
        await blocker
        await storage.destroy()
    }
}

async function expectAborted(operation) {
    const outcome = await withDeadline(
        operation.then(
            () => 'resolved',
            error => error.code
        )
    )
    if (outcome !== 'ABORTED')
        throw new Error(`Expected ABORTED, got ${outcome}`)
}

async function withDeadline(operation) {
    let timer
    try {
        return await Promise.race([
            operation,
            new Promise((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error('Abort test timed out')),
                    5_000
                )
            }),
        ])
    } finally {
        clearTimeout(timer)
    }
}
