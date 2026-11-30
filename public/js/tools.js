'use strict';

// Small tools that bring visitors in from search: the wrong-layout converter ("akuo" → "שלום")
// and the virtual Hebrew keyboard. Both work entirely in the browser; nothing is sent anywhere.

// Hebrew and English characters on the same physical key, from KEY_ROWS (data.js) and EN_KEYS (data-en.js).
const LAYOUT = (() => {
  const toHe = {}, toEn = {}, heByCode = {};
  KEY_ROWS.flat().forEach(([code, he, , finger]) => {
    if (finger === 'mod' || code === 'Space') return;
    heByCode[code] = he;
    const en = EN_KEYS[code];
    if (!en || en[0] === he) return;
    toHe[en[0]] = he;
    // Shift or Caps Lock on the English layout: the same key, so the same Hebrew letter.
    if (/^[a-z]$/.test(en[0])) toHe[en[1]] = he;
    toEn[he] = en[0];
  });
  return { toHe, toEn, heByCode };
})();

const convertLayout = (text, map) => [...text].map(c => map[c] || c).join('');
const countMatches = (text, re) => (text.match(re) || []).length;

// ---------- Wrong-layout converter (Hebrew site) ----------
function viewConverter() {
  document.title = 'המרת אנגלית לעברית: תיקון טקסט שהוקלד בשפה הלא נכונה | הקלדה עיוורת';
  let dir = 'auto';
  view.innerHTML = `
    <section class="page tool">
      <div class="page-head">
        <h1>המרת טקסט מאנגלית לעברית</h1>
        <p class="muted">הקלדתם <span dir="ltr">akuo</span> במקום שלום? הדביקו את הטקסט וקבלו אותו בשפה הנכונה, לפי המקשים שנלחצו.</p>
      </div>
      <div class="config" id="conv-dir">
        <div class="cfg-group">
          <button class="cfg-btn active" data-dir="auto">זיהוי אוטומטי</button>
          <button class="cfg-btn" data-dir="he">אנגלית ← עברית</button>
          <button class="cfg-btn" data-dir="en">עברית ← אנגלית</button>
        </div>
      </div>
      <div class="tool-grid">
        <label class="tool-field">
          <span class="tool-label">הטקסט שהוקלד</span>
          <textarea id="conv-in" rows="6" spellcheck="false" autocomplete="off" placeholder="הדביקו או הקלידו כאן, למשל: akuo, nv vnmc?"></textarea>
        </label>
        <label class="tool-field">
          <span class="tool-label" id="conv-out-label">התוצאה</span>
          <textarea id="conv-out" rows="6" readonly spellcheck="false"></textarea>
        </label>
      </div>
      <div class="actions tool-actions">
        <button class="btn primary" id="conv-copy">העתקת התוצאה</button>
        <button class="btn" id="conv-swap">המשך עריכה של התוצאה</button>
        <button class="btn ghost" id="conv-clear">ניקוי</button>
      </div>
      <p class="muted tool-examples">דוגמאות: ${['akuo', 'nv vnmc?', 'tbh tuvc', 'יקךךם'].map(x => `<button class="chip link-chip" data-ex="${esc(x)}" dir="ltr">${esc(x)}</button>`).join(' ')}</p>
      <p class="muted tool-private">ההמרה נעשית בדפדפן שלכם. הטקסט לא נשלח לשום מקום.</p>
      <div id="page-info"></div>
    </section>`;
  fillInfo('keyboard-converter');
  const input = $('#conv-in'), output = $('#conv-out');

  function update() {
    const text = input.value;
    let to = dir;
    if (to === 'auto') to = countMatches(text, /[a-zA-Z]/g) >= countMatches(text, /[א-ת]/g) ? 'he' : 'en';
    output.value = convertLayout(text, to === 'he' ? LAYOUT.toHe : LAYOUT.toEn);
    output.dir = to === 'he' ? 'rtl' : 'ltr';
    input.dir = to === 'he' ? 'ltr' : 'rtl';
    $('#conv-out-label').textContent = text ? (to === 'he' ? 'התוצאה בעברית' : 'התוצאה באנגלית') : 'התוצאה';
  }
  input.addEventListener('input', update);
  $('#conv-dir').addEventListener('click', e => {
    const b = e.target.closest('[data-dir]');
    if (!b) return;
    dir = b.dataset.dir;
    $$('#conv-dir .cfg-btn').forEach(x => x.classList.toggle('active', x === b));
    update();
  });
  $('.tool-examples').addEventListener('click', e => {
    const b = e.target.closest('[data-ex]');
    if (!b) return;
    input.value = b.dataset.ex;
    update();
  });
  $('#conv-copy').onclick = async () => {
    if (!output.value) return;
    try { await navigator.clipboard.writeText(output.value); toast('התוצאה הועתקה'); } catch { output.select(); toast('לא הצלחנו להעתיק. סמנו והעתיקו ידנית.', true); }
    Track.event('tool', { tool: 'converter', act: 'copy' });
  };
  $('#conv-swap').onclick = () => { input.value = output.value; dir = 'auto'; $$('#conv-dir .cfg-btn').forEach(x => x.classList.toggle('active', x.dataset.dir === 'auto')); update(); input.focus(); };
  $('#conv-clear').onclick = () => { input.value = ''; update(); input.focus(); };
  update();
  if (!isTouch) input.focus();
}

