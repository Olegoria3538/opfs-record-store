import { describe, expect, expectTypeOf, it } from 'vitest'
import {
    createOpfsRecordStore,
    OpfsRecordStore,
    type RecordStoreWithExt,
} from '../src/client.js'

type Meta = {
    group: string
    tag: string
}

describe('indexed field types', () => {
    it('narrows invalidate() to configured indexed fields', () => {
        if (false) {
            const storage = createOpfsRecordStore<Meta, 'group'>({
                namespace: 'typed',
                storageVersion: 1,
                indexedFields: ['group'],
            })

            storage.invalidate('group', 'x')

            // @ts-expect-error tag is not indexed
            storage.invalidate('tag', 'x')

            // @ts-expect-error group is a string
            storage.invalidate('group', 1)

            createOpfsRecordStore<Meta, 'group'>({
                namespace: 'typed',
                storageVersion: 1,
                // @ts-expect-error tag is not an allowed index key
                indexedFields: ['tag'],
            })

            // @ts-expect-error index keys must exist in metadata
            createOpfsRecordStore<Meta, 'missing'>({
                namespace: 'typed',
                storageVersion: 1,
                indexedFields: ['missing'],
            })

            // @ts-expect-error options are required; the curried form is removed
            createOpfsRecordStore<Meta>()
        }

        expect(true).toBe(true)
    })

    it('infers index keys without explicit generics and defaults to metadata keys with M alone', () => {
        if (false) {
            const inferred = createOpfsRecordStore({
                namespace: 'inferred',
                storageVersion: 1,
                indexedFields: ['group'],
            })
            inferred.invalidate('group', 'x')
            // @ts-expect-error only group was inferred
            inferred.invalidate('tag', 'x')

            const broad = createOpfsRecordStore<Meta>({
                namespace: 'broad',
                storageVersion: 1,
                indexedFields: ['group'],
            })
            broad.invalidate('tag', 'x')
            // @ts-expect-error metadata value types are still checked
            broad.invalidate('tag', 1)
        }
        expect(true).toBe(true)
    })

    it('accepts extensions as the third generic in both factories and the store type', () => {
        if (false) {
            type Ext = { count(id: string): number }
            const options = {
                namespace: 'extended',
                storageVersion: 1,
                indexedFields: ['group'] as const,
            }
            const storage = createOpfsRecordStore<Meta, 'group', Ext>(options)
            const other = OpfsRecordStore.create<Meta, 'group', Ext>(options)
            expectTypeOf(storage).toEqualTypeOf<
                RecordStoreWithExt<Meta, 'group', Ext>
            >()
            expectTypeOf(other).toEqualTypeOf<typeof storage>()
            expectTypeOf(storage.count('a')).toEqualTypeOf<Promise<number>>()
            // @ts-expect-error extension argument must be a string
            storage.count(1)
            // @ts-expect-error static factory also restricts index keys
            other.invalidate('tag', 'x')
        }
        expect(true).toBe(true)
    })
})
