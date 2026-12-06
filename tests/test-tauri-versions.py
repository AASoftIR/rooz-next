#!/usr/bin/env python3
"""Regression tests for the CI-stopping Tauri 2.12 / 2.13 mismatch."""
import copy
import json
import sys
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from tauri_versions import validate_dependencies, validate_installed, validate_project  # noqa: E402

package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
with (ROOT / "src-tauri/Cargo.toml").open("rb") as handle:
    cargo = tomllib.load(handle)

assert not validate_project(), validate_project()

broken = copy.deepcopy(package)
broken["dependencies"]["@tauri-apps/api"] = "2.13.0"
assert any("major/minor mismatch" in error for error in validate_dependencies(broken, cargo))

broken = copy.deepcopy(package)
broken["dependencies"]["@tauri-apps/api"] = "^2.8.0"
assert any("must be pinned" in error for error in validate_dependencies(broken, cargo))

broken = copy.deepcopy(cargo)
broken["dependencies"]["tauri"]["version"] = "2"
assert any("Cargo tauri must be pinned" in error for error in validate_dependencies(package, broken))

broken = copy.deepcopy(cargo)
broken["dependencies"]["tauri"]["version"] = "2.12.7"
assert any("Cargo tauri must be pinned" in error for error in validate_dependencies(package, broken))

broken = copy.deepcopy(package)
broken["dependencies"]["@tauri-apps/plugin-dialog"] = "2.8.3"
assert any("dialog plugin patch mismatch" in error for error in validate_dependencies(broken, cargo))

broken = copy.deepcopy(package)
broken["devDependencies"]["@tauri-apps/cli"] = "2.13.0"
assert any("major/minor mismatch" in error for error in validate_dependencies(broken, cargo))

with tempfile.TemporaryDirectory() as temporary:
    root = Path(temporary)
    (root / "package.json").write_text(json.dumps(package), encoding="utf-8")
    for name, section in [
        ("@tauri-apps/api", "dependencies"),
        ("@tauri-apps/cli", "devDependencies"),
        ("@tauri-apps/plugin-dialog", "dependencies"),
    ]:
        entry = root / "node_modules" / name / "package.json"
        entry.parent.mkdir(parents=True, exist_ok=True)
        entry.write_text(json.dumps({"version": package[section][name]}), encoding="utf-8")
    assert not validate_installed(root), validate_installed(root)
    entry = root / "node_modules/@tauri-apps/api/package.json"
    entry.write_text(json.dumps({"version": "2.13.0"}), encoding="utf-8")
    assert any("installed @tauri-apps/api" in error for error in validate_installed(root))

print("Tauri version alignment regression PASS: exact pins, core/API/CLI minor, dialog patch and installed resolution")
