# Laiby: the server runs its TypeScript directly on Node 22; only the screens are built.
FROM node:22-bookworm-slim AS screens
WORKDIR /laiby/app
COPY app/package.json app/package-lock.json ./
RUN npm ci
COPY app/ ./
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /laiby/server
ENV NODE_ENV=production PORT=8787
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server/src ./src
# The rules shared by the screens and the server.
COPY app/src /laiby/app/src
COPY app/package.json /laiby/app/package.json
COPY --from=screens /laiby/app/dist /laiby/app/dist
USER node
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "src/main.ts"]