// ---------- Virtual Hebrew keyboard (both sites) ----------
function viewVirtualKeyboard() {
  document.title = tr('מקלדת עברית וירטואלית: הקלדה בעברית אונליין | הקלדה עיוורת', 'Hebrew Keyboard Online: Type in Hebrew Without Installing Anything | Hakladaivrit');
  view.innerHTML = `
    <section class="page tool">
      <div class="page-head">
        <h1>${tr('מקלדת עברית וירטואלית', 'Hebrew keyboard online')}</h1>
        <p class="muted">${tr('לחצו על המקשים או הקלידו במקלדת של המחשב. גם אם המחשב מוגדר לאנגלית, יוקלדו אותיות בעברית.',
    'Click the keys or type on your own keyboard. Even if your computer has no Hebrew installed, the keys type Hebrew letters.')}</p>
      </div>
      <textarea id="vk-text" class="vk-text" dir="rtl" rows="4" spellcheck="false" autocomplete="off" lang="he"
        placeholder="${tr('כאן יופיע הטקסט שלכם', 'Your Hebrew text appears here')}" aria-label="${tr('הטקסט שהוקלד', 'Typed text')}"></textarea>
      <div class="actions tool-actions">
        <button class="btn primary" id="vk-copy">${tr('העתקה', 'Copy')}</button>
        <button class="btn" id="vk-search">${tr('חיפוש בגוגל', 'Search on Google')}</button>
        <button class="btn" id="vk-undo">${tr('מחיקת תו', 'Delete last letter')}</button>
        <button class="btn ghost" id="vk-clear">${tr('ניקוי', 'Clear')}</button>
        <label class="vk-option"><input type="checkbox" id="vk-map" checked> ${tr('המקלדת של המחשב מקלידה עברית', 'My keyboard types Hebrew')}</label>
      </div>
      <div class="kb-wrap vk-kb" id="vk-kb"></div>
      <p class="muted tool-private">${tr('הטקסט נשמר רק בדפדפן שלכם.', 'Your text stays in your browser.')}</p>
      <div id="page-info"></div>
    </section>`;
  fillInfo('virtual-keyboard');
  const ta = $('#vk-text');
  const kbEl = $('#vk-kb');
  const kb = Keyboard(kbEl, { hebrew: true });
  let shift = false;
  try { ta.value = Store.get('vkText', ''); } catch { /* storage blocked */ }
  const save = () => Store.set('vkText', ta.value.slice(0, 5000));

  function insert(text) {
    const s = ta.selectionStart ?? ta.value.length, e = ta.selectionEnd ?? ta.value.length;
    ta.setRangeText(text, s, e, 'end');
    save();
  }
  function backspace() {
    const s = ta.selectionStart, e = ta.selectionEnd;
    if (s !== e) ta.setRangeText('', s, e, 'end');
    else if (s > 0) ta.setRangeText('', s - 1, s, 'end');
    save();
  }
  function charFor(code, withShift) {
    if (withShift && HE_SHIFT[code]) return HE_SHIFT[code];
    if (code === 'Space') return ' ';
    if (code === 'Enter') return '\n';
    return LAYOUT.heByCode[code] || null;
  }
  function setShift(on) {
    shift = on;
    $$('[data-code="ShiftLeft"], [data-code="ShiftRight"]', kbEl).forEach(k => k.classList.toggle('next', on));
  }

  // On-screen keys: pressing keeps the text box's cursor (and doesn't open the phone's keyboard).
  kbEl.addEventListener('pointerdown', e => {
    const key = e.target.closest('.key');
    if (!key) return;
    e.preventDefault();
    const code = key.dataset.code;
    kb.flash(code, true);
    if (code === 'ShiftLeft' || code === 'ShiftRight') { setShift(!shift); return; }
    if (code === 'Backspace') { backspace(); return; }
    const ch = charFor(code, shift);
    if (ch) insert(ch);
    if (shift) setShift(false);
  });

  // The computer's own keyboard types Hebrew by key position.
  ta.addEventListener('keydown', e => {
    if (!$('#vk-map').checked || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const code = e.code;
    if (code === 'Space' || code === 'Enter' || code === 'Backspace') { kb.flash(code, true); return; }
    const ch = charFor(code, e.shiftKey);
    if (!ch) return;
    e.preventDefault();
    kb.flash(code, true);
    insert(ch);
  });
  ta.addEventListener('input', save);

  $('#vk-copy').onclick = async () => {
    if (!ta.value) return;
    try { await navigator.clipboard.writeText(ta.value); toast(tr('הטקסט הועתק', 'Text copied')); } catch { ta.select(); toast(tr('לא הצלחנו להעתיק. סמנו והעתיקו ידנית.', 'Could not copy. Select the text and copy it yourself.'), true); }
    Track.event('tool', { tool: 'keyboard', act: 'copy' });
  };
  $('#vk-search').onclick = () => {
    if (!ta.value.trim()) return;
    Track.event('tool', { tool: 'keyboard', act: 'search' });
    window.open(`https://www.google.com/search?q=${encodeURIComponent(ta.value.trim().slice(0, 300))}`, '_blank', 'noopener');
  };
  $('#vk-undo').onclick = () => { ta.focus(); backspace(); };
  $('#vk-clear').onclick = () => { ta.value = ''; save(); ta.focus(); };
  if (!isTouch) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
}
