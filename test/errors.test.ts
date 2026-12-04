import { describe, expect, it } from 'vitest'
import {
    OpfsRecordStoreError,
    deserializeError,
    serializeError,
    toOpfsRecordStoreError,
} from '../src/errors.js'

describe('storage error mapping', () => {
    it('keeps an existing OpfsRecordStoreError unchanged', () => {
        const error = new OpfsRecordStoreError('INVALID_ID', 'bad id', {
            id: 'x',
        })

        expect(toOpfsRecordStoreError(error)).toBe(error)
    })

    it('maps quota failures from OPFS and IndexedDB', () => {
        const error = new DOMException('quota', 'QuotaExceededError')
        const mapped = toOpfsRecordStoreError(error)

        expect(mapped).toMatchObject({
            name: 'OpfsRecordStoreError',
            code: 'QUOTA_EXCEEDED',
            message: 'quota',
            details: { name: 'QuotaExceededError' },
        })
        expect(mapped.cause).toBe(error)
    })

    it('maps locked OPFS files', () => {
        const error = new DOMException(
            'The file is locked',
            'NoModificationAllowedError'
        )
        const mapped = toOpfsRecordStoreError(error)

        expect(mapped).toMatchObject({
            code: 'STORAGE_LOCKED',
            details: { name: 'NoModificationAllowedError' },
        })
    })

    it('keeps an unexpected DOMException name on STORAGE_ERROR', () => {
        const error = new DOMException('missing file', 'NotFoundError')
        const mapped = toOpfsRecordStoreError(error)

        expect(mapped).toMatchObject({
            code: 'STORAGE_ERROR',
            message: 'missing file',
            details: { name: 'NotFoundError' },
        })
    })

    it('maps abort errors', () => {
        expect(
            toOpfsRecordStoreError(new DOMException('aborted', 'AbortError'))
        ).toMatchObject({
            code: 'ABORTED',
            details: { name: 'AbortError' },
        })
    })

    it('maps permission and serialization failures', () => {
        expect(
            toOpfsRecordStoreError(
                new DOMException('denied', 'NotAllowedError')
            )
        ).toMatchObject({
            code: 'PERMISSION_DENIED',
            details: { name: 'NotAllowedError' },
        })

        expect(
            toOpfsRecordStoreError(new DOMException('clone', 'DataCloneError'))
        ).toMatchObject({
            code: 'SERIALIZATION_ERROR',
            details: { name: 'DataCloneError' },
        })
    })

    it('allows an error without a description', () => {
        const error = new OpfsRecordStoreError('FILE_MISSING', undefined, {
            id: 'a',
        })

        expect(error.code).toBe('FILE_MISSING')
        expect(error.message).toBe('')
        expect(error.details).toEqual({ id: 'a' })

        const serialized = serializeError(error)
        const restored = deserializeError(serialized)

        expect(serialized.message).toBeUndefined()
        expect(restored).toMatchObject({
            code: 'FILE_MISSING',
            details: { id: 'a' },
        })
    })

    it('wraps non-DOM errors as STORAGE_ERROR', () => {
        const mapped = toOpfsRecordStoreError(new TypeError('bad value'))

        expect(mapped).toMatchObject({
            code: 'STORAGE_ERROR',
            message: 'bad value',
            details: { name: 'TypeError' },
        })
        expect(mapped.cause).toBeInstanceOf(TypeError)
    })

    it('round-trips the code and details across the worker boundary', () => {
        const serialized = serializeError(
            new DOMException('quota', 'QuotaExceededError')
        )
        const restored = deserializeError(serialized)

        expect(restored).toMatchObject({
            code: 'QUOTA_EXCEEDED',
            details: { name: 'QuotaExceededError' },
        })
        expect(serialized).toMatchObject({
            code: 'QUOTA_EXCEEDED',
        })
    })
})
