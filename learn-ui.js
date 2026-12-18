// Small helpers shared by the practice screens (learn.js) and the test plan (testplan.js).
import { el } from './ui.js';
import { fmt } from './math.js';
import { figures } from './figures.js';

// Bank text is plain text with $…$ for math; fmt() escapes it first, then marks the math.
export function rich(tag, cls, text) {
  const node = el(tag, { class: cls });
  node.innerHTML = fmt(text);
  return node;
}
export function drawing(question) {
  const node = el('div', { class: 'figures' });
  node.innerHTML = figures(question);
  return node;
}

// The bank lists the right choice first, so the order on screen is shuffled.
export function shuffled(items) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Like replaceChildren, but leaves out null (replaceChildren would show it as the text "null").
export const fill = (node, ...children) => node.replaceChildren(...children.filter((c) => c !== null && c !== undefined));

