// Live typing races. Each race room is one Durable Object, named by its code, holding the
// players' WebSockets. Everyone types the same text; the room keeps the timing and progress
// and sends everyone the standings a few times a second.
//
// Rooms are private (created with "race with friends": the host starts the race and can add
// bots) or public ("quick race": strangers are grouped together, the race starts by itself a few
// seconds after the first player arrives, and bots fill the room up to three racers). A separate
// object per language, named "lobby-he" or "lobby-en", remembers the public room that is still
// open to newcomers.

import { DurableObject } from 'cloudflare:workers';

const MAX_PLAYERS = 8;
const MAX_BOTS = 5;
const COUNTDOWN_MS = 5000;
const PUBLIC_WAIT_MS = 12000;     // a quick race starts this long after its first player joins
const RACE_LIMIT_MS = 3 * 60000;  // a race ends after this even if someone hasn't finished
const IDLE_MS = 30 * 60000;       // an empty or forgotten room closes after this
const TICK_MS = 300;
const MAX_WPM = 220;              // progress faster than this is not believed
const MIN_RACERS = 3;       // a quick race is topped up with bots to this many racers

const BOT_NAMES = {
  he: ['בוט זריז', 'בוט מתמיד', 'בוט סקרן', 'בוט שקט', 'בוט אמיץ', 'בוט חרוץ'],
  en: ['Swift Bot', 'Steady Bot', 'Curious Bot', 'Quiet Bot', 'Brave Bot', 'Busy Bot'],
};

const NAME_RE = /[^\p{L}\p{N} ._'״׳-]/gu;
const cleanName = (s, lang) => {
  const n = String(s || '').replace(NAME_RE, '').replace(/\s+/g, ' ').trim().slice(0, 20);
  return n.length >= 2 ? n : (lang === 'en' ? 'Guest' : 'אורח/ת');
};

export const ROOM_CODE = /^[a-z0-9]{5}$/;
export function newCode() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(5))].map(b => abc[b % abc.length]).join('');
}

