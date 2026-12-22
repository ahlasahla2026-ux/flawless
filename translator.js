// Live translator (trip screen > Live translator).
//
// One phone listens to whoever is speaking (the host phone): a guide, a seller,
// someone asked on the street. Everyone else on the trip opens the same screen
// and reads what they say, live, in Hebrew or English, and can have their phone
// read it aloud. Each phone picks its own language, text size, whether to show
// the original words, and whether to hear the translation.
//
// Host: microphone -> translator-worklet.js -> 16 kHz PCM -> ElevenLabs Scribe
// over a WebSocket (a single-use token from the edge function `translator`;
// the ElevenLabs key stays on the server) -> text in the spoken language (the
// trip's languages, 0026_trip_languages.sql) -> `translator` translates each
// segment once -> Supabase Realtime broadcast. Reading aloud uses the phone's
// own voices (speechSynthesis), so it costs nothing.
// Listeners: Supabase Realtime only (private channel, 0024_translator.sql).
// Demo: a scripted guide (translator-core.js) runs the same screen with no
// microphone and no paid service, and shares it with the family's phones too.
import { el, toast } from './ui.js';
import {
  SAMPLE_RATE, BUFFER_SECONDS, CHUNK_SAMPLES, topicFor, floatTo16, resample, pcmToBase64, Chunker, level,
  SegmentStore, readSegment, cleanText, wantsProvisional, Stats, DEMO_SCRIPT, DEMO_PLACE, demoSteps,
  LANGUAGES, languageName, sourceChoices,
} from './translator-core.js';

const PREFS = 'flawless-translator';
const STT_URL = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime';
const HOST_QUIET_MS = 25_000;   // no word from the host for this long: the session is over
const STATE_EVERY_MS = 8_000;
const USAGE_EVERY_MS = 60_000;
const PARTIAL_SEND_MS = 500;    // partial text goes out at most twice a second (Realtime counts every message)

const loadPrefs = () => {
  const base = { lang: 'he', size: 1, orig: false, speak: false, rate: 1 };
  try { return { ...base, ...JSON.parse(localStorage.getItem(PREFS) || '{}') }; } catch { return base; }
};

