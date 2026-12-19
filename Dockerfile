FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000 \
    BACKUP_DIR=/copias \
    MAIL_TEST_DIR=/copias/correos-de-prueba

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.js docker-entrypoint.sh ./
COPY lib ./lib
COPY public ./public
RUN chmod +x docker-entrypoint.sh && mkdir -p /copias

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["node", "server.js"]
