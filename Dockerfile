# 1단계: 의존성을 설치하고 Next.js를 빌드한다
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# 2단계: 실행에 필요한 것만 담는다
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 CHROME_PATH=/usr/local/bin/chrome-in-docker

# 공고 URL을 여는 기능에 필요한 Chromium
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# 컨테이너 기본 설정에서는 Chromium 자체 샌드박스가 뜨지 않아 끄고 실행한다.
# 대신 root가 아닌 사용자, 보안 그룹, IMDS 홉 제한으로 영향 범위를 줄인다
RUN printf '#!/bin/sh\nexec /usr/bin/chromium --no-sandbox --disable-dev-shm-usage "$@"\n' > "$CHROME_PATH" \
 && chmod 755 "$CHROME_PATH"

COPY --from=build --chown=node:node /app ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
