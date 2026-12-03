import { afterEach, expect, it, vi } from 'vitest'
import {
    acquireClientLock,
    countClients,
    namespaceLockName,
    withNamespaceLock,
} from '../src/worker/namespace-lock.js'

afterEach(() => vi.unstubAllGlobals())

function stubLocks() {
    const held = new Map<string, number>()

    vi.stubGlobal('navigator', {
        locks: {
            async request(
                name: string,
                options: { mode?: 'shared' | 'exclusive' } | undefined,
                callback: (lock: object | null) => Promise<unknown>
            ) {
                const mode = options?.mode ?? 'exclusive'

                if (mode === 'exclusive' && held.has(name)) {
                    return callback(null)
                }

                held.set(name, (held.get(name) ?? 0) + 1)
                try {
                    return await callback({})
                } finally {
                    const next = (held.get(name) ?? 1) - 1
                    if (next === 0) held.delete(name)
                    else held.set(name, next)
                }
            },
            async query() {
                return {
                    held: [...held].flatMap(([name, count]) =>
                        Array.from({ length: count }, () => ({ name }))
                    ),
                    pending: [],
                }
            },
        },
    })

    return held
}

it('holds one namespace lock for the whole operation', async () => {
    const held = stubLocks()

    await withNamespaceLock('db', async () => {
        expect(held.get(namespaceLockName('db'))).toBe(1)
    })

    expect(held.size).toBe(0)
})

it('counts live clients through shared locks', async () => {
    stubLocks()
    const first = await acquireClientLock('db')
    const second = await acquireClientLock('db')

    await expect(countClients('db')).resolves.toBe(2)

    await first()
    await expect(countClients('db')).resolves.toBe(1)

    await second()
    await expect(countClients('db')).resolves.toBe(0)
})

it('fails explicitly without Web Locks', async () => {
    vi.stubGlobal('navigator', {})

    await expect(
        withNamespaceLock('db', async () => undefined)
    ).rejects.toMatchObject({ code: 'LOCKS_UNAVAILABLE' })
})

it('requires query() to count clients', async () => {
    vi.stubGlobal('navigator', {
        locks: {
            async request() {
                return undefined
            },
        },
    })

    await expect(countClients('db')).rejects.toMatchObject({
        code: 'LOCKS_UNAVAILABLE',
    })
})
