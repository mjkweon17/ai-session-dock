'use strict';

const { constants } = require('node:fs');
const { lstat, open } = require('node:fs/promises');

async function openRegularFile(file) {
  // Windows lacks O_NOFOLLOW. Check the opened file against its directory
  // entry there. On POSIX, avoid a separate path lookup for every transcript.
  const before = constants.O_NOFOLLOW && constants.O_NONBLOCK ? null : await lstat(file);
  if (before && !before.isFile()) return;
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const after = await handle.stat();
    if (after.isFile() && after.size && (!before || (after.dev === before.dev && after.ino === before.ino))) {
      return { handle, stats: after };
    }
  } catch (error) {
    await handle.close();
    throw error;
  }
  await handle.close();
}

module.exports = { openRegularFile };
