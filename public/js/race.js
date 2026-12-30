'use strict';

// Live typing race (server side: worker/race.js). /race is the lobby: a quick race with whoever
// is around (bots fill the room), or a private room whose link you send to friends.
// /race/<code> is the room itself, connected over a WebSocket.

const RaceName = {
  get() {
    const saved = Store.get('raceName', '');
    if (saved) return saved;
    return (Account.board && Account.board.nickname) || ''; // not the Google name: strangers see it
  },
  set(v) { Store.set('raceName', String(v || '').trim().slice(0, 20)); },
  orGuest() { return this.get() || `${tr('אורח/ת', 'Guest')} ${100 + rand(900)}`; },
};

function viewRaceLobby() {
  document.title = tr('מרוץ הקלדה: מתחרים בהקלדה מול חברים בזמן אמת | הקלדה עיוורת', 'Typing Race: Race Your Friends in Real Time | Hakladaivrit');
  const challenge = Share.challenge(tr('מילים לדקה במרוץ הקלדה', 'words per minute in a typing race'));
  view.innerHTML = `
    <section class="page race-lobby">
      ${challenge ? challenge.html : ''}
      <div class="page-head">
        <h1>${tr('מרוץ הקלדה', 'Typing race')}</h1>
        <p class="muted">${tr(`כולם מקלידים את אותו הטקסט ${IN_LANG} בזמן אמת. מי שמסיים ראשון מנצח.`, 'Everyone types the same text at the same time. First to finish wins.')}</p>
      </div>
      <label class="race-name">${tr('השם שלכם במרוץ', 'Your name in the race')}
        <input id="race-name" maxlength="20" autocomplete="nickname" value="${esc(RaceName.get())}" placeholder="${tr('למשל: דנה', 'e.g. Dana')}" aria-describedby="race-name-note">
      </label>
      <p class="muted small race-name-note" id="race-name-note">${tr('כל מי שבמרוץ רואה את השם. בחרו כינוי, לא שם מלא.', 'Everyone in the race sees this name. Pick a nickname, not your full name.')}</p>
      <div class="race-choices">
        <button class="card race-choice" id="race-friends">
          <span class="card-icon">${ICON.user}</span>
          <h2>${tr('מרוץ עם חברים', 'Race with friends')}</h2>
          <p class="muted">${tr('פותחים חדר, שולחים את הקישור ומתחילים כשכולם מוכנים. אפשר להוסיף בוטים.', 'Open a room, send the link and start when everyone is ready. You can add bots.')}</p>
        </button>
        <button class="card race-choice" id="race-quick">
          <span class="card-icon">${ICON.zap}</span>
          <h2>${tr('מרוץ מהיר', 'Quick race')}</h2>
          <p class="muted">${tr('מצטרפים למרוץ עם מי שמחובר עכשיו. אם אין מספיק שחקנים, בוטים מצטרפים למרוץ.', 'Join whoever is online right now. If there are not enough players, bots join the race.')}</p>
        </button>
      </div>
      <p class="form-error" id="race-error" role="alert"></p>
      ${touchNote()}
      <div id="page-info"></div>
    </section>`;
  fillInfo('race');
  const go = async kind => {
    const name = $('#race-name').value.trim();
    if (name) RaceName.set(name);
    $$('.race-choice').forEach(b => { b.disabled = true; });
    try {
      const r = await fetch(`/api/race/${kind}?lang=${LANG}`, { credentials: 'same-origin' });
      const data = await r.json();
      if (!r.ok || !data.code) throw new Error(data.error || 'error');
      Track.event('race', { kind });
      Page.navigate(`/race/${data.code}`);
    } catch {
      $('#race-error').textContent = tr('לא הצלחנו לפתוח מרוץ. נסו שוב בעוד רגע.', 'Could not open a race. Try again in a moment.');
      $$('.race-choice').forEach(b => { b.disabled = false; });
    }
  };
  $('#race-friends').onclick = () => go('new');
  $('#race-quick').onclick = () => go('quick');
}

