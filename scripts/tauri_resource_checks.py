"""Validate Tauri resource globs before costly cargo / sidecar steps.

Tauri's build script expands `bundle.resources` even during `cargo test`.
For a clean checkout, every glob therefore needs at least one tracked file.
"""

from __future__ import annotations

import glob
from pathlib import Path


def missing_resource_globs(tauri_dir: Path, resources: list[str] | dict[str, str]) -> list[str]:
    """Return configured source resource patterns that match no files.

    Both the array and the source-to-target mapping formats allowed by Tauri
    are supported. Use glob.glob rather than pathlib.Path.glob so shell-like
    a visible file is required (stricter than some Rust glob defaults,
    but deterministic for a clean checkout).
    """
    sources = resources.keys() if isinstance(resources, dict) else resources
    missing = []
    for source in sources:
        # All current OmniGet resources use relative paths rooted at src-tauri.
        if not isinstance(source, str) or not source.strip():
            missing.append(str(source))
            continue
        matches = glob.glob(str(tauri_dir / source), recursive=True)
        if not any(Path(m).is_file() for m in matches):
            missing.append(source)
    return missing
