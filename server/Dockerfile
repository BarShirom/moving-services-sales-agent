# Build from the repository root for Linux/amd64. Refresh signed pins deliberately.
FROM cgr.dev/chainguard/node@sha256:f80eb77a8c4349ed1d932a22abba784dfe00a4a57c8d7c512fa4cbbabf29fc95 AS node-base

FROM node-base AS packages
USER root
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY client/package.json ./client/package.json

FROM packages AS verification
RUN npm ci --no-audit --no-fund
COPY server/tsconfig*.json ./server/
COPY server/src ./server/src
COPY server/tests ./server/tests
COPY client/tsconfig.json client/vite.config.ts client/index.html ./client/
COPY client/src ./client/src
COPY client/public ./client/public
COPY client/tests ./client/tests
COPY data/evals ./data/evals
RUN --network=none npm test && npm run typecheck && npm run build && npm run eval
# Audit evidence only; do not auto-fix or modify the lockfile.
RUN npm audit --json > /tmp/npm-audit.json; result=$?; test "$result" -le 1
RUN npm audit --omit=dev --json > /tmp/npm-audit-production.json; result=$?; test "$result" -le 1

FROM packages AS production-dependencies
RUN npm ci --workspace server --include-workspace-root=false --omit=dev --no-audit --no-fund

FROM verification AS runtime-files
# Preserve the established production packaging boundary.
RUN rm -rf server/dist/evals server/dist/scripts server/dist/demo/quoteFixture.js

# Use apk only in this helper, before removing the build tools.
# Keep the Node image's package inventory consistent with the runtime filesystem.
FROM cgr.dev/chainguard/wolfi-base@sha256:f40f55d3d0d1173e24e20d01edc257837358924597926ee04ddf56c809c30fab AS runtime-root
COPY --from=node-base / /rootfs/
# Mount the frozen Chainguard x86_64 snapshot from the restricted build context.
# Verify all five files, then let apk authenticate the index and package identities.
# Keep the shell for the busybox trigger and glibc's post-commit ldconfig hook.
# Keep /etc/ld.so.cache, but isolate ldconfig's build-specific inode cache.
RUN --network=none --mount=type=bind,source=server/glibc-repo,target=/snapshot,ro \
    --mount=type=tmpfs,target=/rootfs/var/cache/ldconfig <<'EOF'
set -eu
cd /snapshot/x86_64
sha256sum -c - <<'HASHES'
3f8ea4339c8f1959e8c22a94bb6b23ff9da72fdf000254659cf185a0ace21f38  APKINDEX.tar.gz
fae7a8f41ccb7022661033a104c8e2b2f00f55eca61e272e5bbcdcf291315964  glibc-2.44-2.44-r38.apk
a0c97de52143d3326f053152e79f665b8d7bffb5297403bc747bef053304a896  glibc-2.44-locale-posix-2.44-r38.apk
40e0e1863d65e80c236db0111afd83ca7adde114afeafefb2a4cca73e4ffaef0  ld-linux-2.44-2.44-r38.apk
dd77e72c9102003874bdd5368720dc208da73e39f733d89eacecde055dfef1e9  libcrypt1-2.44-2.44-r38.apk
HASHES
cd /
apk --root /rootfs --no-network --repositories-file /dev/null -X /snapshot -v add \
    glibc-2.44=2.44-r38 glibc-2.44-locale-posix=2.44-r38 \
    ld-linux-2.44=2.44-r38 libcrypt1-2.44=2.44-r38
sha256sum -c - <<'INSTALLED'
01b7ba63bf62cc10188eb20e9f7ed1d563102221a025351071761c8524280581  /rootfs/etc/apk/world
7f8aad930786e7cfb5a2ccf1d3ea7db87055049333d150bb36caa183c93615e2  /rootfs/usr/lib/libc.so.6
9dbd7c275c49582aaf0d0dc7680bb41bc5727601da357b1ed5a32ecb658c1871  /rootfs/usr/lib/ld-linux-x86-64.so.2
INSTALLED
EOF
RUN --network=none apk --root /rootfs --no-network --repositories-file /dev/null --no-scripts del npm-12 node-gyp busybox && \
    for link in /rootfs/usr/bin/*; do \
      if [ "$(readlink "$link")" = /bin/busybox ]; then rm "$link"; fi; \
    done && \
    test ! -e /rootfs/usr/lib/node_modules && test ! -e /rootfs/usr/bin/busybox && test ! -L /rootfs/usr/bin/sh

# Copy only the resulting Wolfi root so removed tools are absent from every layer.
FROM scratch AS runtime-base
COPY --from=runtime-root /rootfs/ /
# Preserve the production image defaults when starting from scratch.
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/bin:/usr/sbin:/sbin:/bin \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
WORKDIR /app
USER 65532:65532

FROM runtime-base AS runtime
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/server ./server
COPY --from=runtime-files /app/server/dist ./server/dist
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT ?? 3001) + '/api/health', { signal: AbortSignal.timeout(4000) }).then(r => process.exit(r.status === 200 ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "server/dist/server.js"]
