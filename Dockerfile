# Image unique Jatigi : l'API NestJS sert aussi l'interface web (même adresse, pas de CORS).

FROM node:22-alpine AS web
WORKDIR /web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci
COPY apps/web/ ./
RUN npm run build

FROM node:22-alpine AS api
WORKDIR /app
COPY apps/api/package.json apps/api/package-lock.json ./
RUN npm ci
COPY apps/api/tsconfig.json apps/api/tsconfig.build.json ./
COPY apps/api/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production WEB_DIR=/app/web
WORKDIR /app
RUN addgroup -S jatigi && adduser -S jatigi -G jatigi && mkdir -p /data/imports && chown jatigi:jatigi /data/imports
COPY --from=api /app/node_modules ./node_modules
COPY --from=api /app/dist ./dist
COPY --from=web /web/dist ./web
COPY apps/api/package.json apps/api/render-start.sh ./
COPY apps/api/migrations ./migrations
COPY apps/api/seeds ./seeds
USER jatigi
EXPOSE 3000
CMD ["node", "dist/main.js"]
