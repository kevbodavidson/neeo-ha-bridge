ARG BUILD_FROM
FROM ${BUILD_FROM}

ENV S6_KEEP_ENV=1

RUN apk add --no-cache nodejs npm

WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY app/src ./src

CMD [ "node", "/app/src/index.js" ]
