'use strict';

const locale = document.documentElement.lang === 'ko' ? 'ko-KR' : 'en-US';
const t = (() => {
  const messages = JSON.parse(document.getElementById('translations').textContent);
  return (key, values = {}) => messages[key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
})();