// items: the trip's plan items, to pick where the guide is talking (context for the translation).
// embedded: the translator is a section of the trip (trip.js keeps it on screen or aside, and
// calls close() when the trip is left), so it has no Back of its own. onState({ live }) hears
// when this phone starts or stops translating (its microphone or the demo).
export function openTranslator(view, supabase, trip, { onBack, items = [], embedded = false, onState = null } = {}) {
  const prefs = loadPrefs();
  const savePrefs = () => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* private mode */ } };
  const store = new SegmentStore();
  const nodes = new Map();         // seq -> the segment's element
  const stats = new Stats();
  let role = 'listener';           // 'listener' | 'host' | 'demo'
  let service = null;              // { listen, translate, minutes_left } from the server, or { error }
  let channel = null;
  let channelState = 'connecting'; // 'connecting' | 'ok' | 'bad'
  let people = 0;
  let hostInfo = null;             // the last state the host sent: { live, paused, place, name, demo, translate, seen }
  let follow = true;
  let wake = null;
  let closed = false;
  let me = { id: '', name: 'Someone' };
  let session = null;              // the running host or demo session
  let source = sourceChoices(trip.languages).default; // the language the host will listen to
  const speaker = makeSpeaker(() => prefs.rate);
  const timers = new Set();
  const every = (fn, ms) => { const t = setInterval(fn, ms); timers.add(t); return t; };
  const stopTimers = (list) => list.forEach((t) => { clearInterval(t); timers.delete(t); });

  // -------------------------------------------------------------------------
  // Screen

  const dot = el('span', { class: 'trdot', 'aria-hidden': 'true' });
  const connText = el('span', {});
  const peopleText = el('span', { class: 'trpeople' });
  const placeLine = el('div', { class: 'trplace' });
  const badge = el('span', { class: 'trbadge', hidden: true });
  const log = el('div', { class: 'trlog', role: 'log', 'aria-live': 'polite', 'aria-label': 'What is being said' });
  const emptyNote = el('p', { class: 'trempty' });
  const jump = el('button', { type: 'button', class: 'trjump', hidden: true, onclick: () => { follow = true; jump.hidden = true; toBottom(); } }, '\u2193 Jump to live');
  const controls = el('div', { class: 'trcontrols' });
  const startPanel = el('div', { class: 'trstart' });
  const hostBar = el('div', { class: 'trhost', hidden: true });

  const langButton = (code, label) => el('button', {
    type: 'button', class: 'tchip', lang: code, 'aria-pressed': String(prefs.lang === code),
    onclick: () => { prefs.lang = code; savePrefs(); speaker?.stop(); drawControls(); redrawAll(); },
  }, label);
  const sizeButton = (delta, label, name) => el('button', {
    type: 'button', class: 'secondary small', 'aria-label': name,
    onclick: () => { prefs.size = Math.min(2.4, Math.max(0.8, Math.round((prefs.size + delta) * 10) / 10)); savePrefs(); applySize(); },
  }, label);

  function drawControls() {
    controls.replaceChildren(
      el('div', { class: 'trlangs', role: 'group', 'aria-label': 'Translate into' },
        langButton('he', '\u05E2\u05D1\u05E8\u05D9\u05EA'), langButton('en', 'English')),
      el('div', { class: 'trtools' },
        sizeButton(-0.2, 'A\u2212', 'Smaller text'),
        sizeButton(0.2, 'A+', 'Bigger text'),
        el('button', {
          type: 'button', class: 'secondary small', 'aria-pressed': String(prefs.orig), 'aria-label': 'Show the original words',
          onclick: () => { prefs.orig = !prefs.orig; savePrefs(); drawControls(); redrawAll(); },
        }, 'Original'),
        el('button', { type: 'button', class: 'secondary small', 'aria-label': 'Full screen', onclick: fullScreen }, '\u26F6')),
      speakControls());
  }

  // Reading aloud: each phone, its own voice, at its own speed. Not on the phone
  // that listens, or its microphone would hear it.
  function speakControls() {
    if (!speaker) return null;
    const on = prefs.speak && role !== 'host';
    return el('div', { class: 'trspeak' },
      el('button', {
        type: 'button', class: 'secondary small', 'aria-pressed': String(on), disabled: role === 'host',
        onclick: () => {
          prefs.speak = !prefs.speak;
          savePrefs();
          if (prefs.speak) speaker.unlock(); else speaker.stop();
          drawControls();
        },
      }, on ? '\uD83D\uDD0A Reading aloud' : '\uD83D\uDD08 Read aloud'),
      on ? el('button', {
        type: 'button', class: 'secondary small', 'aria-label': 'Speed',
        onclick: () => { prefs.rate = prefs.rate >= 1.2 ? 0.8 : Math.round((prefs.rate + 0.2) * 10) / 10; savePrefs(); drawControls(); },
      }, `${prefs.rate}\u00D7`) : null,
      on ? el('button', { type: 'button', class: 'secondary small', 'aria-label': 'Say the last line again', onclick: () => speaker.replay() }, '\u21BB') : null,
      on && !speaker.hasVoice(prefs.lang)
        ? el('p', { class: 'trsmall' }, `This phone has no ${prefs.lang === 'he' ? 'Hebrew' : 'English'} voice, so it may sound odd. Phone settings > Text to speech can add one.`)
        : on ? el('p', { class: 'trsmall' }, 'Earphones help, so the phone listening doesn\u2019t hear it.') : null);
  }

  const root = el('div', { class: 'translator' },
    el('div', { class: 'trtop' },
      embedded ? el('span', {}) : el('button', { type: 'button', class: 'secondary small back', onclick: close }, '\u2190 Trip'),
      el('div', { class: 'trconn' }, dot, connText, peopleText)),
    el('div', { class: 'trhead' }, el('h2', {}, '\uD83D\uDDE3\uFE0F Translator ', badge), placeLine),
    startPanel,
    hostBar,
    el('div', { class: 'trlogwrap' }, log, emptyNote, jump),
    controls);

  function applySize() { root.style.setProperty('--trsize', String(prefs.size)); }

  function drawTop() {
    const live = role !== 'listener' || hostLive();
    const state = channelState === 'ok' ? 'ok' : channelState === 'bad' ? 'bad' : 'wait';
    dot.className = `trdot ${state}`;
    connText.textContent = state === 'ok' ? (live ? 'Live' : 'Connected')
      : state === 'bad' ? 'Not connected' : 'Connecting\u2026';
    peopleText.textContent = people ? ` \u00B7 \uD83D\uDC65 ${people}` : '';
    const info = role === 'listener' ? hostInfo : session?.info();
    placeLine.textContent = [info?.place ? `\uD83D\uDCCD ${info.place}` : '', info?.lang && hostLiveOrMine() ? `\uD83D\uDDE3\uFE0F ${languageName(info.lang)}` : '']
      .filter(Boolean).join(' \u00B7 ');
    badge.hidden = !(info && (info.demo || info.paused));
    badge.textContent = info?.demo ? 'Demo' : info?.paused ? 'Paused' : '';
    emptyNote.textContent = store.list().some(visible) ? ''
      : role === 'listener'
        ? (live ? 'Waiting for someone to speak\u2026' : 'No one is translating on this trip right now.')
        : 'Listening\u2026 what\u2019s said shows here.';
    drawStart();
    onState?.({ live: role !== 'listener' });
  }

  function drawStart() {
    if (role !== 'listener') { startPanel.hidden = true; return; }
    startPanel.hidden = false;
    const live = hostLive();
    const ready = service && !service.error && service.listen;
    const choices = sourceChoices(trip.languages);
    if (!choices.trip.concat(choices.other).some((l) => l.code === source)) source = choices.default;
    const option = (l) => el('option', { value: l.code, selected: l.code === source }, `${l.name} \u00B7 ${l.own}`);
    const picker = el('select', { id: 'tr-source', onchange: (e) => { source = e.target.value; } },
      choices.trip.length ? el('optgroup', { label: 'This trip' }, choices.trip.map(option)) : null,
      el('optgroup', { label: choices.trip.length ? 'Other languages' : 'Languages' }, choices.other.map(option)));
    startPanel.replaceChildren(
      live ? el('p', { class: 'trnote' }, `${hostInfo.name || 'Someone'} is translating${hostInfo.demo ? ' a demo' : ''}. You\u2019ll see it here in your language.`)
        : el('p', { class: 'trnote' }, 'One phone listens to whoever is speaking: a guide, a seller, someone you asked on the street. Everyone on the trip reads it here, live, in Hebrew or English, and can have it read aloud.'),
      live ? null : el('label', { class: 'field', for: 'tr-source' }, 'They speak'),
      live ? null : picker,
      live ? null : el('div', { class: 'trbuttons' },
        el('button', { type: 'button', class: 'primary', disabled: !ready, onclick: startHost }, '\uD83C\uDF99\uFE0F Listen and translate'),
        el('button', { type: 'button', class: 'secondary', onclick: startDemo }, '\u25B6 Try the demo')),
      live ? null : el('p', { class: 'trsmall' },
        !service ? 'Checking the translator service\u2026'
          : service.error ? 'The translator service isn\u2019t set up yet, so only the demo works.'
            : !service.listen ? 'Listening needs an ElevenLabs key on the server, so only the demo works for now.'
              : `${service.translate ? '' : 'Translation is off on the server, so you\u2019ll see the original words only. '}` +
                `${service.minutes_left} minutes left today. Please ask the person speaking if it\u2019s OK to record.`));
  }

  const hostLiveOrMine = () => role !== 'listener' || hostLive();

  // -------------------------------------------------------------------------
  // Segments on screen

  const visible = (seg) => !!(seg.src || seg.he || seg.en);

  function draw(seg) {
    let node = nodes.get(seg.seq);
    if (!visible(seg)) { node?.remove(); nodes.delete(seg.seq); return; }
    const text = seg[prefs.lang];
    const showOrig = prefs.orig || !text;
    const main = text
      ? el('p', { class: 'trtext', lang: prefs.lang, dir: prefs.lang === 'he' ? 'rtl' : 'ltr' }, text)
      : el('p', { class: 'trtext waiting' }, seg.final && translationOff() ? '' : '\u2026');
    const orig = showOrig && seg.src ? el('p', { class: 'trorig', lang: seg.lang || 'ja', dir: 'auto' }, seg.src) : null;
    const fresh = el('div', { class: 'trseg' + (seg.done ? '' : ' prov') }, main.textContent ? main : null, orig);
    if (node) node.replaceWith(fresh);
    else {
      const next = [...nodes.keys()].filter((s) => s > seg.seq).sort((a, b) => a - b)[0];
      if (next !== undefined) log.insertBefore(fresh, nodes.get(next));
      else log.append(fresh);
    }
    nodes.set(seg.seq, fresh);
    if (follow) toBottom();
  }

  function redrawAll() {
    log.replaceChildren();
    nodes.clear();
    for (const seg of store.list()) draw(seg);
    drawTop();
  }

  const translationOff = () => (role === 'listener' ? hostInfo && hostInfo.translate === false : session?.info().translate === false);

  function toBottom() { log.scrollTop = log.scrollHeight; }
  log.addEventListener('scroll', () => {
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    follow = near;
    jump.hidden = near;
  });

  // A segment from another session (a new host, or the demo) starts a fresh screen.
  let sessionId = '';
  const spoken = new Set();      // segments already read aloud (or that arrived too late to read)
  function accept(seg, { late = false } = {}) {
    if (!seg) return;
    if (seg.sid !== sessionId) {
      sessionId = seg.sid;
      store.clear();
      spoken.clear();
      speaker?.stop();
      redrawAll();
    }
    if (!store.upsert(seg)) return;
    const now = store.get(seg.seq);
    if (now.done && !spoken.has(now.seq)) {
      spoken.add(now.seq);
      const text = now[prefs.lang];
      if (!late && text && prefs.speak && role !== 'host') speaker?.say(text, prefs.lang);
    }
    draw(store.get(seg.seq));
    if (emptyNote.textContent) drawTop();
  }

  // -------------------------------------------------------------------------
  // The trip's channel

  const hostLive = () => !!(hostInfo && hostInfo.live && Date.now() - hostInfo.seen < HOST_QUIET_MS);

  const retrack = () => {
    if (channel && channelState === 'ok') channel.track({ role: role === 'listener' ? 'listener' : 'host' }).catch(() => {});
  };

  function send(event, payload) {
    if (!channel || channelState !== 'ok') return;
    channel.send({ type: 'broadcast', event, payload }).catch(() => {});
  }

  async function joinChannel() {
    const { data } = await supabase.auth.getSession();
    const user = data.session?.user;
    me = { id: user?.id || '', name: cleanText(user?.user_metadata?.full_name || user?.user_metadata?.name || (user?.email || '').split('@')[0], 40) || 'Someone' };
    try { await supabase.realtime.setAuth(); } catch { /* older client: it sends the session's token anyway */ }
    if (closed) return;
    channel = supabase.channel(topicFor(trip.id), {
      config: { private: true, broadcast: { self: false }, presence: { key: `${me.id}:${Math.random().toString(36).slice(2, 8)}` } },
    });
    channel
      .on('broadcast', { event: 'seg' }, ({ payload }) => { if (role === 'listener') accept(readSegment(payload)); })
      .on('broadcast', { event: 'backlog' }, ({ payload }) => {
        if (role !== 'listener' || !Array.isArray(payload?.segs)) return;
        payload.segs.slice(-60).forEach((s) => accept(readSegment(s), { late: true }));
      })
      .on('broadcast', { event: 'state' }, ({ payload }) => {
        if (role !== 'listener' || !payload || typeof payload !== 'object') return;
        const wasLive = hostLive();
        hostInfo = {
          live: payload.live === true, paused: payload.paused === true, demo: payload.demo === true,
          lang: LANGUAGES.some((l) => l.code === payload.lang) ? payload.lang : '',
          translate: payload.translate !== false, place: cleanText(payload.place, 200), name: cleanText(payload.name, 40), seen: Date.now(),
        };
        if (!wasLive && hostInfo.live) send('hello', {});
        drawTop();
      })
      .on('broadcast', { event: 'hello' }, () => session?.backlog())
      .on('presence', { event: 'sync' }, () => { people = Object.keys(channel.presenceState()).length; drawTop(); })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          channelState = 'ok';
          retrack();
          if (role === 'listener') send('hello', {});
          else session?.announce();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          channelState = 'bad';
        } else if (status === 'CLOSED') {
          channelState = closed ? 'bad' : 'connecting';
        }
        drawTop();
      });
  }

  // -------------------------------------------------------------------------
  // Server

  async function call(action, extra = {}) {
    const { data, error } = await supabase.functions.invoke('translator', { body: { action, trip_id: trip.id, ...extra } });
    if (!error) return data;
    let info = { error: 'failed', message: 'The translator service didn\u2019t answer.' };
    try {
      const body = await error.context?.json?.();
      if (body && typeof body.error === 'string') info = { error: body.error, message: String(body.message || info.message) };
    } catch { /* not JSON */ }
    throw Object.assign(new Error(info.message), { code: info.error });
  }

  // -------------------------------------------------------------------------
  // Host and demo sessions share how segments are made and sent.

  function makeSegments({ share = true, lang = 'ja' } = {}) {
    const sid = Math.random().toString(36).slice(2, 10);
    let seq = 0;
    let rev = 0;
    const out = (event, payload) => { if (share) send(event, payload); };
    const pending = new Map(); // seq -> timer for a partial waiting to be sent
    const update = (s, change, now = false) => {
      const old = sessionId === sid ? store.get(s) : null;
      const seg = { ...(old || { sid, seq: s, lang, src: '', he: '', en: '', final: false, done: false, at: Date.now() }), ...change, rev: ++rev };
      accept(seg);
      const latest = store.get(s);
      if (now || latest.final || latest.done) {
        clearTimeout(pending.get(s));
        pending.delete(s);
        out('seg', latest);
      } else if (!pending.has(s)) {
        // The newest text goes out when the timer fires, so a fast talker still updates twice a second.
        pending.set(s, setTimeout(() => { pending.delete(s); out('seg', store.get(s)); }, PARTIAL_SEND_MS));
      }
    };
    return {
      sid,
      get seq() { return seq; },
      next() { seq += 1; return seq; },
      update,
      send: out,
      backlog: () => out('backlog', { segs: store.last(40) }),
    };
  }

  // ---- Host ---------------------------------------------------------------

  async function startHost() {
    if (role !== 'listener') return;
    // Made during the tap: phones only let sound start from a tap.
    const ctx = newContext(SAMPLE_RATE);
    const quit = () => ctx.close().catch(() => {});
    let grant;
    try {
      grant = await call('start');
    } catch (err) { quit(); toast(err.message, true); return; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch {
      quit();
      toast('The microphone wasn\u2019t allowed. You can allow it in the browser\u2019s site settings.', true);
      return;
    }
    role = 'host';
    store.clear();
    redrawAll();
    session = hostSession(stream, grant, ctx, source);
    retrack();
    speaker?.stop();
    drawControls();
    try {
      await session.begin();
    } catch (err) {
      toast(err.message || 'The microphone couldn\u2019t start.', true);
      session.end();
    }
  }

  function hostSession(stream, grant, firstContext, lang) {
    const segs = makeSegments({ lang });
    let translate = grant.translate === true;
    let token = grant.token;
    let ctx = firstContext;
    let node = null;
    let ws = null;
    let wsOpen = false;
    let paused = false;
    let ending = false;
    let retry = 0;
    let lastFinalJa = '';
    let speechAt = 0;              // when the current stretch of speech began (for timing)
    let gotPartial = false;
    let unreported = 0;            // seconds streamed since the last usage report
    let limitShown = false;
    const own = [];                // this session's timers
    const chunker = new Chunker(CHUNK_SAMPLES);
    const buffer = [];             // chunks waiting while the connection is down
    const provisional = new Map(); // seq -> { text, at, busy }
    const committedAt = new Map(); // seq -> time the Japanese was settled
    const meter = el('span', { class: 'trmeter' }, el('span', {}));
    const choices = placeChoices();
    let place = choices.find((c) => c.now) || null;

    function info() {
      return { sid: segs.sid, live: !ending, paused, demo: false, translate, lang, place: place?.label || '', name: me.name };
    }
    function announce() { send('state', info()); }

    function drawBar() {
      const t = stats.summary('translate');
      const p = stats.summary('partial');
      hostBar.hidden = false;
      hostBar.replaceChildren(
        el('div', { class: 'trmic' + (paused ? ' off' : '') }, el('span', { class: 'trrec', 'aria-hidden': 'true' }),
          paused ? 'Microphone paused' : 'Microphone on', paused ? null : meter),
        el('div', { class: 'trbuttons' },
          el('button', { type: 'button', class: 'secondary', onclick: () => (paused ? resume() : pause()) }, paused ? '\u25B6 Resume' : '\u23F8 Pause'),
          el('button', { type: 'button', class: 'danger', onclick: end }, '\u25A0 End')),
        choices.length ? el('label', { class: 'trpick' }, 'Where: ',
          el('select', {
            onchange: (e) => { place = choices[Number(e.target.value)] || null; announce(); drawTop(); },
          }, el('option', { value: '-1' }, 'Somewhere else'),
          choices.map((c, i) => el('option', { value: String(i), selected: c === place }, c.label)))) : null,
        el('p', { class: 'trsmall' },
          translate ? '' : 'Translation is off on the server, so the family sees the Japanese only. ',
          p ? `Words appear about ${(p.median / 1000).toFixed(1)} s after speech. ` : '',
          t ? `Translation ${(t.median / 1000).toFixed(1)} s (95% under ${(t.p95 / 1000).toFixed(1)} s).` : ''));
    }

    async function wire() {
      await ctx.audioWorklet.addModule('/translator-worklet.js');
      const source = ctx.createMediaStreamSource(stream);
      node = new AudioWorkletNode(ctx, 'guide-capture');
      const silent = ctx.createGain();
      silent.gain.value = 0; // keeps the graph running without playing the microphone back
      source.connect(node);
      node.connect(silent).connect(ctx.destination);
      node.port.onmessage = (e) => onAudio(e.data);
    }

    async function begin() {
      try {
        await wire();
      } catch {
        // Some browsers can't take the microphone at 16 kHz: use its own rate and resample here.
        node?.disconnect();
        ctx.close().catch(() => {});
        ctx = newContext();
        await wire();
      }
      if (ctx.state === 'suspended') await ctx.resume();
      connect();
      own.push(every(announce, STATE_EVERY_MS), every(report, USAGE_EVERY_MS));
      announce();
      drawBar();
      drawTop();
    }

    function onAudio(samples) {
      if (paused || ending) return;
      const loud = level(samples);
      meter.firstChild.style.width = `${Math.min(100, Math.round(loud * 400))}%`;
      if (loud > 0.02 && !speechAt) speechAt = performance.now();
      for (const chunk of chunker.push(floatTo16(resample(samples, ctx.sampleRate, SAMPLE_RATE)))) {
        if (wsOpen) sendChunk(chunk);
        else {
          buffer.push(chunk);
          if (buffer.length > BUFFER_SECONDS * (SAMPLE_RATE / CHUNK_SAMPLES)) buffer.shift();
        }
      }
    }

    let firstChunk = true;
    function sendChunk(chunk) {
      const message = { message_type: 'input_audio_chunk', audio_base_64: pcmToBase64(chunk), commit: false, sample_rate: SAMPLE_RATE };
      if (firstChunk && lastFinalJa) message.previous_text = lastFinalJa.slice(-200);
      firstChunk = false;
      ws.send(JSON.stringify(message));
      unreported += CHUNK_SAMPLES / SAMPLE_RATE;
    }

    function connect() {
      const params = new URLSearchParams({
        model_id: grant.model || 'scribe_v2_realtime', token, language_code: lang, audio_format: 'pcm_16000',
        commit_strategy: 'vad', vad_silence_threshold_secs: '0.7',
      });
      token = null; // single use
      ws = new WebSocket(`${STT_URL}?${params}`);
      firstChunk = true;
      ws.onopen = () => {
        wsOpen = true;
        retry = 0;
        while (buffer.length && wsOpen) sendChunk(buffer.shift());
      };
      ws.onmessage = (e) => {
        let msg;
        try { msg = JSON.parse(e.data); } catch { return; }
        onStt(msg);
      };
      ws.onclose = () => {
        wsOpen = false;
        if (!ending && !paused) reconnect();
      };
      ws.onerror = () => { /* onclose follows */ };
    }

    async function reconnect() {
      const wait = Math.min(15_000, 1000 * 2 ** retry);
      retry += 1;
      setTimeout(async () => {
        if (ending || paused || wsOpen) return;
        try {
          const again = await call('start');
          token = again.token;
          translate = again.translate === true;
          connect();
        } catch (err) {
          if (err.code === 'limit' || err.code === 'no_listen' || err.code === 'not_on_trip') { toast(err.message, true); end(); return; }
          reconnect();
        }
      }, wait);
    }

    function onStt(msg) {
      const type = msg?.message_type;
      if (type === 'partial_transcript') {
        const text = cleanText(msg.text, 600);
        if (!text) return;
        if (!gotPartial && speechAt) stats.add('partial', performance.now() - speechAt);
        gotPartial = true;
        const s = segs.seq;
        segs.update(s, { src: text, final: false });
        maybeProvisional(s, text);
      } else if (type === 'committed_transcript') {
        const text = cleanText(msg.text, 600);
        const s = segs.seq;
        speechAt = 0;
        gotPartial = false;
        if (!text) {
          if (store.get(s)) segs.update(s, { src: '', he: '', en: '', final: true, done: true }, true);
          return;
        }
        lastFinalJa = text;
        committedAt.set(s, performance.now());
        segs.update(s, { src: text, final: true }, true);
        segs.next();
        translateSeg(s, text, false);
      } else if (type === 'session_time_limit_exceeded') {
        ws?.close();
      } else if (type === 'auth_error' || type === 'quota_exceeded' || type === 'unaccepted_terms') {
        toast(type === 'quota_exceeded' ? 'The ElevenLabs account has no minutes left.' : 'ElevenLabs refused the connection.', true);
        end();
      } else if (type && /error|exceeded|throttled|limited/.test(type)) {
        console.warn('Scribe:', type, msg.error);
      }
    }

    function maybeProvisional(s, text) {
      if (!translate) return;
      const last = provisional.get(s);
      if (last?.busy || !wantsProvisional(text, last, performance.now())) return;
      provisional.set(s, { text, at: performance.now(), busy: true });
      translateSeg(s, text, true).finally(() => { const p = provisional.get(s); if (p) p.busy = false; });
    }

    async function translateSeg(s, text, partial, attempt = 0) {
      if (!translate) {
        if (!partial) segs.update(s, { done: true }, true);
        return;
      }
      const recent = store.list().filter((x) => x.seq < s && x.done && x.src).slice(-4).map(({ src, he, en }) => ({ src, he, en }));
      try {
        const out = await call('translate', { text, lang, partial, item_id: place?.id || null, recent });
        const seg = store.get(s);
        if (!seg || seg.done) return;
        if (partial && seg.final && seg.src !== text && seg.he) return; // an older guess; the full one is coming
        segs.update(s, { he: cleanText(out.he), en: cleanText(out.en), done: !partial }, true);
        if (!partial && committedAt.has(s)) stats.add('translate', performance.now() - committedAt.get(s));
        drawBar();
      } catch (err) {
        if (err.code === 'translate_off') { translate = false; announce(); drawBar(); if (!partial) segs.update(s, { done: true }, true); return; }
        if (err.code === 'limit') {
          if (!limitShown) toast(err.message, true);
          limitShown = true;
          translate = false;
          announce();
          if (!partial) segs.update(s, { done: true }, true);
          return;
        }
        if (!partial && attempt < 1) return translateSeg(s, text, false, attempt + 1);
        if (!partial) segs.update(s, { done: true }, true);
      }
    }

    function report() {
      const seconds = Math.round(unreported);
      if (seconds <= 0) return;
      unreported -= seconds;
      call('usage', { seconds }).catch(() => { unreported += seconds; });
    }

    function pause() {
      paused = true;
      stream.getAudioTracks().forEach((t) => { t.enabled = false; });
      try { ws?.close(); } catch { /* already closed */ }
      buffer.length = 0;
      announce(); drawBar(); drawTop();
    }

    async function resume() {
      try {
        const again = await call('start');
        token = again.token;
        translate = again.translate === true;
      } catch (err) { toast(err.message, true); return; }
      paused = false;
      speechAt = 0;
      stream.getAudioTracks().forEach((t) => { t.enabled = true; });
      connect();
      announce(); drawBar(); drawTop();
    }

    function end() {
      if (ending) return;
      ending = true;
      stopTimers(own);
      announce();
      report();
      try { ws?.close(); } catch { /* already closed */ }
      stream.getTracks().forEach((t) => t.stop());
      node?.disconnect();
      ctx?.close().catch(() => {});
      hostBar.hidden = true;
      session = null;
      role = 'listener';
      retrack();
      drawControls();
      drawTop();
    }

    return { begin, info, announce, backlog: throttle(segs.backlog, 2000), end };
  }

  // The plan items the guide may be talking about: today's first, by time.
  function placeChoices() {
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const nowTime = `${String(today.getHours()).padStart(2, '0')}:${String(today.getMinutes()).padStart(2, '0')}`;
    const todays = items.filter((i) => i.day === iso);
    const pool = todays.length ? todays : items.filter((i) => i.place || i.title);
    const list = pool.slice(0, 40).map((i) => ({ id: i.id, label: cleanText(i.title || i.place, 80), at: i.at || '' }));
    if (todays.length) {
      const started = list.filter((c) => c.at && c.at.slice(0, 5) <= nowTime);
      const current = started[started.length - 1];
      if (current) current.now = true;
    }
    return list;
  }

  // ---- Demo ---------------------------------------------------------------

  function startDemo() {
    if (role !== 'listener') return;
    role = 'demo';
    store.clear();
    redrawAll();
    // When someone else is live on the trip, the demo stays on this phone.
    const share = !hostLive();
    const segs = makeSegments({ share, lang: 'ja' });
    let ending = false;
    const info = () => ({ sid: segs.sid, live: !ending, paused: false, demo: true, translate: true, lang: 'ja', place: DEMO_PLACE, name: me.name });
    const announce = () => segs.send('state', info());
    let line = 0;
    let step = 0;
    let steps = demoSteps(DEMO_SCRIPT[0]);
    const tick = () => {
      if (ending) return;
      const s = steps[step];
      const change = { src: s.src, final: s.final };
      if (s.he) Object.assign(change, { he: s.he, en: s.en, done: !!s.done });
      segs.update(segs.seq, change);
      step += 1;
      if (step >= steps.length) {
        segs.next();
        line += 1;
        if (line >= DEMO_SCRIPT.length) { setTimeout(end, 2500); return; }
        steps = demoSteps(DEMO_SCRIPT[line]);
        step = 0;
        setTimeout(tick, 1400);
      } else setTimeout(tick, steps[step - 1].final ? 700 : 140);
    };
    function end() {
      if (ending) return;
      ending = true;
      stopTimers([beat]);
      announce();
      hostBar.hidden = true;
      session = null;
      role = 'listener';
      retrack();
      drawTop();
      toast('Demo finished');
    }
    hostBar.hidden = false;
    hostBar.replaceChildren(
      el('p', { class: 'trnote' }, share ? 'Demo: a made-up guide in Japanese. Other phones on this trip see it too, and can read it aloud.' : 'Demo: a made-up guide in Japanese, on this phone only.'),
      el('div', { class: 'trbuttons' }, el('button', { type: 'button', class: 'danger', onclick: end }, '\u25A0 End demo')));
    session = { info, announce, backlog: throttle(segs.backlog, 2000), end };
    retrack();
    announce();
    const beat = every(announce, STATE_EVERY_MS);
    drawTop();
    setTimeout(tick, 500);
  }

  // -------------------------------------------------------------------------
  // Phone helpers

  async function keepAwake() {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wake = await navigator.wakeLock.request('screen'); } catch { /* not allowed now */ }
  }
  const onVisible = () => { if (document.visibilityState === 'visible') keepAwake(); };

  function fullScreen() {
    const go = root.requestFullscreen || root.webkitRequestFullscreen;
    if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
    else if (go) go.call(root).catch?.(() => {});
    else toast('Full screen isn\u2019t available on this phone.');
  }

  function close() {
    if (closed) return;
    closed = true;
    session?.end();
    speaker?.stop();
    timers.forEach(clearInterval);
    document.removeEventListener('visibilitychange', onVisible);
    wake?.release().catch(() => {});
    if (channel) supabase.removeChannel(channel);
    onState?.({ live: false });
    if (!embedded) onBack?.();
  }

  // -------------------------------------------------------------------------

  applySize();
  drawControls();
  view.replaceChildren(root);
  if (!embedded) window.scrollTo(0, 0);
  drawTop();
  keepAwake();
  document.addEventListener('visibilitychange', onVisible);
  every(drawTop, 5000); // notices when the host has gone quiet
  joinChannel().catch(() => { channelState = 'bad'; drawTop(); });
  call('status').then((s) => { service = s; }, () => { service = { error: true }; }).finally(drawTop);
  return { close };
}

