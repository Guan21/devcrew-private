"""Bounded, read-only diagnostics for the single disposable Mac upgrade process."""
import os
import re
from pathlib import Path
import subprocess
import sys
import time


def classify(data):
    symbols = (b'SecKeychain', b'SecItemCopyMatching', b'SecItemAdd', b'SecItemUpdate')
    graph = data.partition(b'Call graph:')[2].partition(b'Total number in stack')[0]
    threads = re.split(rb'(?m)^[ \t]+\d+\s+Thread_', graph)[1:]
    main = [t for t in threads if b'com.apple.main-thread' in t.split(b'\n', 1)[0]]
    return {
        'keychainCall': any(s in graph for s in symbols),
        'mainThreadIdentified': len(main) == 1,
        'mainKeychainCall': len(main) == 1 and any(s in main[0] for s in symbols),
        'systemDialog': b'runModal' in graph,
        'electron': b'Electron Framework' in graph,
    }


def observe():
    if sys.platform != 'darwin' or any(os.environ.get(key) != expected for key, expected in {
        'GITHUB_ACTIONS': 'true',
        'RUNNER_ENVIRONMENT': 'github-hosted',
        'GITHUB_REPOSITORY': 'Guan21/devcrew-private',
        'GITHUB_REF': 'refs/heads/ci/devcrew-internal-beta-20261216',
        'ORCA_DISPOSABLE_NATIVE_UI': '1',
        'ORCA_BACKGROUND_LAUNCH': '1',
    }.items()):
        raise RuntimeError('Expected dedicated macOS test job')
    root = Path(os.environ['RUNNER_TEMP']).resolve() / 'beta-transition'
    app = root / 'installed' / 'DevCrew Beta.app' / 'Contents' / 'MacOS' / 'DevCrew Beta'
    if not app.is_file() or app.resolve() != app:
        raise RuntimeError('Expected isolated installed app')
    for tick in range(65):
        if (root / 'probe-complete').exists():
            break
        time.sleep(1)
        if tick not in (8, 25, 48):
            continue
        table = subprocess.check_output(['/bin/ps', '-axo', 'pid=,comm='], text=True, timeout=5)
        rows = [line.strip().split(None, 1) for line in table.splitlines()]
        matches = [row[0] for row in rows if len(row) == 2 and row[1] == str(app)]
        agent = any(len(row) == 2 and row[1].endswith('/SecurityAgent') for row in rows)
        print('Mac observation', tick, 'matched', len(matches), 'securityAgent', agent, flush=True)
        if len(matches) != 1:
            continue
        # Retain only fixed categories. No sample, process list or command lines in artifacts.
        try:
            result = subprocess.run(['/usr/bin/sample', matches[0], '1', '20', '-file', '/dev/stdout'],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=12)
        except subprocess.TimeoutExpired:
            print('Sample available False timeout', flush=True)
            continue
        available = result.returncode == 0 and bool(result.stdout)
        print('Sample available', available, classify(result.stdout) if available else {}, flush=True)


if __name__ == '__main__':
    observe()
