'use strict';

const titleGraphemes = new Intl.Segmenter('ko', { granularity: 'grapheme' });
const titleCanvas = document.createElement('canvas').getContext('2d');
let titleFontReady = false;

function measureTitle(text) {
  // Detached rows share the body's font. Read styles only once per render batch.
  if (!titleFontReady) {
    const style = getComputedStyle(document.body);
    titleCanvas.font = '500 ' + style.fontSize + ' ' + style.fontFamily;
    titleFontReady = true;
    queueMicrotask(() => { titleFontReady = false; });
  }
  return titleCanvas.measureText(text).width;
}

function compactTitlePrefix(before, budget, segments) {
  if (measureTitle(before) <= budget) return before;
  if (budget < measureTitle('… ')) return '';
  const first = before.match(/^\S+\s+/u)?.[0];
  const lead = first && measureTitle(first + '… ') <= budget * 0.6 ? first + '… ' : '… ';
  const room = budget - measureTitle(lead);

  // Keep the nearest complete words. Long issue IDs and paths may have no spaces.
  let low = 0, high = before.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const start = segments.containing(mid).index;
    if (measureTitle(before.slice(start)) <= room) high = mid;
    else low = mid + 1;
  }
  let tail = before.slice(low);
  if (low && /\S/u.test(before[low - 1])) tail = tail.replace(/^\S+\s+/u, '');
  return lead + tail.trimStart();
}

function paintSearchTitle(node, title, query, maxWidth) {
  if (!query) {
    if (node.firstElementChild || node.textContent !== title) node.textContent = title;
    return;
  }
  const text = title.normalize();
  const folded = text.toLowerCase();
  const index = folded.indexOf(query);
  if (index < 0) { node.textContent = title; return; }
  let start = index, end = index + query.length;
  // A lowercase mapping can expand a character, e.g. İ becomes i + combining dot.
  if (folded.length !== text.length) {
    let offset = 0, lowerOffset = 0;
    for (const ch of text) {
      if (lowerOffset <= index) start = offset;
      offset += ch.length;
      lowerOffset += ch.toLowerCase().length;
      if (lowerOffset >= end) { end = offset; break; }
    }
  }
  const segments = titleGraphemes.segment(text);
  start = segments.containing(start).index;
  const last = segments.containing(end - 1);
  end = last.index + last.segment.length;
  const mark = document.createElement('mark');
  mark.textContent = text.slice(start, end);
  let before = text.slice(0, start);
  const after = text.slice(end);
  if (before && maxWidth > 0) {
    // Reserve room for the words that distinguish similar sessions after a hit.
    const room = maxWidth - measureTitle(mark.textContent) - 4;
    const budget = room - Math.min(measureTitle(after), room / 2);
    before = compactTitlePrefix(before, budget, segments);
  }
  node.replaceChildren(before, mark, after);
}
