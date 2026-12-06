#!/usr/bin/env python3
"""Guard against independent npm/Cargo Tauri upgrades breaking native builds.

Core npm API and Rust crate must share a major/minor release. Plugin-dialog
must use *exactly* the same patch version in JS and Rust. Cargo's bare
"2.12.7" is a caret requirement, so Rust pins intentionally use "=2.12.7".
"""
from __future__ import annotations

import json
import re
import sys
import tomllib
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def validate_dependencies(package: dict, cargo: dict) -> list[str]:
    errors: list[str] = []
    checks = [
        ("npm @tauri-apps/api", package.get("dependencies", {}).get("@tauri-apps/api"), False),
        ("npm @tauri-apps/cli", package.get("devDependencies", {}).get("@tauri-apps/cli"), False),
        ("npm @tauri-apps/plugin-dialog", package.get("dependencies", {}).get("@tauri-apps/plugin-dialog"), False),
        ("Cargo tauri", cargo.get("dependencies", {}).get("tauri"), True),
        ("Cargo tauri-plugin-dialog", cargo.get("dependencies", {}).get("tauri-plugin-dialog"), True),
        ("Cargo tauri-build", cargo.get("build-dependencies", {}).get("tauri-build"), True),
    ]
    versions: dict[str, tuple[int, int, int]] = {}
    for name, entry, is_cargo in checks:
        version = entry.get("version") if isinstance(entry, dict) else entry
        pattern = r"=\d+\.\d+\.\d+" if is_cargo else r"\d+\.\d+\.\d+"
        if not isinstance(version, str) or not re.fullmatch(pattern, version):
            errors.append(f"{name} must be pinned to an exact patch release (got {version!r})")
            continue
        versions[name] = tuple(map(int, version.lstrip("=").split(".")))

    def same_minor(a: str, b: str) -> None:
        if a in versions and b in versions and versions[a][:2] != versions[b][:2]:
            errors.append(f"Tauri major/minor mismatch: {a} {versions[a]} vs {b} {versions[b]}")

    same_minor("npm @tauri-apps/api", "Cargo tauri")
    same_minor("npm @tauri-apps/cli", "Cargo tauri")
    a, b = "npm @tauri-apps/plugin-dialog", "Cargo tauri-plugin-dialog"
    if a in versions and b in versions and versions[a] != versions[b]:
        errors.append(f"Tauri dialog plugin patch mismatch: {a} {versions[a]} vs {b} {versions[b]}")
    return errors


def validate_project(root: Path = ROOT) -> list[str]:
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    with (root / "src-tauri/Cargo.toml").open("rb") as handle:
        cargo = tomllib.load(handle)
    return validate_dependencies(package, cargo)


def validate_installed(root: Path = ROOT) -> list[str]:
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    errors: list[str] = []
    for name, section in [
        ("@tauri-apps/api", "dependencies"),
        ("@tauri-apps/plugin-dialog", "dependencies"),
        ("@tauri-apps/cli", "devDependencies"),
    ]:
        expected = package[section][name]
        installed_path = root / "node_modules" / name / "package.json"
        if not installed_path.is_file():
            errors.append(f"{name} is not installed at {installed_path}")
            continue
        actual = json.loads(installed_path.read_text(encoding="utf-8")).get("version")
        if actual != expected:
            errors.append(f"installed {name} {actual!r} differs from pinned {expected!r}; reinstall npm dependencies")
    return errors


if __name__ == "__main__":
    issues = validate_project()
    if sys.argv[1:] == ["--installed"]:
        issues += validate_installed()
    elif sys.argv[1:]:
        raise SystemExit("usage: python scripts/tauri_versions.py [--installed]")
    if issues:
        for issue in issues:
            print("Tauri version check FAILED:", issue, file=sys.stderr)
        raise SystemExit(1)
    print("Tauri core API, CLI, Cargo crate and dialog plugin versions are aligned and exactly pinned.")
