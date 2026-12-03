import { defineConfig } from 'vite'

export default defineConfig({
    base: './',
    build: {
        target: 'es2022',
        sourcemap: true,
        minify: false,
        lib: {
            entry: {
                index: 'src/index.ts',
                'worker/index': 'src/worker/index.ts',
                'worker/default': 'src/worker/default.ts',
            },
            formats: ['es'],
            fileName: (_format, name) => `${name}.js`,
        },
    },
    worker: {
        format: 'es',
    },
})
