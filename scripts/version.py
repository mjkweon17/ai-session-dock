"""Check or bump the extension version and both privacy notice headers."""

import argparse
import json
import re
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
PARTS = ('major', 'minor', 'patch')
STABLE = re.compile(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}')
FIELDS = {
    'package.json': r'"version"\s*:\s*"([^"]*)"',
    'PRIVACY.md': r'^\[한국어\]\(PRIVACY\.ko\.md\) · Version (\S+) · ',
    'PRIVACY.ko.md': r'^\[English\]\(PRIVACY\.md\) · 버전 (\S+) · ',
}


def save(root, changes):
    # Stage all files on the same filesystem before changing any originals.
    with TemporaryDirectory(dir=root) as folder:
        stage = Path(folder)
        for path, data in changes.items():
            shutil.copy(path, stage / (path.name + '.old'))
            (stage / path.name).write_bytes(data)
            shutil.copymode(path, stage / path.name)
        replaced = []
        try:
            for path in changes:
                (stage / path.name).replace(path)
                replaced.append(path)
        except OSError:
            for path in reversed(replaced):
                (stage / (path.name + '.old')).replace(path)
            raise


def version(root, part=None, dry_run=False):
    fields = {}
    for name, pattern in FIELDS.items():
        path = root / name
        if path.is_symlink() or not path.is_file():
            raise ValueError(f'Missing or linked file: {name}')
        text = path.read_bytes().decode('utf-8')
        matches = list(re.finditer(pattern, text, re.MULTILINE))
        if len(matches) != 1:
            raise ValueError(f'Expected one version field in {name}')
        fields[path] = matches[0]

    manifest = json.loads(fields[root / 'package.json'].string)
    current = manifest.get('version') if isinstance(manifest, dict) else None
    if not isinstance(current, str) or not STABLE.fullmatch(current):
        raise ValueError('Expected a stable major.minor.patch version in package.json')
    for path, match in fields.items():
        if match[1] != current:
            raise ValueError(f'Version mismatch in {path.name}')
    if part is None:
        return current

    numbers = list(map(int, current.split('.')))
    index = PARTS.index(part)
    numbers[index] += 1
    numbers[index + 1:] = [0] * (2 - index)
    target = '.'.join(map(str, numbers))
    if not dry_run:
        changes = {}
        for path, match in fields.items():
            start, end = match.span(1)
            changes[path] = (match.string[:start] + target + match.string[end:]).encode('utf-8')
        save(root, changes)
    return target


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('part', nargs='?', choices=PARTS)
    parser.add_argument('--check', action='store_true', help='Validate and print the current version')
    parser.add_argument('--dry-run', action='store_true', help='Print the next version without editing files')
    args = parser.parse_args()
    if args.check == bool(args.part) or (args.check and args.dry_run):
        parser.error('Use --check or choose a version part with optional --dry-run')
    try:
        print(version(ROOT, args.part, args.dry_run))
    except (OSError, ValueError) as error:
        parser.error(str(error))
