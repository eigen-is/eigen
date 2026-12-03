# Alpine packages only rspamd 3.11, so the upstream image is the base, pinned by its multi-platform digest.
FROM rspamd/rspamd:4.3.1@sha256:48abfb002120face66eab1f43bd1a22d98cbe058749a412fb3e9403449a022c7

# The milter's socket, in a volume Postfix shares. Docker lays an empty volume out from the image of the container it
# creates, which may be either, so both images have the folder.
USER root
RUN mkdir -p /run/rspamd && chown 11333:11333 /run/rspamd
USER 11333:11333

COPY local.d/ /etc/rspamd/local.d/
COPY override.d/ /etc/rspamd/override.d/
COPY entrypoint.sh /entrypoint.sh

ARG EIGEN_VERSION
ARG EIGEN_COMMIT
LABEL org.opencontainers.image.title="Eigen rspamd" \
      org.opencontainers.image.description="rspamd spam filter: scores the mail that reaches the bundled Postfix on port 25." \
      org.opencontainers.image.url="https://github.com/eigen-is/eigen" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/eigen-is/eigen" \
      org.opencontainers.image.version="${EIGEN_VERSION}" \
      org.opencontainers.image.revision="${EIGEN_COMMIT}"

# The controller: the learn API and web UI. The milter is a socket.
EXPOSE 11334

ENTRYPOINT ["/entrypoint.sh"]
CMD ["/usr/bin/rspamd", "-f"]
