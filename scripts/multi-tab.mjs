import assert from 'node:assert/strict'

export async function testMultipleTabs(
    browser,
    url,
    { sab = false, context } = {}
) {
    // Playwright needs pages from one BrowserContext to share origin storage;
    // Puppeteer's browser.newPage() already uses its default context.
    const pages = context
        ? await Promise.all([
              context.newPage(),
              context.newPage(),
              context.newPage(),
          ])
        : await Promise.all([
              browser.newPage(),
              browser.newPage(),
              browser.newPage(),
          ])
    const options = {
        namespace: `tabs-${crypto.randomUUID()}`,
        storageVersion: 1,
        indexedFields: ['group'],
        maxFiles: 50,
    }
    async function open(page) {
        await page.goto(url, { waitUntil: 'load' })
        await page.waitForFunction(
            () => typeof window.openStorage === 'function'
        )
        await page.evaluate(async options => {
            window.storage = window.openStorage(options)
            await window.storage.stats()
        }, options)
    }
    try {
        await open(pages[0])
        // Joining a namespace during a large write must not run recovery over
        // the first client's uncommitted file.
        const largeWrite = pages[0].evaluate(async () => {
            const bytes = new Uint8Array(64 * 1024 * 1024)
            bytes[0] = 17
            bytes[bytes.length - 1] = 29
            await window.storage.write(
                'large',
                bytes.buffer,
                { group: 'large' },
                { transfer: true }
            )
            if (bytes.byteLength !== 0)
                throw new Error('transfer did not detach buffer')
        })
        await Promise.all([largeWrite, open(pages[1]), open(pages[2])])
        await Promise.all(
            pages.map(page =>
                page.evaluate(async () => {
                    const record = await window.storage.read(
                        'large',
                        'arraybuffer'
                    )
                    const bytes = new Uint8Array(record.data)
                    if (
                        bytes.length !== 64 * 1024 * 1024 ||
                        bytes[0] !== 17 ||
                        bytes[bytes.length - 1] !== 29
                    ) {
                        throw new Error('cross-tab large read lost bytes')
                    }
                })
            )
        )
        // Every tab starts with the same RPC IDs; replies must reach their own port.
        await Promise.all(
            pages.map((page, tab) =>
                page.evaluate(async tab => {
                    await Promise.all(
                        Array.from({ length: 10 }, (_, i) =>
                            window.storage.write(`${tab}-${i}`, `${tab}-${i}`, {
                                group: 'records',
                            })
                        )
                    )
                    for (let i = 0; i < 10; i++) {
                        const read = await window.storage.read(
                            `${tab}-${i}`,
                            'text'
                        )
                        if (read?.data !== `${tab}-${i}`)
                            throw new Error('cross-tab distinct ID corruption')
                    }
                    for (let i = 0; i < 5; i++) {
                        const value = `${tab}-${i}`
                        await window.storage.write('same-id', value, {
                            group: value,
                        })
                        const record = await window.storage.read(
                            'same-id',
                            'text'
                        )
                        if (record.data !== record.meta.metadata.group)
                            throw new Error('bytes and metadata disagree')
                    }
                }, tab)
            )
        )
        assert.equal(
            await pages[0].evaluate(
                async () => (await window.storage.stats()).count
            ),
            32
        )
        assert.equal(
            await pages[1].evaluate(
                async () =>
                    (await window.storage.invalidate('group', 'records')).length
            ),
            30
        )
        assert.equal(
            await pages[2].evaluate(
                async () => (await window.storage.stats()).count
            ),
            2
        )

        const mismatch = await pages[1].evaluate(async options => {
            const conflicting = window.openStorage({ ...options, maxFiles: 3 })
            try {
                await conflicting.stats()
                return 'accepted'
            } catch (error) {
                return error.code
            } finally {
                await conflicting.close()
            }
        }, options)
        assert.equal(mismatch, 'CONFIG_MISMATCH')
        if (sab) {
            await pages[0].evaluate(async () => {
                const shared = new SharedArrayBuffer(4)
                new Uint8Array(shared).set([1, 2, 3, 4])
                await window.storage.write('shared', shared, {
                    group: 'shared',
                })
                const target = new SharedArrayBuffer(6)
                new Uint8Array(target).fill(9)
                const result = await window.storage.read('shared', target)
                if (
                    result.data !== target ||
                    [...new Uint8Array(target)].join() !== '1,2,3,4,9,9'
                ) {
                    throw new Error('shared target copy failed')
                }
                try {
                    await window.storage.read(
                        'shared',
                        new SharedArrayBuffer(1)
                    )
                    throw new Error('small target accepted')
                } catch (error) {
                    if (error.code !== 'BUFFER_TOO_SMALL') throw error
                }
                await window.storage.delete('shared')

                const large = new SharedArrayBuffer(64 * 1024 * 1024)
                const largeBytes = new Uint8Array(large)
                largeBytes[0] = 31
                largeBytes[largeBytes.length - 1] = 47
                await window.storage.write('large-shared', large, {
                    group: 'shared',
                })
                const largeTarget = new SharedArrayBuffer(large.byteLength)
                const largeResult = await window.storage.read(
                    'large-shared',
                    largeTarget
                )
                const readBytes = new Uint8Array(largeTarget)
                if (
                    largeResult.data !== largeTarget ||
                    readBytes[0] !== 31 ||
                    readBytes[readBytes.length - 1] !== 47
                ) {
                    throw new Error('large SharedArrayBuffer round trip failed')
                }
                await window.storage.delete('large-shared')
            })
        }
        if (sab) {
            await pages[0].evaluate(async options => {
                const invalid = window.openStorage(options)
                await invalid.stats()
                const results = await Promise.allSettled([
                    invalid.call(
                        'unsupportedExtension',
                        new SharedArrayBuffer(1)
                    ),
                    invalid.stats(),
                ])
                if (
                    results[0].status !== 'rejected' ||
                    results[0].reason.code !== 'METHOD_NOT_FOUND' ||
                    results[1].status !== 'fulfilled'
                ) {
                    throw new Error(
                        'unknown extension did not reject independently'
                    )
                }
                await invalid.close()
            }, options)
        }
        await pages[0].evaluate(() => window.storage.close())
        assert.equal(
            await pages[1].evaluate(() => window.storage.has('large')),
            true
        )
        await pages[1].close() // Closing a tab must leave the remaining tab functional.
        assert.equal(
            await pages[2].evaluate(() => window.storage.has('large')),
            true
        )
        await open(pages[0])
        assert.equal(
            await pages[0].evaluate(() => window.storage.has('same-id')),
            true
        )
        await pages[0].evaluate(() => window.storage.close())
        await pages[2].evaluate(async () => {
            await window.storage.clear()
            await window.storage.close()
        })

        // A separate namespace checks LRU coordination without a config change.
        const lruOptions = {
            ...options,
            namespace: `lru-${crypto.randomUUID()}`,
            maxFiles: 2,
        }
        await pages[0].evaluate(async options => {
            window.storage = window.openStorage(options)
            await window.storage.write('a', 'a', { group: 'x' })
            await window.storage.write('b', 'b', { group: 'x' })
        }, lruOptions)
        await pages[2].evaluate(async options => {
            window.storage = window.openStorage(options)
            await window.storage.read('a', 'text')
            // A rejected SAB read must not touch b or alter shared LRU order.
            try {
                await window.storage.read(
                    'b',
                    crossOriginIsolated
                        ? new SharedArrayBuffer(0)
                        : 'sharedarraybuffer'
                )
                throw new Error('invalid SAB read succeeded')
            } catch (error) {
                if (
                    error.code !==
                    (crossOriginIsolated
                        ? 'BUFFER_TOO_SMALL'
                        : 'SAB_UNAVAILABLE')
                )
                    throw error
            }
            const result = await window.storage.write('c', 'c', { group: 'x' })
            if (result.evicted.join() !== 'b')
                throw new Error('LRU not shared across tabs')
        }, lruOptions)
        assert.equal(
            await pages[0].evaluate(() => window.storage.has('b')),
            false
        )
        await pages[0].evaluate(() => window.storage.close())
        await pages[2].evaluate(async () => {
            await window.storage.clear()
            await window.storage.close()
        })

        const destroyOptions = {
            namespace: `destroy-${crypto.randomUUID()}`,
            storageVersion: 1,
            indexedFields: ['group'],
            maxFiles: 2,
        }
        await pages[0].evaluate(async options => {
            window.storage = window.openStorage(options)
            await window.storage.write('a', 'a', { group: 'x' })
        }, destroyOptions)
        await pages[2].evaluate(async options => {
            window.storage = window.openStorage(options)
            await window.storage.stats()
        }, destroyOptions)
        assert.equal(
            await pages[0].evaluate(async () => {
                try {
                    await window.storage.destroy()
                    return 'accepted'
                } catch (error) {
                    return error.code
                }
            }),
            'STORAGE_IN_USE'
        )
        await pages[2].evaluate(() => window.storage.close())
        assert.equal(
            await pages[0].evaluate(async () => {
                await window.storage.destroy()
                try {
                    await window.storage.stats()
                    return 'accepted'
                } catch (error) {
                    return error.code
                }
            }),
            'CLOSED'
        )
        assert.equal(
            await pages[0].evaluate(async options => {
                window.storage = window.openStorage(options)
                const stats = await window.storage.stats()
                await window.storage.destroy()
                return stats.count
            }, destroyOptions),
            0
        )
        await testBlobCopies(pages[0], pages[2])
        console.log(
            'Multi-tab E2E OK: concurrent writes/reads, metadata, settings, destroy, shared LRU'
        )
    } finally {
        await Promise.all(
            pages.filter(page => !page.isClosed()).map(page => page.close())
        )
    }
}