// The phone's own voices. One line at a time; if lines pile up (a fast talker),
// it skips ahead to the newest so the voice doesn't fall behind.
function makeSpeaker(rate) {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
  if (!synth || typeof window.SpeechSynthesisUtterance !== 'function') return null;
  const tags = { he: 'he-IL', en: 'en-US' };
  let queue = [];
  let busy = false;
  let last = null;
  const voiceFor = (lang) => {
    const voices = synth.getVoices() || [];
    return voices.find((v) => v.lang?.toLowerCase().replace('_', '-') === tags[lang].toLowerCase())
      || voices.find((v) => v.lang?.toLowerCase().startsWith(lang === 'he' ? 'he' : lang) || (lang === 'he' && v.lang?.toLowerCase().startsWith('iw')));
  };
  const speak = (item) => {
    const u = new window.SpeechSynthesisUtterance(item.text);
    u.lang = tags[item.lang] || item.lang;
    const voice = voiceFor(item.lang);
    if (voice) u.voice = voice;
    u.rate = rate();
    u.onend = u.onerror = () => { busy = false; next(); };
    busy = true;
    last = item;
    synth.speak(u);
  };
  const next = () => {
    if (busy || !queue.length) return;
    if (queue.length > 2) queue = queue.slice(-1);
    speak(queue.shift());
  };
  return {
    say(text, lang) { queue.push({ text, lang }); next(); },
    replay() { if (!last) return; synth.cancel(); queue = []; busy = false; speak(last); },
    stop() { queue = []; busy = false; synth.cancel(); },
    // Phones only start speaking from a tap: an empty line on the tap opens the way.
    unlock() { try { synth.cancel(); const u = new window.SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); } catch { /* not allowed */ } },
    hasVoice: (lang) => !!voiceFor(lang),
  };
}

function newContext(rate) {
  if (rate) { try { return new AudioContext({ sampleRate: rate }); } catch { /* fall through */ } }
  return new (window.AudioContext || window.webkitAudioContext)();
}

function throttle(fn, ms) {
  let last = 0;
  return (...args) => {
    const now = Date.now();
    if (now - last < ms) return;
    last = now;
    fn(...args);
  };
}
