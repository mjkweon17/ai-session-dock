"""Build a VSIX from reviewed inputs, and check the final archive before publishing it locally."""

import json
import re
import sys
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape, quoteattr
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
# Refresh a digest only after reviewing the pixels and confirming the accounts and sessions are fictional.
REVIEWED_PNG = {
    'docs/banner-en.png': 'bcebdc5d58d308439ad20385642cb3baa43465764501ad0af13caeab05487771',
    'docs/banner.png': '7b45ec925e5650d2bd968283f04f18037d5e4b6d0a035f58a5ab2fb4bcede588',
    'docs/mcp-en.png': 'be0d1ad3a09990be0114db0fb9fbb4dfe9c893644826ed6065c4971999ac53b0',
    'docs/mcp.png': '2f4afd6c5f0837a9d17eda7e275210e5012b908c868b15c024a3d05bd39177bc',
    'docs/sidebar-en.png': '55a8f75291319fe2ed1e28c8ab99f0d47e671666e09ab30fe74b1fcbff75e0f8',
    'docs/sidebar.png': 'e505a79368bb060c7c7904227de8c61af75ad20217c07abde72dccf7f0684317',
    'docs/usage-en.png': 'c338f8245bf585e3ec1bb4df9ec9fe7dd53d0906accaf47c34625a5cde6d965d',
    'docs/usage.png': '3de658a62634898e3aecbb48661a3e649b64208aa0c60577f8451217cc4d3b79',
    'media/icon.png': '1614e173e92698ac1ed4416ea665f45b573e02eda346e7fce051bd174f292afa',
}
REVIEWED_GIF = {
    'docs/demo-en.gif': '0d2cec436779ec4f58ef7143178de1d25c4e8cd7617124b0599b29299fafb631',
    'docs/demo.gif': '69d7641c04fc48292233950f02cb86baa78dbeb39a069aaa6f2123ceb5a314d5',
}
SOURCES = (
    'docs/guide.md', 'docs/guide.ko.md',
    'LICENSE', 'README.md', 'README.ko.md', 'PRIVACY.md', 'PRIVACY.ko.md',
    'package.json', 'package.nls.json', 'package.nls.ko.json',
    'src/locales/en.json', 'src/locales/ko.json',
    'src/activity.js', 'src/claude-activity.js', 'src/claude-mcp.js', 'src/claude-transcripts.js',
    'src/claude-worker.js', 'src/claude-usage.js', 'src/claude.js', 'src/codex-activity.js', 'src/codex-mcp.js',
    'src/codex.js', 'src/controller.js', 'src/extension.js', 'src/i18n.js', 'src/local-file.js',
    'src/mcp.js', 'src/model.js', 'src/open.js', 'src/page.js', 'src/privacy.js', 'src/runtime.js',
    'src/setup.js', 'src/sidebar.js', 'src/tabs.js', 'src/usage.js',
    'media/sessions.svg', 'media/ui.html', 'media/ui.css', 'media/ui.js', 'media/i18n.js',
    'media/search-title.js', 'media/usage.js', 'media/mcp.js', *REVIEWED_PNG, *REVIEWED_GIF,
)
ASSETS = {'extension/' + ('LICENSE.txt' if name == 'LICENSE' else name): name for name in SOURCES}
MANIFEST = 'extension.vsixmanifest'
TYPES = '[Content_Types].xml'
DETAILS = 'extension/marketplace.md'

PATTERNS = {
    'private key': r'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----',
    'provider credential': (
        r'\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|ASIA)[a-z0-9_-]{16,}'
        r'|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}'
        r'|\b(?:Bearer|Basic)\s+[a-z0-9._~+/=-]{10,}'
        r'|://[^\s:/@]+:[^\s/@]+@'
    ),
    'credential assignment': (
        r'''(?:api[_-]?key|password|secret|token|private[_-]?key)["']?\s*[:=]\s*["']?[a-z0-9_+./=-]{10,}'''
    ),
    'machine path': (
        r'[/\\]+(?:home|users)[/\\]+(?!(?:<[\w -]+>|example)(?=[/\\]))[\w.@-]+'
        r'|[/\\](?:root|tmp|private/tmp)[/\\][\w.-]+'
        r'|(?<![:\\])\\\\+[\w.-]+\\+[\w.-]+\\+'
    ),
    'email address': r'[\w.%+-]{1,64}@(?!(?:example\.(?:com|org|net)|[\w.-]+\.(?:example|invalid|test))\b(?!\.\w))'
                     r'[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}',
    'IP address': r'(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])',
    'phone or identity number': (
        r'(?<!\d)(?:(?:\+82[ .-]?|0)1[016789][ .-]?\d{3,4}[ .-]?\d{4}'
        r'|\d{2}(?:0[1-9]|1[012])(?:0[1-9]|[12]\d|3[01])-?[1-8]\d{6})(?!\d)'
    ),
    'session identifier': r'\b(?!00000000-0000-4000-8000-000000000000\b)[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b',
}


