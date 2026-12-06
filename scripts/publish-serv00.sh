#!/usr/bin/env bash
# Publish every release output directly to the existing PHP upload endpoint.
# No GitHub Actions artifact storage is used. Use only on trusted CI events.
set -euo pipefail

output_dir="${1:-ci-dist}"
if [[ -z "${SERV00_UPLOAD_URL:-}" || -z "${SERV00_UPLOAD_TOKEN:-}" ]]; then
  echo '::error::Serv00 is the required release destination. Set both SERV00_UPLOAD_URL and SERV00_UPLOAD_TOKEN GitHub Actions secrets.' >&2
  exit 1
fi
if [[ "${SERV00_UPLOAD_URL}" != https://* ]]; then
  echo '::error::SERV00_UPLOAD_URL must use HTTPS.' >&2
  exit 1
fi
if [[ ! -d "$output_dir" ]]; then
  echo "::error::Build output directory does not exist: $output_dir" >&2
  exit 1
fi

# All output files matter: package, both extensions, signed XPI if available,
# complete bundle, release README and SHA256SUMS. No extension allowlist here.
mapfile -d '' files < <(find "$output_dir" -maxdepth 1 -type f -print0 | sort -z)
if (( ${#files[@]} == 0 )); then
  echo '::error::No built files available to publish.' >&2
  exit 1
fi

echo "Publishing ${#files[@]} OmniGet files to Serv00…"
failed=0
for build_file in "${files[@]}"; do
  file_name="$(basename "$build_file")"
  file_sha="$(sha256sum "$build_file" | cut -d' ' -f1)"
  file_size="$(stat -c '%s' "$build_file")"
  echo "Uploading $file_name ($file_size bytes; sha256 $file_sha)"

  # Multipart fields preserve the API used by earlier OmniGet CI releases.
  # Extra sha256/size fields let a compatible PHP receiver reject corruption.
  if curl --fail-with-body --silent --show-error \
    --retry 3 --retry-delay 3 --retry-all-errors \
    --connect-timeout 30 --max-time 1800 \
    --proto '=https' --tlsv1.2 \
    -X POST "${SERV00_UPLOAD_URL}?api=upload" \
    -H "Authorization: Bearer ${SERV00_UPLOAD_TOKEN}" \
    -F "file=@${build_file}" \
    -F "sha256=${file_sha}" \
    -F "size=${file_size}" \
    -F "repository=${GITHUB_REPOSITORY:-local}" \
    -F "branch=${GITHUB_REF_NAME:-manual}" \
    -F "commit=${GITHUB_SHA:-manual}" \
    -F "run_id=${GITHUB_RUN_ID:-manual}" \
    -F "run_attempt=${GITHUB_RUN_ATTEMPT:-1}" \
    -F "workflow=${GITHUB_WORKFLOW:-manual}" \
    -F "tag=${GITHUB_REF_NAME:-manual}"; then
    echo "Uploaded: $file_name"
  else
    echo "::error::Serv00 upload failed for $file_name" >&2
    failed=$((failed + 1))
  fi
done

if (( failed > 0 )); then
  echo "::error::$failed of ${#files[@]} files failed to publish. The release must be retried." >&2
  exit 1
fi
echo "All ${#files[@]} release files published to Serv00 successfully."
