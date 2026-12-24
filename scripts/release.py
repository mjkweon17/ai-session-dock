"""Release a tested VSIX to Marketplace, then mirror those exact bytes on GitHub."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from zipfile import ZipFile

import version

REPO = 'mjkweon17/ai-session-dock'
ID = 'mjkweon17.ai-session-dock'
VSCE = '.github/vsce/node_modules/.bin/vsce'


def run(*args):
    return subprocess.check_output(args, text=True, timeout=90).strip()


def api(resource):
    return json.loads(run('gh', 'api', f'repos/{REPO}/{resource}'))


def numbers(value):
    if not version.STABLE.fullmatch(value):
        raise ValueError('Expected a stable major.minor.patch version')
    return tuple(map(int, value.split('.')))


def plan(current, mode, previous=None, requested=None):
    if mode == 'push':
        if numbers(current) < numbers(previous):
            raise ValueError('Version went backwards')
        return 'publish' if current != previous else 'ci'
    if mode == 'publish' and requested != current:
        raise ValueError('Enter the exact package.json version to publish or retry')
    if mode not in ('preview', 'publish', 'verify-auth'):
        raise ValueError('Unknown release operation')
    return mode


def select():
    current = version.version(version.ROOT)
    previous = None
    if os.environ['GITHUB_EVENT_NAME'] == 'push':
        mode = 'push'
        before = os.environ['BEFORE']
        run('git', 'merge-base', '--is-ancestor', before, 'HEAD')
        previous = json.loads(run('git', 'show', f'{before}:package.json'))['version']
    elif os.environ['GITHUB_EVENT_NAME'] == 'workflow_dispatch':
        mode = os.environ['OPERATION']
    else:
        raise ValueError('Unsupported release event')
    action = plan(current, mode, previous, os.environ.get('REQUESTED_VERSION'))
    if action == 'preview':
        current = version.version(version.ROOT, 'patch', dry_run=True)
    print(f'{action} {current}')
    with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as out:
        print(f'mode={action}\nversion={current}', file=out)


def package(folder, expected):
    numbers(expected)
    file = folder / f'{ID}-{expected}.vsix'
    digest = sha256(file.read_bytes()).hexdigest()
    with ZipFile(file) as archive:
        p = json.loads(archive.read('extension/package.json'))
    if f"{p['publisher']}.{p['name']}" != ID or p['version'] != expected:
        raise ValueError('Unexpected VSIX identity or version')
    if (folder / 'SHA256SUMS').read_bytes() != f'{digest}  {file.name}\n'.encode():
        raise ValueError('VSIX checksum mismatch')
    return file, digest


def remote_state(extension, expected, digest):
    if f"{extension['publisher']['publisherName']}.{extension['extensionName']}" != ID:
        raise ValueError('Unexpected Marketplace extension')
    # PublishedExtensionFlags: Public, Disabled, Unpublished, Locked, Hidden.
    if not extension['flags'] & 256 or extension['flags'] & (1 | 4096 | 16384 | 32768):
        raise ValueError('Marketplace listing is not public')
    versions = extension['versions']
    if max(numbers(v['version']) for v in versions) > numbers(expected):
        raise ValueError('Marketplace already has a newer version')
    matches = [v for v in versions if v['version'] == expected]
    if not matches:
        return 'new'
    if len(matches) != 1 or matches[0].get('targetPlatform') not in (None, 'universal'):
        raise ValueError('Expected one universal Marketplace package')
    release = matches[0]
    if not release['flags'] & 1:  # ExtensionVersionFlags.Validated
        return 'pending'
    props = {p['key']: p['value'] for p in release['properties']}
    if props.get('Microsoft.VisualStudio.Services.VsixSha256') != digest:
        raise ValueError('Marketplace checksum differs from the tested VSIX')
    return 'verified'


def marketplace(file, expected, digest, preview):
    def state():
        return remote_state(json.loads(run(VSCE, 'show', ID, '--json')), expected, digest)

    status = state()
    print(f'Marketplace {expected}: {status}', flush=True)
    if preview:
        if status != 'new':
            raise ValueError('Preview version is already in use')
        return
    if status == 'new':
        subprocess.run([VSCE, 'publish', '--oidc', '--packagePath', str(file)], check=True, timeout=180)
    # A retry after submission can resume validation without another upload.
    for attempt in range(41):
        if attempt:
            time.sleep(30)
            status = state()
        if status == 'verified':
            print('Marketplace validated the exact VSIX')
            return
    raise ValueError('Check Marketplace validation and retry the same release when ready')


def github_state(tag, commit, file, digest):
    refs = api(f'git/matching-refs/tags/{tag}')
    existing = next((r for r in refs if r['ref'] == f'refs/tags/{tag}'), None)
    if existing and existing['object']['sha'] != commit:
        raise ValueError('Tag belongs to another commit')
    latest = api('releases/latest')
    if numbers(latest['tag_name'].removeprefix('v')) > numbers(tag[1:]):
        raise ValueError('GitHub already has a newer release')
    if not existing:
        return 'new'
    release = api(f'releases/tags/{tag}')
    checksums = sha256((file.parent / 'SHA256SUMS').read_bytes()).hexdigest()
    assets = {a['name']: a['digest'] for a in release['assets']}
    if release['draft'] or release['prerelease'] or assets != {
        file.name: 'sha256:' + digest, 'SHA256SUMS': 'sha256:' + checksums
    }:
        raise ValueError('Existing GitHub release differs from this build')
    return 'verified'


def github(file, expected, digest, commit):
    tag = 'v' + expected
    if github_state(tag, commit, file, digest) == 'new':
        notes = Path('scripts/release-notes.md').read_text(encoding='utf-8').replace('@VERSION@', expected)
        subprocess.run(['gh', 'release', 'create', tag, '--repo', REPO, '--target', commit,
                        '--title', 'AI Session Dock ' + expected, '--notes-file', '-',
                        str(file), str(file.parent / 'SHA256SUMS')], input=notes, text=True, check=True, timeout=180)
        if github_state(tag, commit, file, digest) != 'verified':
            raise ValueError('Published tag was not found')
    print(f'GitHub {tag} verified')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', choices=['plan', 'preview', 'marketplace', 'github'])
    args = parser.parse_args()
    if os.environ['GITHUB_REPOSITORY'] != REPO or os.environ['GITHUB_REF'] != 'refs/heads/main':
        raise ValueError('Only the upstream main branch can release')
    if args.stage == 'plan':
        return select()
    expected = os.environ['RELEASE_VERSION']
    file, digest = package(Path('dist'), expected)
    commit = os.environ['GITHUB_SHA']
    if args.stage != 'preview' and version.version(version.ROOT) != expected:
        raise ValueError('Version mismatch in release commit')
    if args.stage == 'github':
        github(file, expected, digest, commit)
    else:
        print('GitHub:', github_state('v' + expected, commit, file, digest))
        marketplace(file, expected, digest, args.stage == 'preview')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError, KeyError) as error:
        sys.exit(f'Release stopped: {error}')
