import { describe, expect, it } from 'vitest'
import { assertFlatMetadata } from '../src/utils/json.js'

describe('flat JSON metadata', () => {
    it('accepts primitives and arrays of primitives', () => {
        expect(() =>
            assertFlatMetadata({
                text: 'value',
                count: 1,
                enabled: true,
                empty: null,
                tags: ['a', 'b'],
                values: [1, true, null],
            })
        ).not.toThrow()
    })

    it('rejects nested objects and arrays', () => {
        expect(() =>
            assertFlatMetadata({ nested: { value: 1 } } as never)
        ).toThrow(/primitive/)
        expect(() => assertFlatMetadata({ nested: [[1]] } as never)).toThrow(
            /primitive/
        )
    })

    it('rejects undefined and non-finite numbers', () => {
        expect(() => assertFlatMetadata({ value: undefined } as never)).toThrow(
            /primitive/
        )
        expect(() => assertFlatMetadata({ value: Number.NaN })).toThrow(
            /finite/
        )
        expect(() =>
            assertFlatMetadata({ values: [Number.POSITIVE_INFINITY] })
        ).toThrow(/finite/)
    })

    it('rejects non-plain objects and top-level arrays', () => {
        expect(() =>
            assertFlatMetadata({ value: new Date() } as never)
        ).toThrow(/primitive/)
        expect(() => assertFlatMetadata([1] as never)).toThrow(/plain/)
    })
})
