#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ "${ROOZ_DELIVER:-true}" != true ]]; then echo 'Delivery disabled for validation run'; exit 0; fi
if [[ ! -f .ci-local/logs/build.ok ]]; then echo 'No successful build marker; refusing delivery'; exit 1; fi
# Delivery failures are deliberately separate from the verified build result.
python3 scripts/circleci/delivery.py || echo 'WARNING: delivery incomplete; inspect the individual destination results.'
