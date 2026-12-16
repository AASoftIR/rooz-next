#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .ci-local/logs .ci-local/output
rm -f .ci-local/output/* .ci-local/logs/build.ok
# Copy sources rather than mounting .git or host credential files into the build.
# The container receives no delivery credentials.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
run_build() {
printf 'Host: '; uname -a
printf 'UTC start: '; date -u +%FT%TZ
docker version
docker pull archlinux:base-devel
docker image inspect --format '{{.Id}} {{json .RepoDigests}}' archlinux:base-devel
# Include tracked source only (and allow direct local invocation outside a checkout).
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git archive HEAD | tar -xf - -C "$work"
else
  tar --exclude=.git --exclude=.ci-local --exclude=node_modules --exclude=src-tauri/target --exclude='__pycache__' -cf - . | tar -xf - -C "$work"
fi
if [[ -n "${CIRCLE_TAG:-}" ]]; then
  version=$(python3 -c 'import json; print(json.load(open("package.json", encoding="utf-8"))["version"])')
  test "$CIRCLE_TAG" = "v$version"
fi
# Build as container root; export only checked files and logs, readable by the host.
docker run --rm --platform linux/amd64 \
  -v "$work:/source:ro" -v "$PWD/.ci-local:/delivery" -w /work \
  -e PYTHONUTF8=1 -e PYTHONIOENCODING=utf-8 -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
  archlinux:base-devel bash -c 'cp -a /source/. /work/ && bash scripts/circleci/build-arch.sh'
(cd .ci-local/output && sha256sum -c *.sha256)
}
run_build 2>&1 | tee .ci-local/logs/build.log
touch .ci-local/logs/build.ok
