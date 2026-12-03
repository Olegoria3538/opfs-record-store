import { describe, expect, it } from 'vitest'
import { extractTransfer } from '../src/utils/transfer.js'

describe('worker transfer lists', () => {
    it('transfers a top-level ArrayBuffer', () => {
        const buffer = new ArrayBuffer(8)

        expect(extractTransfer(buffer)).toEqual([buffer])
    })

    it('transfers ArrayBuffer data inside a read result', () => {
        const buffer = new ArrayBuffer(8)

        expect(extractTransfer({ data: buffer, meta: { id: 'a' } })).toEqual([
            buffer,
        ])
    })

    it('does not transfer shared buffers, Blobs or plain values', () => {
        expect(extractTransfer(new SharedArrayBuffer(8))).toEqual([])
        expect(
            extractTransfer({ data: new Blob(['x']), meta: { id: 'a' } })
        ).toEqual([])
        expect(extractTransfer({ data: 'text' })).toEqual([])
        expect(extractTransfer(null)).toEqual([])
    })
})
