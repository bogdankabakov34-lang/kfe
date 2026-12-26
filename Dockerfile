# ============================================================================
#  KABLAN — образ для Railway / Fly.io / Oracle Cloud / любого VPS.
#  Важно: SQLite лежит на постоянном томе /data, иначе база пропадёт
#  при перезапуске контейнера.
# ============================================================================
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/database.sqlite

WORKDIR /app

# Сначала только манифесты — слой с зависимостями кешируется между сборками
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY . .

# Каталог под базу: монтируется как том, владелец — непривилегированный node
RUN mkdir -p /data && chown -R node:node /data /app
USER node

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