// File-backed Blobs can become unreadable when their OPFS file disappears.
// Independent copies must remain readable after another tab removes that file.
async function testBlobCopies(reader, writer) {
    const options = {
        namespace: `blob-copy-${crypto.randomUUID()}`,
        storageVersion: 1,
        indexedFields: ['group'],
        maxFiles: 1,
    }
    await Promise.all(
        [reader, writer].map(page =>
            page.evaluate(async options => {
                window.storage = window.openStorage(options)
                await window.storage.stats()
            }, options)
        )
    )
    for (const action of [
        'overwrite',
        'delete',
        'invalidate',
        'evict',
        'clear',
    ]) {
        await reader.evaluate(async action => {
            await window.storage.write('a', `before-${action}`, {
                group: action,
            })
            window.blobCopy = await window.storage.read('a', 'blob-copy')
            if (
                !(window.blobCopy.data instanceof Blob) ||
                window.blobCopy.data.type !== ''
            ) {
                throw new Error('blob-copy returned an unexpected type')
            }
        }, action)
        await writer.evaluate(async action => {
            switch (action) {
                case 'overwrite':
                    await window.storage.write('a', 'replacement', {
                        group: 'new',
                    })
                    break
                case 'delete':
                    await window.storage.delete('a')
                    break
                case 'invalidate':
                    await window.storage.invalidate('group', action)
                    break
                case 'evict': {
                    const result = await window.storage.write(
                        'b',
                        'replacement',
                        { group: 'new' }
                    )
                    if (result.evicted.join() !== 'a')
                        throw new Error('snapshot source was not evicted')
                    break
                }
                case 'clear':
                    await window.storage.clear()
                    break
            }
        }, action)
        assert.deepEqual(
            await reader.evaluate(async () => ({
                text: await window.blobCopy.data.text(),
                group: window.blobCopy.meta.metadata.group,
            })),
            { text: `before-${action}`, group: action }
        )
    }
    await reader.evaluate(() => window.storage.close())
    await writer.evaluate(() => window.storage.destroy())
    assert.equal(
        await reader.evaluate(() => window.blobCopy.data.text()),
        'before-clear'
    )
    console.log(
        'Blob-copy E2E OK: snapshots survive cross-tab overwrite/delete/invalidate/LRU/clear/destroy'
    )
}
