FROM node:20-alpine
ENV NODE_ENV=production PORT=10000 ENABLE_DEMO_ACCOUNTS=false ENABLE_DEMO_REPORTS=false MEDIA_STORAGE_DRIVER=local UPLOAD_DIR=/app/data/private-uploads
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && apk add --no-cache su-exec && mkdir -p /app/data/private-uploads
COPY --chown=node:node . .
EXPOSE 10000
ENTRYPOINT ["sh", "/app/docker-entrypoint.sh"]
