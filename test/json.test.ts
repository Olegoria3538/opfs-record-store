import { describe, expect, it } from 'vitest'
import { cloneJsonObject } from '../src/utils/json.js'

describe('flat JSON metadata', () => {
    it('accepts primitives and arrays of primitives', () => {
        const source = {
            text: 'value',
            count: 1,
            enabled: true,
            empty: null,
            tags: ['a', 'b'],
            values: [1, true, null],
        }

        expect(cloneJsonObject(source)).toEqual(source)
    })

    it('returns a detached copy', () => {
        const tags = ['a']
        const clone = cloneJsonObject({ tags })

        tags.push('b')
        expect(clone.tags).toEqual(['a'])
    })

    it('rejects nested objects and arrays', () => {
        expect(() =>
            cloneJsonObject({ nested: { value: 1 } } as never)
        ).toThrow(/primitive/)
        expect(() => cloneJsonObject({ nested: [[1]] } as never)).toThrow(
            /primitive/
        )
    })

    it('rejects undefined and non-finite numbers', () => {
        expect(() => cloneJsonObject({ value: undefined } as never)).toThrow(
            /primitive/
        )
        expect(() => cloneJsonObject({ value: Number.NaN })).toThrow(/finite/)
        expect(() =>
            cloneJsonObject({ values: [Number.POSITIVE_INFINITY] })
        ).toThrow(/finite/)
    })

    it('rejects non-plain objects and top-level arrays', () => {
        expect(() => cloneJsonObject({ value: new Date() } as never)).toThrow(
            /primitive/
        )
        expect(() => cloneJsonObject([1] as never)).toThrow(/plain/)
    })
})