class PackageError(Exception):
    """Only fixed diagnostics and reviewed relative filenames may appear in build output."""


def read_inputs(root):
    for folder in ('src', 'media', 'docs'):
        directory = root / folder
        if directory.is_symlink():
            raise PackageError('Linked asset directory')
        for path in directory.rglob('*'):
            if path.is_symlink():
                raise PackageError('Linked asset')
            if path.suffix.lower() in {'.js', '.cjs', '.mjs'} and path.relative_to(root).as_posix() not in SOURCES:
                raise PackageError('Unreviewed JavaScript file')
    files = {}
    for dest, name in ASSETS.items():
        path = root / name
        if path.is_symlink() or not path.is_file() or path.resolve() != path:
            raise PackageError(f'Missing or linked input in {name}')
        files[dest] = path.read_bytes()
    return files


def check_png(name, data):
    offset = 8
    while offset < len(data):
        if data[offset + 4:offset + 8] not in {b'IHDR', b'IDAT', b'IEND'}:
            raise PackageError(f'PNG metadata or unexpected chunk in {name}')
        offset += 12 + int.from_bytes(data[offset:offset + 4], 'big')
    if offset != len(data) or sha256(data).hexdigest() != REVIEWED_PNG[name]:
        raise PackageError(f'Image review required for {name}')


def marketplace_details(readme, repository):
    """Give the gallery HTTPS links while keeping local README assets usable offline."""
    project = repository.removesuffix('.git')
    if not re.fullmatch(r'https://github\.com/[\w.-]+/[\w.-]+', project):
        raise PackageError('Invalid Marketplace repository')
    raw = project.replace('https://github.com/', 'https://raw.githubusercontent.com/')

    def link(match):
        prefix, target = match.groups()
        if target.startswith(('#', 'https://')):
            return match.group()
        name = target.split('#', 1)[0]
        if name in REVIEWED_PNG or name in REVIEWED_GIF:
            return f'{prefix}{raw}/main/{target}'
        if name in SOURCES and name.endswith('.md'):
            return f'{prefix}{project}/blob/main/{target}'
        raise PackageError('Unknown local link in README.md')

    refs = r'(\]\(|(?:src|href)=")([^\s")]+)'
    return re.sub(refs, link, readme.decode('utf-8')).encode('utf-8')


def check_archive(payload, inputs):
    expected = set(ASSETS) | {TYPES, MANIFEST, DETAILS}
    with ZipFile(BytesIO(payload)) as archive:
        if archive.comment or len(archive.infolist()) != len(expected) or set(archive.namelist()) != expected:
            raise PackageError('Unexpected, duplicate, or missing archive entry')
        for entry in archive.infolist():
            if entry.extra or entry.comment or entry.external_attr >> 16 != 0o100644:
                raise PackageError('Unexpected archive metadata')
            name = entry.filename
            data = archive.read(entry)
            source = ASSETS.get(name)
            if source in REVIEWED_PNG:
                check_png(source, data)
            elif source in REVIEWED_GIF:
                if sha256(data).hexdigest() != REVIEWED_GIF[source]:
                    raise PackageError(f'Image review required for {source}')
            else:
                text = data.decode('utf-8')
                if not text.strip() or '\0' in text:
                    raise PackageError(f'Empty or invalid text in {name}')
                if name.endswith('.json'):
                    text += '\n' + json.dumps(json.loads(text), ensure_ascii=False)
                for kind, pattern in PATTERNS.items():
                    if re.search(pattern, text, re.IGNORECASE):
                        raise PackageError(f'Possible {kind} in {name}')
            if data != inputs[name]:
                raise PackageError(f'Archive content mismatch in {name}')


