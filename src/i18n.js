'use strict';

const en = require('./locales/en.json');
const ko = require('./locales/ko.json');
const catalogs = { en, ko: { ...en, ...ko } };

// VS Code runs one extension host per window. Workers send message keys back
// to the host so a language change also applies to requests already in flight.
let current = 'en';

function resolveLanguage(setting, displayLanguage) {
  if (setting === 'en' || setting === 'ko') return setting;
  return /^ko(?:[-_]|$)/i.test(displayLanguage || '') ? 'ko' : 'en';
}

function setLanguage(setting, displayLanguage) {
  const next = resolveLanguage(setting, displayLanguage);
  const changed = current !== next;
  current = next;
  return changed;
}

function getLanguage() { return current; }

function messagesFor(language) {
  return language === 'ko' ? catalogs.ko : catalogs.en;
}

function t(key, values = {}) {
  const message = messagesFor(current)[key];
  if (typeof message !== 'string') throw new Error('Unknown translation key ' + key);
  return message.replace(/\{(\w+)\}/g, (_, name) => values[name]);
}

// Only errors constructed from the shipped catalog may be shown verbatim.
class LocalizedError extends Error {
  constructor(key) {
    super(t(key));
    this.key = key;
  }
}

module.exports = { resolveLanguage, setLanguage, getLanguage, messagesFor, t, LocalizedError };
