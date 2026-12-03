import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize, resolve } from 'node:path'
import { firefox, webkit } from 'playwright'
import { testMultipleTabs } from './multi-tab.mjs'

const root = resolve(process.cwd())
const requested = process.argv.slice(2)
const explicit = requested.length > 0
const selected = explicit ? requested : ['firefox', 'webkit']
const browserTypes = { firefox, webkit }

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
const pagePath = process.env.E2E_PAGE || 'e2e/index.html'
const url = `http://127.0.0.1:${port}/${pagePath}`

try {
    for (const name of selected) {
        const browserType = browserTypes[name]

        if (!browserType) {
            throw new Error(`Unknown browser "${name}"`)
        }

        let browser
        let context
        let multiTabContext
        let profile

        try {
            if (name === 'webkit') {
                // WebKit's default Playwright context is ephemeral and refuses
                // OPFS. A persistent profile is required for Safari-like OPFS.
                profile = await mkdtemp(join(tmpdir(), 'opfs-webkit-'))
                context = await webkit.launchPersistentContext(profile, {
                    headless: true,
                })
            } else {
                browser = await browserType.launch({ headless: true })
            }
        } catch (error) {
            if (explicit) throw error
            console.error(`SKIP ${name}: ${String(error).split('\n')[0]}`)
            continue
        }

        try {
            const page = context
                ? (context.pages()[0] ?? (await context.newPage()))
                : await browser.newPage()
            const pageErrors = []
            page.on('pageerror', error => pageErrors.push(String(error)))
            await page.goto(url, { waitUntil: 'load' })
            await page.waitForFunction(
                () => document.body.dataset.result !== 'pending',
                null,
                { timeout: 40_000 }
            )
            const result = await page.evaluate(() => ({
                status: document.body.dataset.result,
                text: document.body.textContent,
            }))

            if (result.status !== 'ok' || pageErrors.length > 0) {
                throw new Error(
                    `${name}: ${result.text}\n${pageErrors.join('\n')}`
                )
            }

            console.log(`${name}: E2E OK ${result.text}`)

            if (pagePath === 'e2e/index.html') {
                let crossOriginIsolated = false

                try {
                    crossOriginIsolated =
                        JSON.parse(result.text).crossOriginIsolated === true
                } catch {
                    // The main page did not return its JSON summary.
                }

                multiTabContext =
                    name === 'webkit' ? context : await browser.newContext()

                await testMultipleTabs(
                    browser,
                    new URL('multi-tab.html', url).href,
                    {
                        sab: crossOriginIsolated,
                        context: multiTabContext,
                    }
                )
                console.log(`${name}: multi-tab E2E OK`)

                if (multiTabContext !== context) {
                    await multiTabContext.close()
                    multiTabContext = undefined
                }
            }
        } finally {
            if (multiTabContext && multiTabContext !== context) {
                await multiTabContext.close().catch(() => undefined)
            }
            await browser?.close()
            await context?.close()
            if (profile) await rm(profile, { recursive: true, force: true })
        }
    }
} finally {
    server.close()
}

function contentType(filePath) {
    switch (extname(filePath)) {
        case '.html':
            return 'text/html; charset=utf-8'
        case '.js':
        case '.mjs':
            return 'text/javascript; charset=utf-8'
        case '.json':
        case '.map':
            return 'application/json; charset=utf-8'
        default:
            return 'application/octet-stream'
    }
}
