FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends icecast2 curl media-types \
    && rm -rf /var/lib/apt/lists/*
COPY start.sh /start.sh
USER icecast2
EXPOSE 8000
CMD ["sh", "/start.sh"]