function viewRaceRoom(code) {
  document.title = tr('מרוץ הקלדה | הקלדה עיוורת', 'Typing race | Hakladaivrit');
  const token = Page.token;
  const roomUrl = `${location.origin}${sitePath(`/race/${code}`)}`;
  view.innerHTML = `
    <section class="page race">
      <div class="race-head">
        <a class="back" href="/race">${tr('למרוצים', 'All races')}</a>
        <div class="race-status" id="race-status" aria-live="polite">${tr('מתחברים…', 'Connecting…')}</div>
      </div>
      <div class="race-track" id="race-track"></div>
      <div class="race-panel" id="race-panel"></div>
      <div class="stage" id="race-stage" hidden>
        <div class="typing-box idle" id="race-tb"></div>
        <div class="kb-wrap" id="race-kb"></div>
      </div>
    </section>`;

  let ws = null, me = null, st = null, offset = 0, typer = null, kb = null, raceNo = -1, panelKey = '', lastSent = 0, closed = false, finished = null;
  const now = () => Date.now() + offset;

  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/race/${code}/ws`);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'join', name: RaceName.orGuest() }));
    ws.onmessage = ev => {
      if (token !== Page.token) return;
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.t === 'hello') me = m.id;
      else if (m.t === 'error') showError(m.code);
      else if (m.t === 'state') { offset = m.now - Date.now(); onState(m); }
    };
    ws.onclose = () => {
      if (closed || token !== Page.token) return;
      if (st && st.phase === 'done') return;
      showError(st ? 'lost' : 'gone');
    };
  }
  const send = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

  function showError(kind) {
    closed = true;
    const msg = {
      gone: tr('החדר הזה כבר לא קיים. אפשר לפתוח חדר חדש.', 'This room no longer exists. You can open a new one.'),
      full: tr('החדר מלא. אפשר לפתוח חדר חדש.', 'This room is full. You can open a new one.'),
      lost: tr('החיבור למרוץ נותק.', 'The connection to the race was lost.'),
    }[kind] || tr('משהו השתבש.', 'Something went wrong.');
    $('#race-status').textContent = '';
    $('#race-stage').hidden = true;
    $('#race-panel').innerHTML = `<div class="banner">${msg}</div>
      <div class="actions"><a class="btn primary" href="/race">${tr('למרוצים', 'Go to races')}</a>
      ${kind === 'lost' ? `<button class="btn" id="race-retry">${tr('התחברות מחדש', 'Reconnect')}</button>` : ''}</div>`;
    if ($('#race-retry')) $('#race-retry').onclick = () => Page.navigate(`/race/${code}`);
  }

  const mine = () => st && st.players.find(p => p.id === me);
  const isHost = () => { const p = mine(); return !!(p && p.host); };

  function onState(s) {
    const prev = st;
    st = s;
    if (s.raceNo !== raceNo) { raceNo = s.raceNo; setupTyper(); }
    if (s.phase === 'race' && prev && prev.phase !== 'race' && !$('#race-stage').hidden && typer) $('#race-tb').classList.remove('waiting');
    renderTrack();
    renderPanel();
  }

  function setupTyper() {
    if (typer) typer.destroy();
    typer = null;
    lastSent = 0;
    finished = null;
    $('#race-stage').hidden = true;
  }

  function startTyper() {
    if (typer || !st.text) return;
    $('#race-stage').hidden = false;
    kb = Keyboard($('#race-kb'), { hands: Prefs.hands });
    typer = new Typer({
      el: $('#race-tb'),
      text: st.text,
      strict: true,
      onUpdate: tp => {
        if (kb) kb.highlight(tp.nextChar());
        const t = performance.now();
        if (t - lastSent > 150) { lastSent = t; send({ t: 'p', pos: tp.pos }); }
      },
      onPress: (c, ok) => kb && kb.flash(c, ok),
      onFinish: s => { send({ t: 'p', pos: st.text.length, acc: s.acc }); finished = s; },
    });
    if (kb) kb.highlight(typer.nextChar());
  }

  function renderTrack() {
    const len = Math.max(1, st.text.length);
    const racers = st.players.filter(p => !p.watching);
    $('#race-track').innerHTML = racers.map(p => {
      const pct = Math.min(100, (p.pos / len) * 100);
      const medal = p.place && (p.done || st.phase === 'done') ? (['🥇', '🥈', '🥉'][p.place - 1] || `#${p.place}`) : '';
      return `<div class="rt-row${p.id === me ? ' me' : ''}${p.left ? ' left' : ''}${p.done ? ' done' : ''}">
        <div class="rt-name">${p.bot ? '🤖 ' : ''}${esc(p.name)}${p.id === me ? ` <span class="muted">(${tr('אני', 'you')})</span>` : ''}${p.left ? ` <span class="muted">(${tr('עזב/ה', 'left')})</span>` : ''}</div>
        <div class="rt-lane"><div class="rt-fill" style="width:${pct}%"></div><span class="rt-car" style="inset-inline-start:calc((100% - 1.8rem) * ${(pct / 100).toFixed(3)})">⌨️</span></div>
        <div class="rt-wpm num">${st.phase === 'wait' || st.phase === 'count' ? '' : `${p.wpm} ${tr('מל״ד', 'wpm')}`}</div>
        <div class="rt-place">${medal}</div>
      </div>`;
    }).join('') || `<p class="muted">${tr('עוד אין משתתפים', 'No racers yet')}</p>`;
  }

  function renderPanel() {
    const p = mine();
    const key = `${st.phase}|${isHost()}|${st.public}|${p && p.watching}|${raceNo}`;
    const status = $('#race-status');
    if (st.phase === 'wait') status.textContent = st.public ? tr('מחכים לשחקנים…', 'Waiting for players…') : tr('מחכים להתחלה', 'Waiting to start');
    if (st.phase === 'count') status.textContent = tr('המרוץ עומד להתחיל', 'The race is about to start');
    if (st.phase === 'race') status.textContent = p && p.watching ? tr('המרוץ כבר התחיל. אפשר לצפות ולהצטרף למרוץ הבא.', 'The race already started. Watch, and join the next one.') : '';
    if (st.phase === 'done') status.textContent = tr('המרוץ הסתיים', 'The race is over');
    if (key === panelKey) {
      if (st.phase === 'wait') updateWait();
      return;
    }
    panelKey = key;
    const panel = $('#race-panel');
    if (st.phase === 'wait') {
      panel.innerHTML = `
        ${st.public ? '' : `<div class="race-invite">
          <div class="race-invite-title">${tr('שלחו את הקישור לחברים כדי שיצטרפו:', 'Send this link to friends so they can join:')}</div>
          <div class="race-link"><input id="race-link" readonly dir="ltr" value="${esc(roomUrl)}">
            <button class="btn" id="race-copy">${tr('העתקה', 'Copy')}</button>
            <a class="btn share-wa" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`${tr('בואו להתחרות בי במרוץ הקלדה!', 'Race me in a typing race!')} ${roomUrl}`)}">${tr('וואטסאפ', 'WhatsApp')}</a>
          </div></div>`}
        <label class="race-name">${tr('השם שלי', 'My name')} <input id="race-myname" maxlength="20" value="${esc(p ? p.name : '')}"></label>
        <div class="actions" id="race-host"></div>`;
      if ($('#race-copy')) $('#race-copy').onclick = async () => {
        try { await navigator.clipboard.writeText(roomUrl); toast(tr('הקישור הועתק', 'Link copied')); } catch { $('#race-link').select(); }
      };
      $('#race-myname').onchange = e => { const v = e.target.value.trim(); if (v.length >= 2) { RaceName.set(v); send({ t: 'name', name: v }); } };
      updateWait();
    } else if (st.phase === 'count' || st.phase === 'race') {
      panel.innerHTML = `<div class="race-count" id="race-count"></div>`;
      if (!(p && p.watching)) startTyper();
      if (st.phase === 'count') $('#race-tb').classList.add('waiting');
    } else if (st.phase === 'done') {
      if (typer && !typer.finished) typer.destroy();
      $('#race-stage').hidden = true;
      renderResults();
    }
  }

  function updateWait() {
    const host = $('#race-host');
    if (!host) return;
    const bots = st.players.filter(x => x.bot).length;
    const humans = st.players.filter(x => !x.bot).length;
    if (st.public) { host.innerHTML = ''; return; }
    if (isHost()) {
      const html = `<button class="btn primary" id="race-start">${tr('התחלת המרוץ', 'Start the race')}</button>
        <button class="btn" id="race-bot"${bots >= 5 ? ' disabled' : ''}>🤖 ${tr('הוספת בוט', 'Add a bot')}</button>
        ${bots ? `<button class="btn ghost" id="race-unbot">${tr('הסרת בוט', 'Remove a bot')}</button>` : ''}
        ${humans + bots < 2 ? `<span class="muted race-hint">${tr('לבד בחדר? שלחו את הקישור או הוסיפו בוט.', 'Alone here? Send the link or add a bot.')}</span>` : ''}`;
      if (host.dataset.html !== html) {
        host.dataset.html = html;
        host.innerHTML = html;
        $('#race-start').onclick = () => send({ t: 'start' });
        $('#race-bot').onclick = () => send({ t: 'bot' });
        if ($('#race-unbot')) $('#race-unbot').onclick = () => send({ t: 'unbot' });
      }
    } else {
      const html = `<span class="muted">${tr('מחכים שמי שפתח/ה את החדר יתחיל/ה את המרוץ.', 'Waiting for the room\'s host to start the race.')}</span>`;
      if (host.dataset.html !== html) { host.dataset.html = html; host.innerHTML = html; }
    }
  }

  function renderResults() {
    const p = mine();
    const racers = st.players.filter(x => !x.watching).sort((a, b) => a.place - b.place);
    const n = racers.length;
    const myWpm = p ? p.wpm : 0;
    const acc = finished ? Math.round(finished.acc) : (p && p.acc != null ? p.acc : null);
    const panel = $('#race-panel');
    panel.innerHTML = `
      ${p && !p.watching ? `<div class="result-top">
        ${statBox(tr('מקום', 'Place'), `${p.place}/${n}`, true)}
        ${statBox(tr('מילים לדקה', 'Words per minute'), myWpm, true)}
        ${acc != null ? statBox(tr('דיוק', 'Accuracy'), `${acc}%`, true) : ''}
      </div>` : ''}
      <table class="table race-results"><thead><tr><th>${tr('מקום', 'Place')}</th><th>${tr('שם', 'Name')}</th><th>${tr('מילים לדקה', 'WPM')}</th><th>${tr('דיוק', 'Accuracy')}</th></tr></thead>
      <tbody>${racers.map(x => `<tr${x.id === me ? ' class="me"' : ''}><td>${x.place}</td><td>${x.bot ? '🤖 ' : ''}${esc(x.name)}</td><td class="num">${x.done ? x.wpm : '–'}</td><td class="num">${x.acc != null ? x.acc + '%' : '–'}</td></tr>`).join('')}</tbody></table>
      <div class="actions" id="race-after">
        ${st.public ? `<button class="btn primary" id="race-next">${ICON.restart} ${tr('מרוץ מהיר נוסף', 'Another quick race')}</button>`
    : isHost() ? `<button class="btn primary" id="race-again">${ICON.restart} ${tr('מרוץ נוסף באותו חדר', 'Race again in this room')}</button>`
      : `<span class="muted">${tr('מחכים שמי שפתח/ה את החדר יפתח/תפתח מרוץ נוסף.', 'Waiting for the host to start another race.')}</span>`}
        <a class="btn ghost" href="/lessons">${tr('לשיפור המהירות בשיעורים', 'Get faster with the lessons')}</a>
      </div>`;
    if ($('#race-again')) $('#race-again').onclick = () => send({ t: 'again' });
    if ($('#race-next')) $('#race-next').onclick = async () => {
      try {
        const r = await fetch(`/api/race/quick?lang=${LANG}`, { credentials: 'same-origin' });
        const d = await r.json();
        if (d.code) Page.navigate(`/race/${d.code}`);
      } catch { toast(tr('לא הצלחנו לפתוח מרוץ', 'Could not open a race'), true); }
    };
    if (p && !p.watching && p.done) {
      const won = p.place === 1 && n > 1;
      $('#race-after').append(Share.button(() => ({
        title: won ? tr('ניצחתי במרוץ הקלדה!', 'I won a typing race!') : tr(`מקום ${p.place} במרוץ הקלדה`, `Place ${p.place} in a typing race`),
        big: myWpm,
        unit: tr('מילים לדקה', 'words per minute'),
        chips: [tr(`מקום ${p.place} מתוך ${n}`, `Place ${p.place} of ${n}`), acc != null ? `${tr('דיוק', 'Accuracy')} ${acc}%` : ''],
        url: Share.challengeUrl('/race', myWpm),
        message: won ? tr(`ניצחתי במרוץ הקלדה עם ${myWpm} מילים לדקה! בואו להתחרות בי`, `I won a typing race at ${myWpm} WPM! Come race me`)
          : tr(`הקלדתי ${myWpm} מילים לדקה במרוץ הקלדה. בואו להתחרות בי`, `I typed ${myWpm} WPM in a typing race. Come race me`),
      })));
    }
  }

  // Countdown and race clock.
  const clock = setInterval(() => {
    if (!st || token !== Page.token) return;
    const el = $('#race-count');
    if (!el) return;
    if (st.phase === 'count') {
      const left = Math.max(0, Math.ceil((st.startAt - now()) / 1000));
      el.innerHTML = st.public && left > 5
        ? `<span class="muted">${tr('עוד שחקנים יכולים להצטרף. המרוץ מתחיל בעוד', 'More players can join. The race starts in')}</span> <b class="num">${left}</b>`
        : `<span class="race-big num">${left || tr('צאו!', 'Go!')}</span><span class="muted">${tr('קראו את הטקסט והתכוננו', 'Read the text and get ready')}</span>`;
    } else if (st.phase === 'race') {
      const secs = Math.max(0, Math.round((now() - st.startAt) / 1000));
      const left = Math.max(0, Math.round((st.limit - (now() - st.startAt)) / 1000));
      const p = mine();
      el.innerHTML = p && p.done
        ? `<span>${tr('סיימתם! מחכים לשאר המתחרים…', 'Finished! Waiting for the others…')}</span> <span class="muted num">${fmtTime(left)}</span>`
        : `<span class="num">${fmtTime(secs)}</span>`;
    }
  }, 200);

  Page.onKey = e => {
    if (!st || !typer) return;
    if (st.phase !== 'race' || now() < st.startAt) { if (e.key.length === 1 || e.key === ' ') e.preventDefault(); return; }
    typer.handleKey(e);
  };
  Page.onLeave = () => {
    closed = true;
    clearInterval(clock);
    if (typer) typer.destroy();
    try { if (ws) ws.close(); } catch { /* closed */ }
  };
  connect();
}

function viewRace(code) {
  if (code && /^[a-z0-9]{5}$/.test(code)) viewRaceRoom(code);
  else viewRaceLobby();
}
