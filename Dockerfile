# FrameCut — local-first video montage editor
# Node 20 + system ffmpeg/ffprobe (no npm deps)

FROM node:20-bookworm-slim

# ffmpeg package provides both ffmpeg and ffprobe
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# App sources only (see .dockerignore). No npm install needed.
COPY package.json ./
COPY server/ ./server/
COPY public/ ./public/
COPY tools/ ./tools/

# Persist library, projects, jobs, logs via volume at /app/data
RUN mkdir -p /app/data/projects /app/data/jobs /app/data/library /app/data/logs \
  && chown -R node:node /app

USER node

ENV PORT=5178
ENV NODE_ENV=production

EXPOSE 5178

CMD ["node", "server/server.js"]
