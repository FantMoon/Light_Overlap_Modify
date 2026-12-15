# syntax = docker/dockerfile:1
# 겹빛 Fly.io 이미지 (P6). 의존성 모두 순수 JS(네이티브 모듈 없음)라 빌드 도구가 필요 없다.

FROM node:20-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:20-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY public ./public
COPY scripts ./scripts
COPY deploy/entrypoint.sh /usr/local/bin/gyeopbit-entrypoint
# 얼굴 모델(public/vendor/face_landmarker.task)이 이미지에 들어갔는지 빌드 중에 확인한다. 없으면 빌드 실패
RUN sed -i 's/\r$//' /usr/local/bin/gyeopbit-entrypoint && chmod +x /usr/local/bin/gyeopbit-entrypoint \
 && test -s public/vendor/face_landmarker.task && ls -l public/vendor/face_landmarker.task \
 && test -d node_modules/@mediapipe/tasks-vision && test -d node_modules/mixbox && test -d node_modules/socket.io/client-dist
# /data는 Fly 볼륨(root 소유로 붙음). 시작 때 root로 소유권을 맞추고 node 사용자로 내려가 실행한다 (deploy/entrypoint.sh)
EXPOSE 3000
ENTRYPOINT ["gyeopbit-entrypoint"]
CMD ["node", "server/index.js"]
