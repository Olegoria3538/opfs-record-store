import { execFile } from 'node:child_process'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { build, preview } from 'vite'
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
    await build(config)
    server = await preview({
        ...config,
        preview: { host: '127.0.0.1', port: 0 },
    })
    browser = await puppeteer.launch({
        executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
        headless: true,
        userDataDir: join(temporary, 'chrome-profile'),
        args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    })
    const page = await browser.newPage()
    const pageErrors = []
    page.on('pageerror', error => pageErrors.push(String(error)))
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'load' })
    await page.waitForFunction(
        () => document.body.dataset.result !== 'pending',
        {
            timeout: 40_000,
        }
    )
    const result = await page.evaluate(() => ({
        status: document.body.dataset.result,
        text: document.body.textContent,
    }))
    if (result.status !== 'ok' || pageErrors.length) {
        throw new Error(`${result.text}\n${pageErrors.join('\n')}`)
    }
    console.log(`Vite consumer E2E OK: ${result.text}`)
    await testMultipleTabs(browser, server.resolvedUrls.local[0])
    await testMultipleTabs(browser, `${server.resolvedUrls.local[0]}?custom`)
} finally {
    await browser?.close()
    await server?.close()
    await rm(temporary, { recursive: true, force: true })
}