def build(root=ROOT):
    root = root.resolve()
    inputs = read_inputs(root)
    p = json.loads(inputs['extension/package.json'])
    nls = json.loads(inputs['extension/package.nls.json'])
    name, publisher, version = p['name'], p['publisher'], p['version']
    if not all(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9-]*', part) for part in (name, publisher)):
        raise PackageError('Invalid package identity')
    # vsce always includes the manifest and README. Check its other inputs
    # against our reviewed list so a direct vsce build cannot silently diverge.
    if sorted(p['files']) != sorted(set(SOURCES) - {'package.json', 'README.md'}):
        raise PackageError('Unexpected Marketplace file list')
    if not re.fullmatch(r'\d+\.\d+\.\d+(?:[-+][\w.+-]+)?', version) or p['icon'] != 'media/icon.png':
        raise PackageError('Invalid package version or icon')
    icon_asset = 'extension/media/icon.png'
    repository = p['repository']['url']
    inputs[DETAILS] = marketplace_details(inputs['extension/README.md'], repository)
    for url in (p['bugs']['url'], p['homepage']):
        parts = urlsplit(url)
        if parts.scheme != 'https' or not parts.hostname or parts.username is not None or re.search(r'\s', url):
            raise PackageError('Invalid Marketplace link')
    banner = p['galleryBanner']
    manifest = f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{name}" Version="{version}" Publisher="{publisher}"/>
    <DisplayName>{escape(p['displayName'])}</DisplayName>
    <Description xml:space="preserve">{escape(nls['description'])}</Description>
    <Tags>{escape(','.join(p['keywords']))}</Tags>
    <Categories>{escape(','.join(p['categories']))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value={quoteattr(p['engines']['vscode'])}/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.EnabledApiProposals" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true"/>
      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value={quoteattr(repository)}/>
      <Property Id="Microsoft.VisualStudio.Services.Links.Getstarted" Value={quoteattr(repository)}/>
      <Property Id="Microsoft.VisualStudio.Services.Links.GitHub" Value={quoteattr(repository)}/>
      <Property Id="Microsoft.VisualStudio.Services.Links.Support" Value={quoteattr(p['bugs']['url'])}/>
      <Property Id="Microsoft.VisualStudio.Services.Links.Learn" Value={quoteattr(p['homepage'])}/>
      <Property Id="Microsoft.VisualStudio.Services.Branding.Color" Value={quoteattr(banner['color'])}/>
      <Property Id="Microsoft.VisualStudio.Services.Branding.Theme" Value={quoteattr(banner['theme'])}/>
      <Property Id="Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown" Value="true"/>
      <Property Id="Microsoft.VisualStudio.Services.Content.Pricing" Value="Free"/>
    </Properties>
    <License>extension/LICENSE.txt</License>
    <Icon>{icon_asset}</Icon>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="{DETAILS}" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="{icon_asset}" Addressable="true"/>
  </Assets>
</PackageManifest>'''
    types = '''<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="vsixmanifest" ContentType="text/xml"/>
  <Default Extension="js" ContentType="application/javascript"/>
  <Default Extension="json" ContentType="application/json"/>
  <Default Extension="css" ContentType="text/css"/>
  <Default Extension="svg" ContentType="image/svg+xml"/>
  <Default Extension="html" ContentType="text/html"/>
  <Default Extension="md" ContentType="text/markdown"/>
  <Default Extension="txt" ContentType="text/plain"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="gif" ContentType="image/gif"/>
</Types>'''
    for filename, document in [(MANIFEST, manifest), (TYPES, types)]:
        ET.fromstring(document)
        inputs[filename] = document.encode('utf-8')
    buffer = BytesIO()
    with ZipFile(buffer, 'w') as archive:
        for filename, data in inputs.items():
            entry = ZipInfo(filename)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED)
    payload = buffer.getvalue()
    check_archive(payload, inputs)
    output = root / f'{publisher}.{name}-{version}.vsix'
    if output.is_symlink():
        raise PackageError('Linked output file')
    with TemporaryDirectory(dir=root) as folder:
        temporary = Path(folder) / 'checked.vsix'
        temporary.write_bytes(payload)
        temporary.replace(output)
    return output


if __name__ == '__main__':
    try:
        print(build().name)
    except PackageError as error:
        sys.exit(f'Package check failed. {error}.')
    except (BadZipFile, ET.ParseError, OSError, AttributeError, KeyError, TypeError, ValueError):
        sys.exit('Package check failed. Verify package metadata, input encoding and file permissions.')
