# Playwright image already contains Chromium, Firefox, WebKit and their OS
# dependencies, so no browser needs to be installed on the host.
FROM mcr.microsoft.com/playwright:v1.65.2-noble

WORKDIR /app

ENV CI=1
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ENV PUPPETEER_SKIP_DOWNLOAD=1

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Build the package once; the test commands also rebuild where needed.
RUN npm run build

COPY docker/entrypoint.sh /usr/local/bin/opfs-record-store-entrypoint
RUN chmod +x /usr/local/bin/opfs-record-store-entrypoint

ENTRYPOINT ["opfs-record-store-entrypoint"]
CMD ["npm", "test"]
