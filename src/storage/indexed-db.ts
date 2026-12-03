import { OpfsRecordStoreError } from '../errors.js'

/** Await a request; writes still need their transaction to complete. */
export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const cleanup = () => {
            request.removeEventListener('success', success)
            request.removeEventListener('error', error)
        }
        const success = () => {
            cleanup()
            resolve(request.result)
        }
        const error = () => {
            cleanup()
            reject(request.error)
        }
        request.addEventListener('success', success)
        request.addEventListener('error', error)
    })
}

/** Open an IndexedDB database and run the upgrade callback if needed. */
export function openDatabase(
    name: string,
    version: number,
    upgrade: (database: IDBDatabase) => void
): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(name, version)
        let upgradeFailed = false
        let upgradeError: unknown
        request.onupgradeneeded = () => {
            try {
                upgrade(request.result)
            } catch (error) {
                upgradeFailed = true
                upgradeError = error
                request.transaction!.abort()
            }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () =>
            reject(upgradeFailed ? upgradeError : request.error)
    })
}

/** Delete an IndexedDB database; rejects if another connection blocks it. */
export function deleteDatabase(name: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name)

        request.onsuccess = () => resolve()
        request.onerror = () => reject(request.error)
        request.onblocked = () =>
            reject(
                new OpfsRecordStoreError(
                    'STORAGE_IN_USE',
                    'IndexedDB is still open in another tab or worker'
                )
            )
    })
}

/** Only await IndexedDB requests inside work: unrelated async work can let the
 * transaction auto-commit. Resolve only after commit; abort on callback errors.
 */
export async function runTransaction<T>(
    database: IDBDatabase,
    stores: string | string[],
    mode: IDBTransactionMode,
    work: (transaction: IDBTransaction) => T | Promise<T>
): Promise<T> {
    const tx = database.transaction(stores, mode)
    const completed = new Promise<void>((resolve, reject) => {
        tx.addEventListener('complete', () => resolve(), { once: true })
        tx.addEventListener(
            'abort',
            () =>
                reject(
                    tx.error ??
                        new DOMException(
                            'IndexedDB transaction aborted',
                            'AbortError'
                        )
                ),
            { once: true }
        )
    })
    // An abort may occur before work settles. Observe it immediately, but keep
    // the original promise so that awaiting completion still rejects.
    void completed.catch(() => undefined)

    try {
        const result = await work(tx)
        await completed
        return result
    } catch (error) {
        try {
            tx.abort()
        } catch {
            // It may already have completed or aborted.
        }
        await completed.catch(() => undefined)
        throw error
    }
}
