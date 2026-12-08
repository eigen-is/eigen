FROM alpine:3.22

# rspamd keeps what it learns here, and its history of recent mail. Valkey, since rspamd's SQLite backend is deprecated
# and Redis 7.4 and later is not open source. Valkey listens on a socket in /run/valkey, a volume
# only it and rspamd mount, and on no port.
RUN apk add --no-cache valkey valkey-cli \
    && mkdir -p /data /run/valkey \
    && chown valkey:valkey /data /run/valkey

ARG EIGEN_VERSION
ARG EIGEN_COMMIT
LABEL org.opencontainers.image.title="Eigen Valkey" \
      org.opencontainers.image.description="Valkey key-value store: what the bundled rspamd learns." \
      org.opencontainers.image.url="https://github.com/eigen-is/eigen" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/eigen-is/eigen" \
      org.opencontainers.image.version="${EIGEN_VERSION}" \
      org.opencontainers.image.revision="${EIGEN_COMMIT}"

USER valkey
WORKDIR /data

# rspamd runs as another user, so the socket is open to all: only the two containers see the folder it is in. Past
# 256 MB Valkey drops what was used least recently, as rspamd keeps its telling tokens for ever, so mail from outside
# cannot fill memory and disk, and rspamd learns on.
CMD ["valkey-server", "--port", "0", "--unixsocket", "/run/valkey/valkey.sock", "--unixsocketperm", "777", \
     "--dir", "/data", "--appendonly", "yes", "--maxmemory", "256mb", "--maxmemory-policy", "allkeys-lru"]
