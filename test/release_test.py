"""Exercise release decisions without invoking git, gh, vsce or a network service."""

from hashlib import sha256
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import release


VERSION, OLD, TAG = '1.10.0', '1.9.9', 'v1.10.0'
COMMIT = 'a' * 40


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name)
        publisher, name = release.ID.split('.')
        file = folder / f'{release.ID}-{VERSION}.vsix'
        with ZipFile(file, 'w') as archive:
            archive.writestr('extension/package.json', json.dumps(dict(publisher=publisher, name=name, version=VERSION)))
        self.sums = folder / 'SHA256SUMS'
        self.digest = sha256(file.read_bytes()).hexdigest()
        self.sums.write_bytes(f'{self.digest}  {file.name}\n'.encode())
        self.args = (file, VERSION, self.digest)
        self.listing = dict(publisher=dict(publisherName=publisher), extensionName=name, flags=260)
        self.refs = [dict(ref=f'refs/tags/{TAG}', object=dict(sha=COMMIT))]
        self.latest = dict(tag_name='v' + OLD)
        self.published = dict(draft=False, prerelease=False, assets=[
            dict(name=file.name, digest='sha256:' + self.digest),
            dict(name=self.sums.name, digest='sha256:' + sha256(self.sums.read_bytes()).hexdigest())])
        for key, target in [('read', 'release.subprocess.check_output'), ('write', 'release.subprocess.run'),
                            ('sleep', 'release.time.sleep')]:
            mock = patch(target)
            self.addCleanup(mock.stop)
            setattr(self, key, mock.start())

    def test_version_decisions(self):
        self.assertEqual(release.plan(OLD, 'push', OLD), 'ci')
        self.assertEqual(release.plan(VERSION, 'push', OLD), 'publish')
        self.assertEqual(release.plan(VERSION, 'preview'), 'preview')
        self.assertEqual(release.plan(VERSION, 'verify-auth'), 'verify-auth')
        self.assertEqual(release.plan(VERSION, 'publish', requested=VERSION), 'publish')
        for args in [(OLD, 'push', VERSION), (VERSION, 'publish'), (VERSION, 'publish', None, OLD)]:
            with self.subTest(args=args), self.assertRaises(ValueError):
                release.plan(*args)

    def test_package_requires_matching_checksum(self):
        self.assertEqual(release.package(self.sums.parent, VERSION), (self.args[0], self.digest))
        self.sums.write_bytes(b'invalid')
        with self.assertRaises(ValueError):
            release.package(self.sums.parent, VERSION)

    def listing_for(self, version=VERSION, flags=1, digest=None):
        properties = [dict(key='Microsoft.VisualStudio.Services.VsixSha256', value=digest or self.digest)]
        return json.dumps(dict(self.listing, versions=[dict(version=version, flags=flags, properties=properties)]))

    def test_preview_and_retries_never_upload(self):
        new, pending, verified = self.listing_for(OLD), self.listing_for(flags=0), self.listing_for()
        self.read.side_effect = [new, pending, verified, verified]
        release.marketplace(*self.args, preview=True)
        release.marketplace(*self.args, preview=False)
        release.marketplace(*self.args, preview=False)
        self.sleep.assert_called_once()
        self.write.assert_not_called()

    def test_new_version_uploads_once_then_waits_for_validation(self):
        self.read.side_effect = [self.listing_for(OLD), self.listing_for(flags=0), self.listing_for()]
        release.marketplace(*self.args, preview=False)
        self.write.assert_called_once()
        self.assertEqual(self.write.call_args.args[0],
                         [release.VSCE, 'publish', '--oidc', '--packagePath', str(self.args[0])])

    def test_verification_on_final_poll_completes_without_upload(self):
        self.read.side_effect = [self.listing_for(flags=0)] * 40 + [self.listing_for()]
        release.marketplace(*self.args, preview=False)
        self.assertEqual(self.sleep.call_count, 40)
        self.write.assert_not_called()

    def test_missing_listing_conflict_and_downgrade_fail_closed(self):
        for data in ['undefined', self.listing_for(digest='wrong'), self.listing_for('1.11.0')]:
            self.read.return_value = data
            with self.subTest(data=data), self.assertRaises(ValueError):
                release.marketplace(*self.args, preview=False)
        self.write.assert_not_called()

    def test_pending_timeout_and_claimed_preview_do_not_publish(self):
        self.read.return_value = self.listing_for(flags=0)
        for preview in (True, False):
            with self.subTest(preview=preview), self.assertRaises(ValueError):
                release.marketplace(*self.args, preview=preview)
        self.write.assert_not_called()

    @patch('release.api')
    def test_github_published_retry_or_conflict(self, api):
        api.side_effect = [self.refs, self.latest, self.published]
        release.github(*self.args, COMMIT)
        wrong_digest = [dict(asset, digest='sha256:invalid') for asset in self.published['assets']]
        conflicts = [
            ('b' * 40, [self.refs]),
            (COMMIT, [[], dict(tag_name='v2.0.0')]),
            (COMMIT, [self.refs, self.latest, dict(self.published, draft=True)]),
            (COMMIT, [self.refs, self.latest, dict(self.published, assets=wrong_digest)]),
            (COMMIT, [self.refs, self.latest, dict(self.published, assets=self.published['assets'][:1])]),
        ]
        for commit, responses in conflicts:
            api.side_effect = responses
            with self.subTest(responses=responses), self.assertRaises(ValueError):
                release.github(*self.args, commit)
        self.write.assert_not_called()

    @patch('release.api')
    def test_github_creates_exact_tag_then_verifies_assets(self, api):
        api.side_effect = [[dict(ref=f'refs/tags/{TAG}1')], self.latest, self.refs, self.latest, self.published]
        with patch.object(Path, 'read_text', return_value='@VERSION@'):
            release.github(*self.args, COMMIT)
        self.write.assert_called_once()
        command = self.write.call_args.args[0]
        self.assertEqual(command[:4], ['gh', 'release', 'create', TAG])
        self.assertEqual(command[command.index('--target') + 1], COMMIT)
        self.assertEqual(command[-2:], [str(self.args[0]), str(self.sums)])
        self.assertEqual(api.call_args.args, (f'releases/tags/{TAG}',))


if __name__ == '__main__':
    unittest.main()
