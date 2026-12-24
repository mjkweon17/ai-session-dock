"""Exercise the VSIX checks on disposable source copies with synthetic inputs."""

import json
import re
import shutil
import sys
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import package as vsix


class PackagingTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        for name in vsix.SOURCES:
            path = self.root / name
            path.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(vsix.ROOT / name, path)

    def test_exact_archive_reproducible_with_examples_and_unrelated_files_excluded(self):
        (self.root / '.env').write_text('LOCAL_INPUT')
        (self.root / 'docs/local.txt').write_text('LOCAL_INPUT')
        with (self.root / 'README.md').open('a', encoding='utf-8') as readme:
            readme.write(r' user@example.org C:\Users\<username>\bin C:\\Users\\example\\bin')
        package = vsix.build(self.root)
        original = package.read_bytes()
        self.assertEqual(original, vsix.build(self.root).read_bytes())
        with ZipFile(package) as archive:
            self.assertIsNone(archive.testzip())
            self.assertCountEqual(archive.namelist(), [*vsix.ASSETS, vsix.MANIFEST, vsix.TYPES, vsix.DETAILS])
            for name in ['extension/src/privacy.js', 'extension/PRIVACY.md', 'extension/PRIVACY.ko.md']:
                self.assertTrue(archive.read(name).strip())
            for path, source in vsix.ASSETS.items():
                self.assertEqual(archive.read(path), (self.root / source).read_bytes())
                self.assertNotIn(b'LOCAL_INPUT', archive.read(path))

    def test_custom_publisher_and_name_are_supported_but_cannot_escape_destination(self):
        path = self.root / 'package.json'
        manifest = json.loads(path.read_text(encoding='utf-8'))
        manifest.update(publisher='custom-build', name='local-sidebar')
        path.write_text(json.dumps(manifest), encoding='utf-8')
        package = vsix.build(self.root)
        self.assertEqual(package.name, f'custom-build.local-sidebar-{manifest["version"]}.vsix')
        manifest['publisher'] = '../outside'
        path.write_text(json.dumps(manifest), encoding='utf-8')
        with self.assertRaises(vsix.PackageError):
            vsix.build(self.root)

    def test_reject_sensitive_text_without_echo_or_overwriting_previous_build(self):
        existing = vsix.build(self.root)
        original = existing.read_bytes()
        cases = [
            'sk-' + 'x' * 24, 'ghp_' + 'x' * 25, 'api_key=' + 'Y' * 16, 'Bearer ' + 'x' * 20,
            '-----BEGIN ' + 'PRIVATE KEY-----', 'contact' + '@private.example.org',
            '/home/' + 'synthetic-user/work', r'C:\Users\synthetic-user\work',
            r'\\synthetic-server\team\docs', '192.0.2.' + '13', '010-' + '0000-0000',
            '200101-' + '3000000', '11111111-' + '1111-4111-8111-111111111111',
        ]
        for index, value in enumerate(cases):
            with self.subTest(index=index):
                (self.root / 'LICENSE').write_text(value, encoding='utf-8')
                with self.assertRaises(vsix.PackageError) as issue:
                    vsix.build(self.root)
                self.assertNotIn(value, str(issue.exception))
                self.assertEqual(existing.read_bytes(), original)
        self.assertEqual(list(self.root.glob('*.vsix')), [existing])

    def test_identifies_escaped_values_in_json(self):
        path = self.root / 'package.nls.ko.json'
        for content in [r'{"field":"account\u0040private.example.org"}',
                        '{"field":"account' + '@private.example.org","field":"duplicate"}']:
            path.write_text(content)
            with self.assertRaisesRegex(vsix.PackageError, 'email address'):
                vsix.build(self.root)

    def test_unreviewed_script_and_missing_document_block_output(self):
        path = self.root / 'src/locales/unreviewed.js'
        path.write_text('void 0')
        with self.assertRaisesRegex(vsix.PackageError, 'Unreviewed'):
            vsix.build(self.root)
        path.unlink()
        (self.root / 'PRIVACY.ko.md').unlink()
        with self.assertRaisesRegex(vsix.PackageError, 'Missing'):
            vsix.build(self.root)
        self.assertFalse(list(self.root.glob('*.vsix')))

    def test_linked_file_and_parent_directory_block_output(self):
        path = self.root / 'src/extension.js'
        saved = path.rename(self.root / 'saved')
        try:
            path.symlink_to(saved)
        except OSError:
            self.skipTest('Symlinks not permitted on this host')
        with self.assertRaisesRegex(vsix.PackageError, 'Linked'):
            vsix.build(self.root)
        path.unlink()
        saved.rename(path)
        locales = self.root / 'src/locales'
        moved = locales.rename(self.root / 'moved')
        locales.symlink_to(moved, target_is_directory=True)
        with self.assertRaisesRegex(vsix.PackageError, 'Linked'):
            vsix.build(self.root)

    def test_marketplace_metadata_matches_the_extension(self):
        with ZipFile(vsix.build(self.root)) as archive:
            p = json.loads(archive.read('extension/package.json'))
            nls = json.loads(archive.read('extension/package.nls.json'))
            metadata = ET.fromstring(archive.read(vsix.MANIFEST)).find('{*}Metadata')
            identity = metadata.find('{*}Identity')
            self.assertEqual(identity.get('Publisher'), p['publisher'])
            self.assertEqual(identity.get('Id'), p['name'])
            self.assertEqual(identity.get('Version'), p['version'])
            for page in (vsix.DETAILS, 'extension/README.ko.md'):
                self.assertIn(f"`{p['publisher']}.{p['name']}`", archive.read(page).decode())
            self.assertEqual(metadata.findtext('{*}DisplayName'), p['displayName'])
            self.assertEqual(metadata.findtext('{*}Description'), nls['description'])
            self.assertEqual(metadata.findtext('{*}Tags'), ','.join(p['keywords']))
            self.assertEqual(metadata.findtext('{*}Categories'), ','.join(p['categories']))
            self.assertEqual(metadata.findtext('{*}GalleryFlags'), 'Public')
            self.assertEqual(metadata.findtext('{*}License'), 'extension/LICENSE.txt')
            self.assertEqual(metadata.findtext('{*}Icon'), 'extension/' + p['icon'])
            props = {item.get('Id'): item.get('Value') for item in metadata.findall('.//{*}Property')}
            repo = p['repository']['url']
            links = {'Source': repo, 'GitHub': repo, 'Getstarted': repo,
                     'Support': p['bugs']['url'], 'Learn': p['homepage']}
            for key, value in links.items():
                self.assertEqual(props['Microsoft.VisualStudio.Services.Links.' + key], value)
            self.assertEqual(props['Microsoft.VisualStudio.Services.Content.Pricing'], 'Free')
            self.assertEqual(props['Microsoft.VisualStudio.Code.Engine'], p['engines']['vscode'])

    def test_vsce_file_list_cannot_widen_the_reviewed_package(self):
        path = self.root / 'package.json'
        p = json.loads(path.read_text(encoding='utf-8'))
        p['files'].append('out/**')
        path.write_text(json.dumps(p), encoding='utf-8')
        with self.assertRaisesRegex(vsix.PackageError, 'file list'):
            vsix.build(self.root)

    def test_marketplace_rejects_invalid_publisher_and_insecure_links(self):
        path = self.root / 'package.json'
        p = json.loads(path.read_text(encoding='utf-8'))
        for change in [{'publisher': 'wrong_id'}, {'homepage': 'http://example.org'},
                       {'bugs': {'url': 'file:///not-public'}}]:
            with self.subTest(change=change), self.assertRaises(vsix.PackageError):
                path.write_text(json.dumps({**p, **change}), encoding='utf-8')
                vsix.build(self.root)

    def test_marketplace_links_and_offline_documentation(self):
        with ZipFile(vsix.build(self.root)) as archive:
            manifest = ET.fromstring(archive.read(vsix.MANIFEST))
            details = manifest.find('.//{*}Asset[@Type="Microsoft.VisualStudio.Services.Content.Details"]')
            self.assertEqual(details.get('Path'), vsix.DETAILS)
            types = ET.fromstring(archive.read(vsix.TYPES))
            self.assertEqual(types.find('{*}Default[@Extension="gif"]').get('ContentType'), 'image/gif')
            gallery = archive.read(vsix.DETAILS).decode()
            self.assertIn('https://raw.githubusercontent.com/mjkweon17/ai-session-dock/main/docs/demo-en.gif', gallery)
            self.assertIn('/blob/main/docs/guide.md#tool-detection', gallery)
            self.assertIn('/blob/main/README.ko.md', gallery)
            self.assertIn('/blob/main/PRIVACY.md', gallery)
            self.assertIn('](#faq)', gallery)
            settings = json.loads(archive.read('extension/package.json'))['contributes']['configuration']['properties']
            for name in ['docs/guide.md', 'docs/guide.ko.md']:
                guide = archive.read('extension/' + name).decode()
                for key in settings:
                    self.assertIn(f'`{key}`', guide, name)
            links = r'(?:\]\(|(?:src|href)=")([^\s")]+)'
            for url in re.findall(links, gallery):
                self.assertTrue(url.startswith(('https://', '#')), url)
            for source in (name for name in vsix.SOURCES if name.endswith('.md')):
                content = archive.read('extension/' + source).decode()
                for url in re.findall(links, content):
                    if not url.startswith(('https://', '#')):
                        target = (self.root / source).parent / url.split('#', 1)[0]
                        self.assertIn('extension/' + target.resolve().relative_to(self.root).as_posix(),
                                      archive.namelist(), (source, url))

    def test_rejects_broken_gallery_image_and_unreviewed_gif(self):
        readme = self.root / 'README.md'
        original = readme.read_bytes()
        readme.write_bytes(original + b'\n![missing](docs/missing.png)\n')
        with self.assertRaisesRegex(vsix.PackageError, 'Unknown local link'):
            vsix.build(self.root)
        readme.write_bytes(original)
        gif = self.root / 'docs/demo.gif'
        gif.write_bytes(gif.read_bytes() + b'private comment')
        with self.assertRaisesRegex(vsix.PackageError, 'Image review'):
            vsix.build(self.root)

    def test_unreviewed_png_and_metadata_block_output(self):
        path = self.root / 'docs/sidebar.png'
        original = path.read_bytes()
        path.write_bytes((self.root / 'media/icon.png').read_bytes())
        with self.assertRaisesRegex(vsix.PackageError, 'Image review'):
            vsix.build(self.root)
        path.write_bytes(original[:8] + b'\0\0\0\0tEXt' + original[8:])
        with self.assertRaisesRegex(vsix.PackageError, 'PNG metadata'):
            vsix.build(self.root)

    def test_archive_rechecked_after_assembly(self):
        package = vsix.build(self.root)
        with ZipFile(package) as archive:
            expected = {name: archive.read(name) for name in archive.namelist()}
            entries = archive.infolist()
        altered = BytesIO()
        with ZipFile(altered, 'w') as archive:
            for entry in entries:
                data = expected[entry.filename]
                if entry.filename == 'extension/src/privacy.js':
                    data += b'\n// /Users/synthetic-user/private'
                archive.writestr(entry, data)
        with self.assertRaisesRegex(vsix.PackageError, 'machine path'):
            vsix.check_archive(altered.getvalue(), expected)
        extra = BytesIO(package.read_bytes())
        with ZipFile(extra, 'a') as archive:
            archive.writestr('extra.txt', 'unlisted')
        with self.assertRaisesRegex(vsix.PackageError, 'archive entry'):
            vsix.check_archive(extra.getvalue(), expected)


if __name__ == '__main__':
    unittest.main()
