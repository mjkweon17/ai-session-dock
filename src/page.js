'use strict';

const path = require('node:path');
const { readFileSync } = require('node:fs');
const { randomBytes } = require('node:crypto');

// Use the installed providers' icons as images. Never embed their SVG markup in the document.
function icon(provider, dir, file) {
  if (!dir) return '';
  try {
    const data = readFileSync(path.join(dir, 'resources', file), 'base64');
    return '.' + provider + ' .logo { mask: url(data:image/svg+xml;base64,' + data +
      ') center/contain no-repeat; background: currentColor; } .' + provider + ' .logo::after { content: none; }';
  } catch { return ''; }
}

function page({ mediaPath, url, cspSource, codex, claude }) {
  const values = {
    nonce: randomBytes(18).toString('hex'),
    cspSource,
    css: url('ui.css'),
    script: url('ui.js'),
    searchTitle: url('search-title.js'),
    usage: url('usage.js'),
    mcp: url('mcp.js'),
    icons: icon('codex', codex, 'blossom-black.svg') + icon('claude', claude, 'claude-logo.svg')
  };
  return readFileSync(path.join(mediaPath, 'ui.html'), 'utf8')
    .replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]);
}

module.exports = { page };