export class Race extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;        // { lang, public, texts, textIndex }
    this.phase = 'wait';     // wait → count → race → done
    this.text = '';
    this.startAt = 0;
    this.players = new Map(); // id → player
    this.nextId = 1;
    this.timer = null;
    this.raceNo = 0;
    this.touch();
  }

  touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.closeAll('idle'), IDLE_MS);
  }

  async load() {
    if (!this.room) this.room = (await this.ctx.storage.get('room')) || null;
    return this.room;
  }

  async fetch(request) {
    const url = new URL(request.url);
    // Lobby object: hand out the open public room, or a new one.
    if (url.pathname === '/quick') {
      const { lang, texts } = await request.json();
      const code = (await this.ctx.storage.get('open')) || null;
      if (code) {
        const status = await (await this.env.RACE.get(this.env.RACE.idFromName(code)).fetch('https://race/status')).json();
        if (status.joinable) return Response.json({ code });
      }
      const fresh = newCode();
      await this.env.RACE.get(this.env.RACE.idFromName(fresh)).fetch('https://race/init', {
        method: 'POST', body: JSON.stringify({ lang, public: true, texts }),
      });
      await this.ctx.storage.put('open', fresh);
      return Response.json({ code: fresh });
    }
    if (url.pathname === '/init') {
      const body = await request.json();
      this.room = { lang: body.lang === 'en' ? 'en' : 'he', public: !!body.public, texts: body.texts, textIndex: 0 };
      await this.ctx.storage.put('room', this.room);
      // Forget the room's settings an hour after it was made.
      await this.ctx.storage.setAlarm(Date.now() + 60 * 60000);
      this.nextText();
      return Response.json({ ok: true });
    }
    if (url.pathname === '/status') {
      await this.load();
      const humans = this.humans().length;
      const joinable = !!this.room && humans < MAX_PLAYERS &&
        (this.phase === 'wait' || (this.phase === 'count' && this.startAt - Date.now() > 2500));
      return Response.json({ joinable });
    }
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    await this.load();
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    if (!this.room) {
      server.send(JSON.stringify({ t: 'error', code: 'gone' }));
      server.close(1000, 'gone');
      return new Response(null, { status: 101, webSocket: client });
    }
    if (!this.text) this.nextText();
    this.attach(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    if (this.players.size) { await this.ctx.storage.setAlarm(Date.now() + 30 * 60000); return; }
    await this.ctx.storage.deleteAll();
    this.room = null;
  }

  nextText() {
    const list = (this.room && this.room.texts) || [];
    this.text = list.length ? list[this.room.textIndex++ % list.length] : '';
  }

  humans() { return [...this.players.values()].filter(p => !p.bot && !p.left); }

  attach(ws) {
    let me = null;
    ws.addEventListener('message', ev => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (!m || typeof m !== 'object') return;
      this.touch();
      if (m.t === 'join' && !me) me = this.join(ws, m);
      else if (me) this.onMessage(me, m);
    });
    const leave = () => { if (me) this.leave(me); me = null; };
    ws.addEventListener('close', leave);
    ws.addEventListener('error', leave);
  }

  join(ws, m) {
    if (this.humans().length >= MAX_PLAYERS) {
      ws.send(JSON.stringify({ t: 'error', code: 'full' }));
      ws.close(1000, 'full');
      return null;
    }
    const late = this.phase === 'race' || this.phase === 'done';
    const p = {
      id: this.nextId++, ws, name: cleanName(m.name, this.room.lang), bot: false, pos: 0, wpm: 0, acc: null,
      finishedAt: 0, place: 0, left: false, watching: late, host: false,
    };
    if (!this.humans().some(x => x.host)) p.host = true;
    this.players.set(p.id, p);
    ws.send(JSON.stringify({ t: 'hello', id: p.id }));
    // The first player in a quick race starts its clock.
    if (this.room.public && this.phase === 'wait') this.countdown(PUBLIC_WAIT_MS);
    this.broadcast();
    return p;
  }

  leave(p) {
    p.left = true;
    try { p.ws.close(); } catch { /* already closed */ }
    if (this.phase === 'wait' || this.phase === 'count' || p.watching) this.players.delete(p.id);
    if (p.host) {
      p.host = false;
      const next = this.humans()[0];
      if (next) next.host = true;
    }
    if (!this.humans().length) {
      // Nobody left: reset the room so a later visitor of the link finds it waiting.
      this.stopTimer();
      this.players.clear();
      if (this.phase !== 'wait') { this.phase = 'wait'; this.nextText(); }
      return;
    }
    if (this.phase === 'race') this.checkDone();
    this.broadcast();
  }

  onMessage(p, m) {
    if (m.t === 'start' && p.host && !this.room.public && this.phase === 'wait') this.countdown(COUNTDOWN_MS);
    else if (m.t === 'bot' && p.host && !this.room.public && this.phase === 'wait') this.addBot();
    else if (m.t === 'unbot' && p.host && this.phase === 'wait') {
      const bot = [...this.players.values()].reverse().find(x => x.bot);
      if (bot) this.players.delete(bot.id);
      this.broadcast();
    } else if (m.t === 'again' && p.host && !this.room.public && this.phase === 'done') this.reset();
    else if (m.t === 'name' && this.phase === 'wait') { p.name = cleanName(m.name, this.room.lang); this.broadcast(); }
    else if (m.t === 'p' && this.phase === 'race' && !p.watching && !p.finishedAt) this.progress(p, m);
  }

  addBot() {
    const bots = [...this.players.values()].filter(x => x.bot);
    if (bots.length >= MAX_BOTS || this.players.size >= MAX_PLAYERS + MAX_BOTS) return;
    const names = BOT_NAMES[this.room.lang].filter(n => !bots.some(b => b.name === n));
    const p = {
      id: this.nextId++, name: names[0] || BOT_NAMES[this.room.lang][0], bot: true, pos: 0, wpm: 0, acc: null,
      finishedAt: 0, place: 0, left: false, watching: false, host: false,
      // Each bot has its own steady speed, between a beginner and a fast typist.
      speed: 18 + Math.round(Math.random() * 50),
    };
    this.players.set(p.id, p);
    this.broadcast();
  }

  countdown(ms) {
    this.phase = 'count';
    this.startAt = Date.now() + ms;
    this.stopTimer();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.broadcast();
  }

  begin() {
    if (this.room.public) {
      const racers = [...this.players.values()].filter(p => !p.left).length;
      for (let i = racers; i < MIN_RACERS; i++) this.addBot();
    }
    this.phase = 'race';
    this.dirty = true;
  }

  tick() {
    const now = Date.now();
    if (this.phase === 'count') {
      if (now >= this.startAt) this.begin();
      else return;
    }
    if (this.phase !== 'race') return;
    const mins = (now - this.startAt) / 60000;
    for (const b of this.players.values()) {
      if (!b.bot || b.finishedAt) continue;
      // A little wobble so bots don't move in perfect lockstep.
      const pace = b.speed * (0.85 + Math.random() * 0.3);
      b.pos = Math.min(this.text.length, b.pos + (pace * 5 * TICK_MS) / 60000);
      b.wpm = Math.round(b.pos / 5 / Math.max(mins, 0.05));
      if (b.pos >= this.text.length) this.finishPlayer(b, now, 95 + Math.round(Math.random() * 5));
      this.dirty = true;
    }
    if (now - this.startAt > RACE_LIMIT_MS) { this.end(); return; }
    this.checkDone();
    if (this.dirty) { this.dirty = false; this.broadcast(); }
  }

  progress(p, m) {
    const now = Date.now();
    const mins = Math.max((now - this.startAt) / 60000, 1 / 600);
    const most = Math.ceil(mins * MAX_WPM * 5) + 5;
    const pos = Math.max(p.pos, Math.min(this.text.length, Math.floor(Number(m.pos) || 0), most));
    p.pos = pos;
    // Speed over the first few seconds is noise (one fast key looks like 300 WPM).
    p.wpm = Math.min(MAX_WPM, Math.round(pos / 5 / Math.max(mins, 0.05)));
    if (pos >= this.text.length) {
      const acc = Number(m.acc);
      this.finishPlayer(p, now, Number.isFinite(acc) ? Math.max(0, Math.min(100, Math.round(acc))) : null);
      this.checkDone();
    }
    this.dirty = true;
  }

  finishPlayer(p, now, acc) {
    p.finishedAt = now;
    p.pos = this.text.length;
    p.wpm = Math.round(this.text.length / 5 / ((now - this.startAt) / 60000));
    p.acc = acc;
    p.place = [...this.players.values()].filter(x => x.finishedAt).length;
  }

  checkDone() {
    if (this.phase !== 'race') return;
    const racing = this.humans().filter(p => !p.watching);
    if (racing.length && racing.every(p => p.finishedAt)) this.end();
  }

  end() {
    this.phase = 'done';
    this.stopTimer();
    // Those who didn't finish are ranked after the finishers by how far they got.
    const rest = [...this.players.values()].filter(p => !p.finishedAt && !p.watching).sort((a, b) => b.pos - a.pos);
    let place = [...this.players.values()].filter(p => p.finishedAt).length;
    rest.forEach(p => { p.place = ++place; });
    this.broadcast();
    if (this.room.public) {
      // A quick race is over for good; close it once everyone has seen the results.
      setTimeout(() => this.closeAll('over'), 60000);
    }
  }

  reset() {
    this.raceNo++;
    this.nextText();
    this.phase = 'wait';
    this.startAt = 0;
    for (const p of [...this.players.values()]) {
      if (p.left) { this.players.delete(p.id); continue; }
      Object.assign(p, { pos: 0, wpm: 0, acc: null, finishedAt: 0, place: 0, watching: false });
    }
    this.broadcast();
  }

  stopTimer() { clearInterval(this.timer); this.timer = null; }

  closeAll(why) {
    this.stopTimer();
    for (const p of this.players.values()) if (p.ws) try { p.ws.close(1000, why); } catch { /* closed */ }
    this.players.clear();
    this.phase = 'wait';
  }

  broadcast() {
    const players = [...this.players.values()].map(p => ({
      id: p.id, name: p.name, bot: p.bot, host: p.host, pos: Math.floor(p.pos), wpm: p.wpm, acc: p.acc,
      place: p.place, left: p.left, watching: p.watching, done: !!p.finishedAt,
    }));
    const msg = JSON.stringify({
      t: 'state', now: Date.now(), phase: this.phase, text: this.text, startAt: this.startAt, raceNo: this.raceNo,
      public: this.room.public, lang: this.room.lang, players, limit: RACE_LIMIT_MS,
    });
    for (const p of this.players.values()) if (p.ws && !p.left) try { p.ws.send(msg); } catch { /* closed */ }
  }
}
