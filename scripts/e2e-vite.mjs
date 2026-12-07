import { execFile } from 'node:child_process'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { build, createServer, preview } from 'vite'
import puppeteer from 'puppeteer-core'
import { testMultipleTabs } from './multi-tab.mjs'

const exec = promisify(execFile)
const root = resolve(process.cwd())
const temporary = await mkdtemp(join(tmpdir(), 'opfs-vite-consumer-'))
const app = join(temporary, 'app')
const cache = join(temporary, 'npm-cache')
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
let server
let browser

try {
    const { stdout } = await exec(
        npm,
        [
            'pack',
            '--json',
            '--ignore-scripts',
            '--pack-destination',
            temporary,
            '--cache',
            cache,
        ],
        { cwd: root }
    )
    const [packed] = JSON.parse(stdout)
    await cp(join(root, 'e2e/vite-consumer'), app, { recursive: true })
    await writeFile(
        join(app, 'package.json'),
        JSON.stringify({
            name: 'opfs-vite-consumer-test',
            private: true,
            type: 'module',
            dependencies: {
                'opfs-record-store': `file:${join(temporary, packed.filename)}`,
            },
        })
    )
    await exec(
        npm,
        [
            'install',
            '--offline',
            '--ignore-scripts',
            '--no-audit',
            '--no-fund',
            '--cache',
            cache,
        ],
        { cwd: app }
    )
    await exec(join(root, 'node_modules/.bin/tsc'), [
        '-p',
        join(app, 'tsconfig.json'),
    ])

    // A nested deployment catches worker URLs that accidentally resolve from /.
    const config = { configFile: false, root: app, base: '/nested/' }
    browser = await puppeteer.launch({
        executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
        headless: true,
        userDataDir: join(temporary, 'chrome-profile'),
        args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    })
    server = await createServer({
        ...config,
        server: { host: '127.0.0.1', port: 0 },
    })
    await server.listen()
    await testWorkerLoading(server.resolvedUrls.local[0], 'dev')
    await server.close()

    await build(config)
    server = await preview({
        ...config,
        preview: { host: '127.0.0.1', port: 0 },
    })
    await testWorkerLoading(server.resolvedUrls.local[0], 'production')
    await testMultipleTabs(browser, server.resolvedUrls.local[0])
    await testMultipleTabs(browser, `${server.resolvedUrls.local[0]}?custom`)
} finally {
    await browser?.close()
    await server?.close()
    await rm(temporary, { recursive: true, force: true })
}

async function testWorkerLoading(url, mode) {
    for (const customOnly of [true, false]) {
        const page = await browser.newPage()
        const errors = []
        const defaultRequests = []
        try {
            await page.setCacheEnabled(false)
            await page.setRequestInterception(true)
            page.on('request', request => {
                // The default module must remain a lazy chunk, even after rebundling.
                if (/\/default-[^/]+\.js(?:\?|$)/.test(request.url())) {
                    defaultRequests.push(request.url())
                    if (customOnly) {
                        void request.abort()
                        return
                    }
                }
                void request.continue()
            })
            page.on('pageerror', error => errors.push(String(error)))
            await page.goto(customOnly ? `${url}?custom-only` : url, {
                waitUntil: 'load',
            })
            await page.waitForFunction(
                () => document.body.dataset.result !== 'pending',
                { timeout: 40_000 }
            )
            const result = await page.evaluate(() => ({
                status: document.body.dataset.result,
                text: document.body.textContent,
            }))
            if (result.status !== 'ok' || errors.length) {
                throw new Error(`${mode}: ${result.text}\n${errors.join('\n')}`)
            }
            if (
                customOnly
                    ? defaultRequests.length !== 0
                    : defaultRequests.length === 0
            ) {
                throw new Error(
                    `${mode}: unexpected default worker loading: ${defaultRequests}`
                )
            }
        } finally {
            await page.close()
        }
    }
    console.log(
        `Vite ${mode} E2E OK: default worker is loaded only without workerFactory`
    )
}
