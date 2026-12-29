FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir /data && chown node:node /data
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY *.mjs app.js index.html style.css ./
USER node
ENV AIRWAVE_CONFIG=/data/station.json
EXPOSE 3000
CMD ["node", "server.mjs"]
