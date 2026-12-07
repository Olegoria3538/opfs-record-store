import { OpfsRecordStoreError } from '../errors.js'

export function namespaceLockName(dbName: string): string {
    return `${dbName}:namespace`
}

export function clientLockName(dbName: string): string {
    return `${dbName}:client`
}

/** Run work under the exclusive namespace lock. */
export async function withNamespaceLock<T>(
    dbName: string,
    work: () => T | Promise<T>,
    signal?: AbortSignal
): Promise<T> {
    return getLocks().request(
        namespaceLockName(dbName),
        { mode: 'exclusive', signal },
        () => work()
    )
}

/**
 * Shared lock held for the lifetime of a worker. It lets destroy() verify that
 * this is the only live library connection before deleting the database.
 */
export async function acquireClientLock(
    dbName: string
): Promise<() => Promise<void>> {
    let releaseLock!: () => void
    let acquired!: () => void
    const isAcquired = new Promise<void>(resolve => {
        acquired = resolve
    })

    const request = getLocks().request(
        clientLockName(dbName),
        { mode: 'shared' },
        async () => {
            acquired()
            await new Promise<void>(resolve => {
                releaseLock = resolve
            })
        }
    )

    await Promise.race([isAcquired, request])

    let released = false

    return async () => {
        if (released) return
        released = true
        releaseLock()
        await request.catch(() => undefined)
    }
}

/** Count live workers holding the namespace client lock. */
export async function countClients(dbName: string): Promise<number> {
    const locks = getLocks()

    if (typeof locks.query !== 'function') {
        throw new OpfsRecordStoreError(
            'LOCKS_UNAVAILABLE',
            'Web Locks query() is required for destroy()'
        )
    }

    const snapshot = await locks.query()
    const name = clientLockName(dbName)
    return (snapshot.held ?? []).filter(lock => lock.name === name).length
}

function getLocks(): LockManager {
    if (!navigator.locks || typeof navigator.locks.request !== 'function') {
        throw new OpfsRecordStoreError(
            'LOCKS_UNAVAILABLE',
            'Web Locks API is required for safe multi-tab storage access'
        )
    }

    return navigator.locks
}
