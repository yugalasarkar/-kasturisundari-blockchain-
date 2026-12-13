FROM node:24-alpine

WORKDIR /app
RUN apk add --no-cache curl

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY panini ./panini
COPY migration ./migration
COPY scripts ./scripts
COPY config ./config
RUN rm -f panini/observer-peers.json
COPY docker-observer/docker-entrypoint.sh /usr/local/bin/mantra-observer-entrypoint.sh
RUN chmod +x /usr/local/bin/mantra-observer-entrypoint.sh && mkdir -p /data /bootstrap && chmod 700 /data

EXPOSE 29055
ENTRYPOINT ["/usr/local/bin/mantra-observer-entrypoint.sh"]
