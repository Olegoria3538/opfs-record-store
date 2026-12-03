#!/bin/sh
set -eu

# Puppeteer-based Chrome tests use CHROME_BIN. Point it at the Chromium
# bundled in the Playwright image instead of relying on a system Chrome.
if [ -z "${CHROME_BIN:-}" ]; then
    CHROME_BIN="$(
        node --input-type=module -e "import { chromium } from 'playwright'; process.stdout.write(chromium.executablePath())"
    )"
    export CHROME_BIN
fi

exec "$@"
