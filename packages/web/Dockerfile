FROM node:24-bookworm-slim
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/app/package.json packages/app/package.json
COPY packages/radio/package.json packages/radio/package.json
COPY packages/web/package.json packages/web/package.json
RUN npm ci --workspace @norstream/web --ignore-scripts --no-audit --no-fund
COPY packages/core packages/core
COPY packages/web packages/web
RUN npm run build --workspace @norstream/web
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["sh", "-c", "npm run start --workspace @norstream/web -- --port ${PORT:-3000}"]
