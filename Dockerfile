# Build TypeScript first with npm run build.
FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
RUN npm ci --omit=dev --workspace apps/api --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY apps/api/dist/ apps/api/dist/
COPY apps/api/migrations/ apps/api/migrations/
WORKDIR /app/apps/api
ENV NODE_ENV=production API_HOST=0.0.0.0
USER node
EXPOSE 3188
CMD ["node","dist/main.js"]
