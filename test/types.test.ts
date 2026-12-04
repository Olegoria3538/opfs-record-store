import { describe, expect, it } from 'vitest'
import { createOpfsRecordStore } from '../src/client.js'

type Meta = {
    group: string
    tag: string
}

describe('indexed field types', () => {
    it('narrows invalidate() to configured indexed fields', () => {
        if (false) {
            const storage = createOpfsRecordStore<Meta>()({
                namespace: 'typed',
                storageVersion: 1,
                indexedFields: ['group'],
            })

            storage.invalidate('group', 'x')

            // @ts-expect-error tag is not indexed
            storage.invalidate('tag', 'x')

            // @ts-expect-error group is a string
            storage.invalidate('group', 1)
        }

        expect(true).toBe(true)
    })
})
