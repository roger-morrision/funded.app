#!/bin/bash
# Runs ON the server. Builds the app image (and optionally the rpc-gateway image) from a git-archive tarball.
# Usage: build-remote.sh <full-40-char-revision> [gateway]
# The tarball must already be at /tmp/funded-vip-src-<rev8>.tar.gz (see docs/funded-vip-devnet-deploy.md).
set -e
REV="$1"; WHAT="${2:-app}"
[[ "$REV" =~ ^[0-9a-f]{40}$ ]] || { echo "usage: $0 <full-revision> [gateway]" >&2; exit 2; }
SHORT=${REV:0:8}; TAR=/tmp/funded-vip-src-$SHORT.tar.gz
AVAIL=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
echo "free GB: $AVAIL"; [ "$AVAIL" -ge 6 ] || { echo "Not enough free disk (need 6 GB)" >&2; exit 3; }
[ -f "$TAR" ] || { echo "missing $TAR" >&2; exit 4; }
if [ "$WHAT" = gateway ]; then
  DIR=/opt/funded-vip-devnet/src-gw-$SHORT; rm -rf "$DIR"; mkdir -p "$DIR"; tar -xzf "$TAR" -C "$DIR"; cd "$DIR"
  docker build -f Dockerfile.rpc-gateway --build-arg FUNDED_SOURCE_REVISION=$REV -t funded-vip-devnet-gateway:$SHORT . > /tmp/gwbuild-$SHORT.log 2>&1 \
    || { tail -40 /tmp/gwbuild-$SHORT.log; exit 1; }
  docker image inspect funded-vip-devnet-gateway:$SHORT --format 'gateway id={{.Id}}'
else
  DIR=/opt/funded-vip-devnet/src-$REV
  [ ! -e "$DIR" ] || { echo "source dir exists: $DIR" >&2; exit 4; }
  mkdir -p "$DIR"; tar -xzf "$TAR" -C "$DIR"; cd "$DIR"
  # Public build-time values only (no secrets). Same values for every Devnet build.
  docker build \
    --build-arg VITE_DEVNET_METADATA_ORIGIN=https://funded.vip \
    --build-arg FUNDED_SOURCE_REVISION=$REV \
    --build-arg VITE_FUNDED_FEE_ROUTER_PROGRAM_ID=9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf \
    --build-arg VITE_FUNDED_TRADE_FEE_OWNER=CmhmRtKYExJC76R5nsPV9ovPYacoEQFEL7VhaKRZmLy2 \
    --build-arg VITE_FUNDED_TOKEN_MINT=C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64 \
    --build-arg VITE_FUNDED_SWAP_POOL=EKKUWqwbZKeq4hdth8kdYuHZBtvxDCu3kZahHATbba32 \
    -t funded-vip-devnet:$REV . > /tmp/build-$REV.log 2>&1 || { tail -40 /tmp/build-$REV.log; exit 1; }
  docker image inspect funded-vip-devnet:$REV --format 'app id={{.Id}} revision={{index .Config.Labels "org.opencontainers.image.revision"}}'
fi
