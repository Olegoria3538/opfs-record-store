import { describe, expect, it } from 'vitest'
import { buildDbName } from '../src/storage/core.js'
import {
    encodeIndexValue,
    isIndexableValue,
} from '../src/storage/index-encoding.js'

describe('isIndexableValue', () => {
    it('accepts primitive values', () => {
        expect(isIndexableValue('x')).toBe(true)
        expect(isIndexableValue(1)).toBe(true)
        expect(isIndexableValue(true)).toBe(true)
        expect(isIndexableValue(null)).toBe(true)
        expect(isIndexableValue({})).toBe(false)
        expect(isIndexableValue([])).toBe(false)
        expect(isIndexableValue(Number.NaN)).toBe(false)
    })
})

describe('encodeIndexValue', () => {
    it('encodes primitive types without collisions', () => {
        expect(encodeIndexValue('1')).toBe('s:1')
        expect(encodeIndexValue(1)).toBe('n:1')
        expect(encodeIndexValue(true)).toBe('b:1')
        expect(encodeIndexValue(false)).toBe('b:0')
        expect(encodeIndexValue(null)).toBe('null:')
    })

    it('rejects non-finite numbers', () => {
        expect(() => encodeIndexValue(Number.NaN)).toThrow(/finite/)
        expect(() => encodeIndexValue(Number.POSITIVE_INFINITY)).toThrow(
            /finite/
        )
    })
})

describe('buildDbName', () => {
    it('includes namespace, storage version and schema version', () => {
        expect(buildDbName('editor-images', '3')).toBe(
            'opfs-record-store:editor-images:v3:s4'
        )
    })

    it('encodes path-like namespaces', () => {
        expect(buildDbName('a.b/c', '2026-12-01')).toBe(
            'opfs-record-store:a%2Eb%2Fc:v2026-12-01:s4'
        )
    })
})
