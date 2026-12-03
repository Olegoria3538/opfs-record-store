import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize, resolve } from 'node:path'
import puppeteer from 'puppeteer-core'
import { testMultipleTabs } from './multi-tab.mjs'

const root = resolve(process.cwd())
const chrome = process.env.CHROME_BIN || '/usr/bin/google-chrome'
const profile = await mkdtemp(join(tmpdir(), 'opfs-record-store-e2e-'))

const server = createServer(async (request, response) => {
    try {
        const url = new URL(request.url || '/', 'http://localhost')
        const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
        const filePath = normalize(join(root, relative || 'e2e/index.html'))

        if (!filePath.startsWith(root)) {
            response.writeHead(403)
            response.end('forbidden')
            return
        }

        const info = await stat(filePath).catch(() => null)

        if (!info?.isFile()) {
            response.writeHead(404)
            response.end('not found')
            return
        }

        const body = await readFile(filePath)

        response.writeHead(200, {
            'content-type': contentType(filePath),
            'cross-origin-opener-policy': 'same-origin',
            'cross-origin-embedder-policy': 'require-corp',
            'cache-control': 'no-store',
        })
        response.end(body)
    } catch (error) {
        response.writeHead(500)
        response.end(String(error))
    }
})

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
const port = typeof address === 'object' && address ? address.port : 0
const url = `http://127.0.0.1:${port}/e2e/index.html`

let browser

try {
    browser = await puppeteer.launch({
        executablePath: chrome,
        headless: true,
        userDataDir: profile,
        args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    })

    const page = await browser.newPage()

    page.on('pageerror', error => {
        console.error('pageerror:', error)
    })
    page.on('console', message => {
        if (message.type() === 'error') {
            console.error('console:', message.text())
        }
    })

    await page.goto(url, { waitUntil: 'load' })
    await page.waitForFunction(
        () => document.body.dataset.result !== 'pending',
        { timeout: 30_000 }
    )

    const result = await page.evaluate(() => ({
        status: document.body.dataset.result,
        text: document.body.textContent,
    }))

    if (result.status !== 'ok') {
        console.error(result.text)
        process.exitCode = 1
    } else {
        console.log('E2E OK')
        console.log(result.text)
        await testMultipleTabs(
            browser,
            url.replace('index.html', 'multi-tab.html'),
            { sab: true }
        )
    }
} finally {
    await browser?.close()
    server.close()
    await rm(profile, { recursive: true, force: true })
}

function contentType(filePath) {
    switch (extname(filePath)) {
        case '.html':
            return 'text/html; charset=utf-8'
        case '.js':
        case '.mjs':
            return 'text/javascript; charset=utf-8'
        case '.json':
            return 'application/json; charset=utf-8'
        case '.map':
            return 'application/json; charset=utf-8'
        default:
            return 'application/octet-stream'
    }
}
