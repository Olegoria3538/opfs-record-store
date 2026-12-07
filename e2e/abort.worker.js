import { createOpfsRecordStoreWorker } from '/dist/worker/index.js'

let checkpoint
const open = FileSystemFileHandle.prototype.createSyncAccessHandle
FileSystemFileHandle.prototype.createSyncAccessHandle = async function (
    ...args
) {
    const handle = await open.apply(this, args)
    for (const method of ['read', 'write']) {
        const original = handle[method]
        handle[method] = function (...args) {
            const result = original.apply(this, args)
            if (checkpoint?.method === method) {
                const { gate } = checkpoint
                checkpoint = undefined
                self.postMessage({ type: 'io-checkpoint' })
                // Queue abort before the next real yield, without racing disk speed.
                if (Atomics.wait(gate, 0, 0, 5_000) === 'timed-out') {
                    throw new Error('Abort checkpoint timed out')
                }
            }
            return result
        }
    }
    return handle
}

createOpfsRecordStoreWorker({
    extensions: {
        armAbort(_ctx, method, buffer) {
            checkpoint = { method, gate: new Int32Array(buffer) }
        },
    },
})
