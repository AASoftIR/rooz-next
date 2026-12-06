#!/usr/bin/env python3
"""Conservative pre-publication scanner. Reports paths/rules, never secret values.

Default: tracked files when in Git; source files when run from a ZIP.
--history: scan every reachable blob and sensitive filename in local Git refs.
Not a complete secret detector; review private URLs, credentials and remote refs manually.
"""
from __future__ import annotations
import argparse
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SKIP_DIRS = {'.git', 'node_modules', 'target', 'dist', '.venv', 'build', 'ci-dist', '__pycache__', '.ci-arch-package', '.web-ext-signed'}
MAX_TEXT = 4 * 1024 * 1024
RULES = {
    'private-key': re.compile(rb'-----BEGIN (?:RSA |DSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----'),
    'github-token': re.compile(rb'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{45,})\b'),
    'telegram-bot-token': re.compile(rb'\b[0-9]{7,12}:[A-Za-z0-9_-]{35,}\b'),
    'aws-access-key-id': re.compile(rb'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b'),
    'omniget-pairing-token': re.compile(rb'\bog2_[a-f0-9]{64}\b'),
    'embedded-proxy-credentials': re.compile(rb'\b(?:https?|socks5h?)://[^\s:/@"\']+:[^\s/@"\']+@[^\s/"\']+', re.I),
    'literal-telegram-api-hash': re.compile(rb'(?i)\bapi_hash\s*[=:]\s*["\'][a-f0-9]{32}["\']'),
    'literal-upload-token': re.compile(rb'(?i)\b(?:SERV00_UPLOAD_TOKEN|OMNIGET_UPLOAD_TOKEN)\s*[=:]\s*["\'][A-Za-z0-9_-]{32,}["\']'),
}


def sensitive_filename(name: str) -> bool:
    p = Path(name)
    n = p.name.lower()
    if n == '.env.example':
        return False
    return (n == '.env' or n.startswith('.env.') or n == '.omniget-upload-token' or n in {'cookies.txt', 'id_rsa', 'id_ed25519'}
            or (n.startswith('cookies-') and n.endswith('.txt'))
            or n.endswith(('.session', '.session-journal', '.sqlite', '.sqlite3', '.sqlite-wal', '.sqlite-shm', '.sqlite3-wal', '.sqlite3-shm', '.db', '.db-wal', '.db-shm', '.pem', '.key', '.p12', '.pfx', '.kdbx'))
            or 'secrets' in p.parts or 'proxy-core' in p.parts)


def scan(name: str, data: bytes) -> set[str]:
    hits = {'sensitive filename'} if sensitive_filename(name) else set()
    # UTF-8/ASCII source, not media/binaries. Do not print any matching value.
    if len(data) <= MAX_TEXT and b'\x00' not in data[:8192]:
        hits.update(rule for rule, regex in RULES.items() if regex.search(data))
    return hits


def git(*args: str) -> bytes:
    return subprocess.check_output(['git', '-C', str(ROOT), *args], stderr=subprocess.DEVNULL)


def worktree() -> tuple[list[str], int, int]:
    try:
        names = [os.fsdecode(x) for x in git('ls-files', '-z').split(b'\x00') if x]
    except (OSError, subprocess.CalledProcessError):
        names = [str(p.relative_to(ROOT)) for p in ROOT.rglob('*') if p.is_file() and not SKIP_DIRS.intersection(p.relative_to(ROOT).parts)]
    findings, skipped, count = [], 0, 0
    for name in names:
        p = ROOT / name
        if not p.is_file() or p.is_symlink():
            if p.is_symlink(): findings.append(f'{name}: symlink needs review')
            continue
        count += 1
        if p.stat().st_size > MAX_TEXT:
            skipped += 1
            hits = {'sensitive filename'} if sensitive_filename(name) else set()
        else:
            hits = scan(name, p.read_bytes())
        findings.extend(f'{name}: {rule}' for rule in sorted(hits))
    return findings, skipped, count


def history() -> tuple[list[str], int, int]:
    # Scan names on each reachable commit (renames of identical blobs matter).
    findings: set[str] = set()
    objects: dict[str, str] = {}
    commits = git('rev-list', '--all').decode().splitlines()
    for commit in commits:
        for entry in git('ls-tree', '-r', '-z', commit).split(b'\0'):
            if not entry: continue
            info, raw_name = entry.split(b'\t', 1)
            mode, kind, oid = info.decode().split()
            name = os.fsdecode(raw_name)
            if sensitive_filename(name): findings.add(f'{name}: sensitive filename (history)')
            if kind == 'blob': objects.setdefault(oid, name)
            if mode == '120000': findings.add(f'{name}: symlink needs review (history)')
    skipped = 0
    for oid, name in objects.items():
        if int(git('cat-file', '-s', oid)) > MAX_TEXT:
            skipped += 1
            continue
        for rule in scan(name, git('cat-file', 'blob', oid)):
            findings.add(f'{name}: {rule} (historical blob {oid[:12]})')
    return sorted(findings), skipped, len(objects)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--history', action='store_true')
    args = parser.parse_args()
    try:
        findings, skipped, count = history() if args.history else worktree()
    except (OSError, subprocess.CalledProcessError, ValueError):
        print('Public-safety scan could not complete; Git history requires a complete checkout.')
        return 2
    print(f'Public-safety scan: {count} files/blobs checked; {skipped} large files skipped for content scanning.')
    for finding in findings:
        print(f'REVIEW: {finding}')
    print('Potential secrets found; review/rotate before publishing.' if findings else 'No matching secret patterns or sensitive filenames detected. This is not a security certification.')
    return bool(findings)


if __name__ == '__main__':
    raise SystemExit(main())
