from pathlib import Path
import json
from zipfile import ZipFile,ZIP_DEFLATED
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape
root=Path(__file__).resolve().parents[1]
p=json.loads((root/'package.json').read_text())
name=p['name']
version=p['version']
publisher=p['publisher']
manifest=f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{name}" Version="{version}" Publisher="{publisher}"/>
    <DisplayName>{escape(p['displayName'])}</DisplayName>
    <Description xml:space="preserve">{escape(p['description'])}</Description>
    <Categories>Other</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{p['engines']['vscode']}"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true"/>
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>
  </Assets>
</PackageManifest>'''
types='''<?xml version="1.0" encoding="utf-8"?>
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
</Types>'''
for doc in [manifest,types]:
 ET.fromstring(doc)
out=root/f'{publisher}.{name}-{version}.vsix'
with ZipFile(out,'w',compression=ZIP_DEFLATED) as z:
 z.writestr('[Content_Types].xml',types)
 z.writestr('extension.vsixmanifest',manifest)
 z.write(root/'LICENSE','extension/LICENSE.txt')
 files = [root/'package.json',root/'README.md',root/'README.ko.md',root/'docs/sidebar.png',*sorted((root/'src').glob('*.js'))]
 files += [root/'media'/f for f in ('sessions.svg','ui.html','ui.css','ui.js','search-title.js','usage.js','mcp.js')]
 for child in files:
  z.write(child,'extension/'+child.relative_to(root).as_posix())
with ZipFile(out) as z:
 assert z.testzip() is None
 print(out,z.namelist())
