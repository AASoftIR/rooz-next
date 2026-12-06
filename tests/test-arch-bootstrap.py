#!/usr/bin/env python3
"""Offline integration tests for reliable Arch CI package bootstrap."""
from __future__ import annotations
import os, pathlib, subprocess, tempfile, textwrap

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/bootstrap-arch.sh'


def simulate(*, fail_until: int, expect_success: bool) -> None:
    with tempfile.TemporaryDirectory() as directory:
        root = pathlib.Path(directory)
        fake_bin = root / 'bin'
        fake_bin.mkdir()
        mirrorlist = root / 'mirrorlist'
        calls = root / 'calls'
        pacman = fake_bin / 'pacman'
        pacman.write_text(textwrap.dedent('''\
            #!/usr/bin/env bash
            set -euo pipefail
            count=0
            [[ ! -f "$OMNIGET_TEST_CALLS" ]] || count=$(cat "$OMNIGET_TEST_CALLS")
            count=$((count+1))
            printf '%s' "$count" > "$OMNIGET_TEST_CALLS"
            [[ "${1:-}" == '-Syyu' ]]
            [[ " $* " == *' --noconfirm '* ]]
            [[ " $* " == *' --needed '* ]]
            [[ " $* " == *' noto-fonts '* ]]
            [[ " $* " == *' pipewire-jack '* ]]
            [[ $(grep -c '^Server =' "$OMNIGET_PACMAN_MIRRORLIST") == 3 ]]
            case "$count" in
              1) grep -q '^Server = https://geo.mirror.pkgbuild.com/' "$OMNIGET_PACMAN_MIRRORLIST" ;;
              2) grep -q '^Server = https://mirrors.kernel.org/archlinux/' "$OMNIGET_PACMAN_MIRRORLIST" ;;
              3) grep -q '^Server = https://mirror.rackspace.com/archlinux/' "$OMNIGET_PACMAN_MIRRORLIST" ;;
            esac
            [[ "$count" -gt "$OMNIGET_TEST_FAIL_UNTIL" ]]
        '''))
        pacman.chmod(0o755)
        environment = os.environ | {
            'PATH': f'{fake_bin}:{os.environ["PATH"]}',
            'OMNIGET_BOOTSTRAP_TEST': '1',
            'OMNIGET_PACMAN_MIRRORLIST': str(mirrorlist),
            'OMNIGET_PACMAN_RETRY_DELAY': '0',
            'OMNIGET_TEST_CALLS': str(calls),
            'OMNIGET_TEST_FAIL_UNTIL': str(fail_until),
        }
        proc = subprocess.run(['bash', str(SCRIPT)], env=environment,
                              capture_output=True, text=True, timeout=15)
        assert (proc.returncode == 0) == expect_success, proc.stdout + proc.stderr
        assert int(calls.read_text()) == min(fail_until + 1, 3), proc.stdout
        assert '$repo/os/$arch' in mirrorlist.read_text(), 'pacman substitutions must stay literal'
        if expect_success:
            assert 'installed successfully' in proc.stdout
        else:
            assert 'Unable to install Arch packages' in proc.stderr


if __name__ == '__main__':
    simulate(fail_until=0, expect_success=True)
    simulate(fail_until=1, expect_success=True)
    simulate(fail_until=2, expect_success=True)
    simulate(fail_until=3, expect_success=False)
    print('Arch bootstrap tests PASS: immediate success, first/second mirror recovery, all mirrors fail')
