"""Test local version changes only in temporary source trees."""

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import version


class VersionTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        for name in version.FIELDS:
            shutil.copyfile(version.ROOT / name, self.root / name)
        self.current = version.version(self.root)

    def snapshot(self):
        return {p.name: p.read_bytes() for p in self.root.iterdir() if p.is_file()}

    def test_cli_check_and_preview_leave_files_unchanged(self):
        scripts = self.root / 'scripts'
        scripts.mkdir()
        tool = scripts / 'version.py'
        shutil.copyfile(version.ROOT / 'scripts/version.py', tool)
        before = self.snapshot()
        major = int(self.current.split('.')[0])
        for args, expected in [(['--check'], self.current), (['major', '--dry-run'], f'{major + 1}.0.0')]:
            result = subprocess.check_output([sys.executable, '-B', str(tool), *args], text=True)
            self.assertEqual(result.strip(), expected)
        self.assertEqual(before, self.snapshot())

    def test_bump_changes_only_the_version_fields_and_resets_lower_parts(self):
        for path in self.root.iterdir():
            data = path.read_bytes().replace(self.current.encode(), b'2.9.19', 1)
            if path.suffix == '.md':
                data = data.replace(b'\n', b'\r\n') + b'\r\nPrevious release 2.9.19'
            path.write_bytes(data)
        for part, expected in [('patch', '2.9.20'), ('minor', '2.10.0'), ('major', '3.0.0')]:
            before = self.snapshot()
            old = version.version(self.root)
            self.assertEqual(version.version(self.root, part), expected)
            self.assertEqual(version.version(self.root), expected)
            self.assertEqual(self.snapshot(), {k: v.replace(old.encode(), expected.encode(), 1)
                                               for k, v in before.items()})

    def test_invalid_or_inconsistent_versions_fail_before_writing(self):
        original = self.snapshot()
        for bad in [b'01.2.3', b'1.02.3', b'1.2.03', b'1.2.3-rc.1', b'1.2.3+build', b'1.2', b'1.2.3.4']:
            for name, content in original.items():
                (self.root / name).write_bytes(content.replace(self.current.encode(), bad, 1))
            before = self.snapshot()
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                version.version(self.root, 'minor')
            self.assertEqual(self.snapshot(), before)
        for name, content in original.items():
            (self.root / name).write_bytes(content)
        notice = self.root / 'PRIVACY.ko.md'
        notice.write_bytes(notice.read_bytes().replace(self.current.encode(), b'99.0.1', 1))
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, 'mismatch'):
            version.version(self.root, 'patch')
        self.assertEqual(self.snapshot(), before)

    def test_linked_notice_is_left_alone(self):
        path = self.root / 'PRIVACY.md'
        target = path.rename(self.root / 'target')
        try:
            path.symlink_to(target)
        except OSError:
            self.skipTest('Symlinks unavailable')
        before = self.snapshot()
        with self.assertRaisesRegex(ValueError, 'linked'):
            version.version(self.root, 'patch')
        self.assertTrue(path.is_symlink())
        self.assertEqual(self.snapshot(), before)

    def test_interrupted_replace_restores_previous_files(self):
        original = Path.replace

        def fail_last(path, target):
            if path.name == 'PRIVACY.ko.md':
                raise PermissionError('locked')
            return original(path, target)

        before = self.snapshot()
        with patch.object(Path, 'replace', fail_last), self.assertRaises(PermissionError):
            version.version(self.root, 'major')
        self.assertEqual(self.snapshot(), before)


if __name__ == '__main__':
    unittest.main()
