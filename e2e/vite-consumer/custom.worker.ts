import { createOpfsRecordStoreWorker } from 'opfs-record-store/worker'

export type Meta = { group: string }
export type Extensions = { firstByte(id: string): number | null }

createOpfsRecordStoreWorker<Meta, Extensions>({
    extensions: {
        async firstByte(ctx, id) {
            const bytes = await ctx.readAt(id, 0, 1)
            return bytes ? new Uint8Array(bytes)[0] : null
        },
    },
})
