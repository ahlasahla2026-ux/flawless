// The sketch board for working out a Math question, as in mathly: on a desktop screen it sits beside the
// question (the question moves to a column on the right), on a phone or a tablet it opens full screen.
// The board itself is mathly's (math-board.js, board-math.js and board.css, copied unchanged but for two
// lines); this file loads it the first time a learning path opens and puts its button on a question.
// Each question keeps its own sketch while the page is open; on a desktop screen the board starts on, and the
// browser remembers if it was turned off. Nothing on the board is sent anywhere, except on a written question,
// where its "send" button hands the board in as the answer's picture, as in mathly.

let ready = null;

function script(src) {
  return new Promise((done) => {
    const s = Object.assign(document.createElement('script'), { src, onload: done, onerror: done });
    document.head.append(s);
  });
}

// The board's files, once. If they can't load, the questions work as before, without a board.
export function loadBoard() {
  return ready ||= new Promise((done) => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/board.css' });
    link.onload = link.onerror = () => script('/board-math.js').then(() => script('/math-board.js')).then(done, done);
    document.head.append(link);
  });
}

// A Math question: its text or answers have math in them ($…$), or it has a drawing.
// (The History and Literature banks have neither.)
export function isMath(q) {
  if (!q) return false;
  if (q.figure || q.graph) return true;
  return /\$/.test(String(q.question || '')) || (q.choices || []).some((c) => /\$/.test(String(c.text || '')));
}

// Put the board's button in `slot` and show the board for this question when it is on.
// view: the element the screens are drawn in (its .learn screen is the board's "sheet");
// key: names the question's sketch; question: the element the question is shown in (the board
// starts with a copy of its text and drawings). submit(picture) hands the board in (a written question):
// it resolves to {} or {error}, and sendLabel names its button. Does nothing once the screen has changed.
export async function attachBoard(view, slot, key, question, { submit = null, sendLabel = '' } = {}) {
  await loadBoard();
  const B = window.MathlyBoard;
  if (!B || !slot.isConnected) return;
  slot.innerHTML = B.button();
  slot.querySelector('[data-board-toggle]')?.addEventListener('click', () => B.toggle());
  B.mount(view, key, { question: () => question, submit: submit && ((page, picture) => submit(picture)), sendLabel });
}
