import { createOpfsRecordStoreWorker } from '/dist/worker/index.js'

createOpfsRecordStoreWorker({
    extensions: {
        async readPixel(ctx, id, pixelIndex) {
            const meta = await ctx.getMeta(id)
            if (!meta) return null

            const offset = pixelIndex * 2
            if (offset < 0 || offset + 2 > meta.size) return null

            const bytes = await ctx.readAt(id, offset, 2)
            if (!bytes) return null

            await ctx.touch(id)
            return new Uint16Array(bytes)[0]
        },
    },
})
