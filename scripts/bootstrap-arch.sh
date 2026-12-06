#!/usr/bin/env bash
# Install the complete Arch toolchain without making the CI build depend on a
# single CDN edge. A failed pacman transaction is retried *as a whole* so the
# package databases and installed packages remain consistent.
set -euo pipefail

if (( EUID != 0 )) && [[ "${OMNIGET_BOOTSTRAP_TEST:-0}" != 1 ]]; then
  echo 'Arch bootstrap must run as root.' >&2
  exit 1
fi

mirrorlist="${OMNIGET_PACMAN_MIRRORLIST:-/etc/pacman.d/mirrorlist}"
retry_delay="${OMNIGET_PACMAN_RETRY_DELAY:-12}"

# Verified HTTPS mirrors with different operators/CDNs. We rotate their order
# between attempts and let pacman try the secondary mirrors within each attempt.
mirrors=(
  'https://geo.mirror.pkgbuild.com'
  'https://mirrors.kernel.org/archlinux'
  'https://mirror.rackspace.com/archlinux'
)

# Explicit providers prevent prompts for virtual dependencies on CI.
packages=(
  base-devel git curl wget ca-certificates file zstd libarchive zip unzip
  nodejs npm rust python python-pip python-virtualenv
  webkit2gtk-4.1 gtk3 openssl librsvg desktop-file-utils ffmpeg
  noto-fonts pipewire-jack
)

for (( attempt=1; attempt<=${#mirrors[@]}; attempt++ )); do
  primary=$(( attempt - 1 ))
  {
    printf '# OmniGet CI: HTTPS mirror failover (attempt %s)\n' "$attempt"
    for (( offset=0; offset<${#mirrors[@]}; offset++ )); do
      index=$(( (primary + offset) % ${#mirrors[@]} ))
      # Single-quoted format: shell must not expand pacman $repo/$arch.
      printf 'Server = %s/$repo/os/$arch\n' "${mirrors[$index]}"
    done
  } > "$mirrorlist"

  echo "::group::Arch system upgrade and dependencies (attempt $attempt/${#mirrors[@]})"
  echo "Primary package mirror: ${mirrors[$primary]}"
  # Force a full database refresh when changing mirrors. Never use `pacman -Sy`
  # without `-u`: doing so risks a partial upgrade on rolling-release Arch.
  if pacman -Syyu --noconfirm --needed --noprogressbar "${packages[@]}"; then
    echo 'Arch dependencies installed successfully.'
    echo '::endgroup::'
    exit 0
  fi
  echo '::endgroup::'
  echo "::warning::pacman transaction failed on mirror attempt $attempt."
  if (( attempt < ${#mirrors[@]} )); then
    echo "Retrying the full transaction using another mirror in ${retry_delay}s."
    sleep "$retry_delay"
  fi
done

echo '::error::Unable to install Arch packages after all HTTPS mirror attempts. Check pacman errors above.' >&2
exit 1
