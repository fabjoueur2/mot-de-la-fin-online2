/**
 * De fil en mots — phrases à l’aveugle, deux mots à la fois.
 */
'use strict';

const crypto = require('crypto');
const { sanitizeDisplayName } = require('../../lib/sanitize');
const {
  THEMES,
  AWARDS,
  shuffle,
  pickMission,
  pickPersona,
  pickEvent,
  pickCursedWord,
  getTheme
} = require('./missions');

const GAME_ID = 'de-fil-en-mots';
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 12;
const DISCONNECT_GRACE_MS = 120_000;

const MODES = {
  classique: { label: 'Classique', writeSec: 15, missions: false, events: false, personas: false },
  chaos: { label: 'Chaos', writeSec: 15, missions: true, events: true, personas: false },
  sans_filtre: { label: 'Sans filtre', writeSec: 15, missions: true, events: false, personas: false },
  a_theme: { label: 'À thème', writeSec: 15, missions: false, events: false, personas: false },
  mort_de_rire: { label: 'Mort de rire', writeSec: 5, missions: false, events: false, personas: false },
  double_perso: { label: 'Double personnalité', writeSec: 15, missions: false, events: false, personas: true }
};

const DEFAULT_CONFIG = {
  mode: 'classique',
  tableRounds: 4,
  writeSec: 15,
  themeId: 'mariage',
  eventChance: 0.35
};

function newReconnectToken() {
  return crypto.randomBytes(16).toString('hex');
}

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

function sanitizeConfig(raw = {}) {
  const c = { ...DEFAULT_CONFIG, ...(raw || {}) };
  if (!MODES[c.mode]) c.mode = 'classique';
  c.tableRounds = Math.max(2, Math.min(8, parseInt(c.tableRounds, 10) || 4));
  const modeWrite = MODES[c.mode].writeSec;
  if (c.mode === 'mort_de_rire') c.writeSec = 5;
  else c.writeSec = Math.max(5, Math.min(60, parseInt(c.writeSec, 10) || modeWrite));
  if (!THEMES.some((t) => t.id === c.themeId)) c.themeId = 'mariage';
  c.eventChance = Math.max(0, Math.min(1, Number(c.eventChance) || 0.35));
  return c;
}

function createInitialRoomState({ hostSocketId, playerName, code }) {
  return {
    gameId: GAME_ID,
    code,
    hostId: hostSocketId,
    players: [
      {
        id: hostSocketId,
        name: sanitizeDisplayName(playerName, 'Joueur'),
        ready: false,
        reconnectToken: newReconnectToken()
      }
    ],
    config: sanitizeConfig(DEFAULT_CONFIG),
    configFrozen: false,
    phase: 'lobby',
    // writing | waiting_pass | reveal | vote | results
    tableRound: 0,
    direction: 1, // 1 = next index, -1 = reverse
    phrases: [], // { id, ownerId, segments: [{ playerId, words: [w1,w2], at }] }
    assignments: {}, // playerId -> phraseId they currently hold
    submissions: {}, // playerId -> true when submitted this beat
    drafts: {},
    missions: {}, // playerId -> mission
    personas: {},
    activeEvent: null,
    eventTargets: [],
    phaseEndsAt: null,
    revealPhraseIndex: 0,
    revealSegmentIndex: 0,
    revealAcks: {},
    votes: {}, // voterId -> { awardId: phraseId }
    voteReady: {},
    results: null
  };
}

function getPlayer(room, id) {
  return room.players.find((p) => p.id === id);
}

function isHost(room, socketId) {
  return room.hostId === socketId;
}

function playerIndex(room, id) {
  return room.players.findIndex((p) => p.id === id);
}

function nextPlayerId(room, fromId, dir = room.direction || 1) {
  const n = room.players.length;
  if (!n) return null;
  const i = playerIndex(room, fromId);
  if (i < 0) return room.players[0].id;
  const j = (i + dir + n * 10) % n;
  return room.players[j].id;
}

function migratePlayerId(room, oldId, newId) {
  if (!oldId || !newId || oldId === newId) return;
  const p = getPlayer(room, oldId);
  if (p) p.id = newId;
  if (room.hostId === oldId) room.hostId = newId;

  if (room.assignments[oldId] != null) {
    room.assignments[newId] = room.assignments[oldId];
    delete room.assignments[oldId];
  }
  if (room.submissions[oldId] != null) {
    room.submissions[newId] = room.submissions[oldId];
    delete room.submissions[oldId];
  }
  if (room.drafts[oldId] != null) {
    room.drafts[newId] = room.drafts[oldId];
    delete room.drafts[oldId];
  }
  if (room.missions[oldId]) {
    room.missions[newId] = room.missions[oldId];
    delete room.missions[oldId];
  }
  if (room.personas[oldId]) {
    room.personas[newId] = room.personas[oldId];
    delete room.personas[oldId];
  }
  if (room.votes[oldId]) {
    room.votes[newId] = room.votes[oldId];
    delete room.votes[oldId];
  }
  if (room.voteReady[oldId] != null) {
    room.voteReady[newId] = room.voteReady[oldId];
    delete room.voteReady[oldId];
  }
  if (room.revealAcks[oldId] != null) {
    room.revealAcks[newId] = room.revealAcks[oldId];
    delete room.revealAcks[oldId];
  }
  room.eventTargets = (room.eventTargets || []).map((id) => (id === oldId ? newId : id));
  for (const ph of room.phrases || []) {
    if (ph.ownerId === oldId) ph.ownerId = newId;
    for (const seg of ph.segments || []) {
      if (seg.playerId === oldId) seg.playerId = newId;
    }
  }
}

function softDisconnect(room, socketId) {
  if (room.phase === 'lobby' || room.phase === 'results') return false;
  const p = getPlayer(room, socketId);
  if (!p) return false;
  p.disconnectedAt = Date.now();
  return true;
}

function reclaimPlayer(room, token, newSocketId) {
  if (!token || !newSocketId) return { ok: false, msg: 'Session invalide.' };
  const p = room.players.find((x) => x.reconnectToken === token);
  if (!p) return { ok: false, msg: 'Impossible de reprendre.' };
  if (!p.disconnectedAt && p.id !== newSocketId) {
    return { ok: false, msg: 'Siège encore connecté.' };
  }
  migratePlayerId(room, p.id, newSocketId);
  delete p.disconnectedAt;
  if (!p.reconnectToken) p.reconnectToken = newReconnectToken();
  return { ok: true };
}

function pruneDisconnected(room) {
  const now = Date.now();
  const before = room.players.length;
  room.players = room.players.filter(
    (p) => !p.disconnectedAt || now - p.disconnectedAt < DISCONNECT_GRACE_MS
  );
  if (room.players.length !== before) {
    if (room.hostId && !getPlayer(room, room.hostId) && room.players.length) {
      room.hostId = room.players[0].id;
    }
    return true;
  }
  return false;
}

function resetToLobby(room) {
  room.phase = 'lobby';
  room.configFrozen = false;
  room.tableRound = 0;
  room.direction = 1;
  room.phrases = [];
  room.assignments = {};
  room.submissions = {};
  room.drafts = {};
  room.missions = {};
  room.personas = {};
  room.activeEvent = null;
  room.eventTargets = [];
  room.phaseEndsAt = null;
  room.revealPhraseIndex = 0;
  room.revealSegmentIndex = 0;
  room.revealAcks = {};
  room.votes = {};
  room.voteReady = {};
  room.results = null;
  room.themeStarter = null;
  room.players.forEach((p) => {
    p.ready = false;
  });
}

function parseTwoWords(input) {
  const raw = String(input || '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!raw) return { ok: false, msg: 'Écris exactement deux mots.' };
  const parts = raw.split(' ').filter(Boolean);
  if (parts.length !== 2) {
    return { ok: false, msg: 'Exactement deux mots, ni plus ni moins.' };
  }
  const words = parts.map((w) => w.slice(0, 24));
  if (words.some((w) => !/^[\p{L}\p{N}'’\-]+$/u.test(w))) {
    return { ok: false, msg: 'Mots invalides (lettres/chiffres uniquement).' };
  }
  return { ok: true, words };
}

function effectiveWriteSec(room) {
  if (room.activeEvent?.writeSec) return room.activeEvent.writeSec;
  return room.config.writeSec || 15;
}

function setWriteTimer(room) {
  room.phaseEndsAt = Date.now() + effectiveWriteSec(room) * 1000;
}

function assignMissionsAndPersonas(room) {
  room.missions = {};
  room.personas = {};
  const mode = MODES[room.config.mode] || MODES.classique;
  const usedM = [];
  const usedP = [];
  for (const p of room.players) {
    if (mode.missions) {
      const m = pickMission(usedM);
      usedM.push(m.id);
      room.missions[p.id] = { id: m.id, text: m.text };
    }
    if (mode.personas) {
      const per = pickPersona(usedP);
      usedP.push(per.id);
      room.personas[p.id] = { id: per.id, text: per.text };
    }
  }
}

function pickThemeStarterWords(themeId) {
  const theme = getTheme(themeId);
  const options = (theme.starters || [])
    .map((s) => parseTwoWords(s))
    .filter((p) => p.ok)
    .map((p) => p.words);
  if (options.length) {
    return options[Math.floor(Math.random() * options.length)];
  }
  return ['Le', 'thème'];
}

function beginOpening(room) {
  room.tableRound = 0;
  room.direction = 1;

  const isTheme = room.config.mode === 'a_theme';
  const starterWords = isTheme ? pickThemeStarterWords(room.config.themeId) : null;
  room.themeStarter = starterWords;

  room.phrases = room.players.map((p) => ({
    id: crypto.randomBytes(6).toString('hex'),
    ownerId: p.id,
    segments: starterWords
      ? [
          {
            playerId: null,
            words: [...starterWords],
            at: Date.now(),
            system: true,
            theme: true
          }
        ]
      : []
  }));
  room.assignments = {};
  for (const ph of room.phrases) {
    room.assignments[ph.ownerId] = ph.id;
  }
  room.submissions = {};
  room.drafts = {};
  room.activeEvent = null;
  room.eventTargets = [];
  room.phase = 'writing';
  setWriteTimer(room);
}

function maybeTriggerEvent(room) {
  const mode = MODES[room.config.mode] || MODES.classique;
  if (!mode.events) {
    room.activeEvent = null;
    room.eventTargets = [];
    return;
  }
  if (Math.random() > (room.config.eventChance || 0.35)) {
    room.activeEvent = null;
    room.eventTargets = [];
    return;
  }
  const ev = pickEvent();
  room.activeEvent = {
    id: ev.id,
    text: ev.text,
    writeSec: ev.writeSec || null,
    hidePrev: Boolean(ev.hidePrev),
    forceRole: ev.forceRole || null,
    cursedWord: ev.cursedWord ? pickCursedWord() : null,
    reverse: Boolean(ev.reverse),
    shuffle: Boolean(ev.shuffle)
  };
  // Target 1 player or all for global events
  if (ev.reverse || ev.shuffle) {
    room.eventTargets = room.players.map((p) => p.id);
  } else {
    const pick = room.players[Math.floor(Math.random() * room.players.length)];
    room.eventTargets = [pick.id];
  }

  if (room.activeEvent.reverse) {
    room.direction = -(room.direction || 1);
  }
  if (room.activeEvent.shuffle) {
    const phraseIds = room.phrases.map((p) => p.id);
    const holders = shuffle(room.players.map((p) => p.id));
    room.assignments = {};
    holders.forEach((pid, i) => {
      room.assignments[pid] = phraseIds[i % phraseIds.length];
    });
  }
}

function getPhrase(room, phraseId) {
  return room.phrases.find((p) => p.id === phraseId) || null;
}

function lastTwoWords(phrase) {
  if (!phrase?.segments?.length) return [];
  const last = phrase.segments[phrase.segments.length - 1];
  return last?.words || [];
}

function allSubmitted(room) {
  return room.players.every((p) => room.submissions[p.id]);
}

function submitWords(room, playerId, text) {
  if (room.phase !== 'writing') return { ok: false, msg: 'Pas le moment.' };
  if (room.submissions[playerId]) return { ok: false, msg: 'Déjà envoyé.' };
  const phraseId = room.assignments[playerId];
  if (!phraseId) return { ok: false, msg: 'Aucune phrase assignée.' };
  const phrase = getPhrase(room, phraseId);
  if (!phrase) return { ok: false, msg: 'Phrase introuvable.' };

  let parsed = parseTwoWords(text);
  // Cursed word: force one word
  const ev = room.activeEvent;
  const isTarget = (room.eventTargets || []).includes(playerId);
  if (parsed.ok && ev?.cursedWord && isTarget) {
    parsed.words[1] = ev.cursedWord;
  }
  if (!parsed.ok) {
    // Auto-fill from draft or random on timeout handled separately
    return parsed;
  }

  phrase.segments.push({
    playerId,
    words: parsed.words,
    at: Date.now(),
    eventId: isTarget && ev ? ev.id : null
  });
  room.submissions[playerId] = true;
  delete room.drafts[playerId];

  if (allSubmitted(room)) {
    afterBeat(room);
  }
  return { ok: true };
}

function autoSubmitMissing(room) {
  let changed = false;
  for (const p of room.players) {
    if (room.submissions[p.id]) continue;
    const draft = room.drafts[p.id];
    let text = draft;
    const parsed = parseTwoWords(text);
    if (!parsed.ok) {
      text = `${pickCursedWord()} ${pickCursedWord()}`;
    }
    submitWords(room, p.id, text);
    changed = true;
  }
  return changed;
}

function afterBeat(room) {
  // Opening beat = tableRound 0; after each full pass increment
  room.tableRound += 1;
  room.submissions = {};
  room.drafts = {};

  if (room.tableRound >= room.config.tableRounds) {
    enterReveal(room);
    return;
  }

  // Pass each phrase to next holder
  const nextAssign = {};
  for (const p of room.players) {
    const phraseId = room.assignments[p.id];
    const nextId = nextPlayerId(room, p.id, room.direction || 1);
    // We'll reassign by phrase ownership pass: each phrase moves to next of current holder
    if (phraseId) {
      // find who should get it: next of current holder
      nextAssign[nextId] = nextAssign[nextId] || null;
    }
  }
  // Proper pass: for each current assignment, move phrase to next player
  const moved = {};
  for (const [holderId, phraseId] of Object.entries(room.assignments)) {
    const nextId = nextPlayerId(room, holderId, room.direction || 1);
    moved[nextId] = phraseId;
  }
  room.assignments = moved;

  maybeTriggerEvent(room);
  room.phase = 'writing';
  setWriteTimer(room);
}

function enterReveal(room) {
  room.phase = 'reveal';
  room.phaseEndsAt = null;
  room.activeEvent = null;
  room.eventTargets = [];
  room.revealPhraseIndex = 0;
  room.revealSegmentIndex = 0;
  room.revealAcks = {};
}

function advanceReveal(room) {
  if (room.phase !== 'reveal') return false;
  const ph = room.phrases[room.revealPhraseIndex];
  if (!ph) {
    enterVote(room);
    return true;
  }
  room.revealSegmentIndex += 1;
  room.revealAcks = {};
  if (room.revealSegmentIndex >= (ph.segments?.length || 0)) {
    room.revealPhraseIndex += 1;
    room.revealSegmentIndex = 0;
    if (room.revealPhraseIndex >= room.phrases.length) {
      enterVote(room);
      return true;
    }
  }
  return true;
}

function ackReveal(room, playerId) {
  if (room.phase !== 'reveal') return { ok: false, msg: 'Pas le moment.' };
  room.revealAcks[playerId] = true;
  if (room.players.every((p) => room.revealAcks[p.id])) {
    advanceReveal(room);
  }
  return { ok: true };
}

function enterVote(room) {
  room.phase = 'vote';
  room.votes = {};
  room.voteReady = {};
  room.phaseEndsAt = Date.now() + 90_000;
}

function castVotes(room, playerId, ballot = {}) {
  if (room.phase !== 'vote') return { ok: false, msg: 'Pas le moment.' };
  const clean = {};
  for (const a of AWARDS) {
    const pid = ballot[a.id];
    if (pid && room.phrases.some((ph) => ph.id === pid)) {
      clean[a.id] = pid;
    }
  }
  room.votes[playerId] = clean;
  room.voteReady[playerId] = true;
  if (room.players.every((p) => room.voteReady[p.id])) {
    finishVotes(room);
  }
  return { ok: true };
}

function finishVotes(room) {
  const tallies = {};
  for (const a of AWARDS) {
    tallies[a.id] = {};
  }
  for (const ballot of Object.values(room.votes)) {
    for (const [awardId, phraseId] of Object.entries(ballot || {})) {
      if (!tallies[awardId]) continue;
      tallies[awardId][phraseId] = (tallies[awardId][phraseId] || 0) + 1;
    }
  }
  const winners = {};
  for (const a of AWARDS) {
    const entries = Object.entries(tallies[a.id] || {});
    entries.sort((x, y) => y[1] - x[1]);
    winners[a.id] = entries[0]
      ? { phraseId: entries[0][0], votes: entries[0][1] }
      : null;
  }
  room.results = {
    winners,
    tallies,
    missions: { ...room.missions },
    personas: { ...room.personas }
  };
  room.phase = 'results';
  room.phaseEndsAt = null;
}

function canStart(room) {
  if (room.players.length < MIN_PLAYERS) {
    return { ok: false, msg: `Minimum ${MIN_PLAYERS} joueurs.` };
  }
  if (room.players.length > MAX_PLAYERS) {
    return { ok: false, msg: `Maximum ${MAX_PLAYERS} joueurs.` };
  }
  if (!room.players.every((p) => p.ready)) {
    return { ok: false, msg: 'Tous les joueurs doivent être prêts.' };
  }
  return { ok: true };
}

function startGame(room) {
  const check = canStart(room);
  if (!check.ok) return check;
  room.config = sanitizeConfig(room.config);
  room.configFrozen = true;
  assignMissionsAndPersonas(room);
  beginOpening(room);
  return { ok: true };
}

function ensureValidMaster(room) {
  if (!getPlayer(room, room.hostId) && room.players.length) {
    room.hostId = room.players[0].id;
  }
}

function onTick(room) {
  let changed = pruneDisconnected(room);
  if (room.players.length === 0) return 'delete';

  const now = Date.now();
  if (room.phase === 'writing' && room.phaseEndsAt && now >= room.phaseEndsAt) {
    autoSubmitMissing(room);
    return true;
  }
  if (room.phase === 'vote' && room.phaseEndsAt && now >= room.phaseEndsAt) {
    // Auto-ready missing voters with empty ballot
    for (const p of room.players) {
      if (!room.voteReady[p.id]) {
        room.votes[p.id] = room.votes[p.id] || {};
        room.voteReady[p.id] = true;
      }
    }
    finishVotes(room);
    return true;
  }
  return changed;
}

function phrasePreview(phrase, room) {
  const owner = getPlayer(room, phrase.ownerId);
  return {
    id: phrase.id,
    ownerId: phrase.ownerId,
    ownerName: owner?.name || '?',
    wordCount: (phrase.segments || []).reduce((n, s) => n + (s.words?.length || 0), 0),
    segmentCount: (phrase.segments || []).length,
    fullText: (phrase.segments || []).map((s) => (s.words || []).join(' ')).join(' ')
  };
}

function sanitizeRoom(room, socketId) {
  const me = getPlayer(room, socketId);
  const cfg = room.config;
  const mode = MODES[cfg.mode] || MODES.classique;
  const myPhraseId = room.assignments[socketId] || null;
  const myPhrase = myPhraseId ? getPhrase(room, myPhraseId) : null;
  const isEventTarget = (room.eventTargets || []).includes(socketId);
  const hidePrev = Boolean(room.activeEvent?.hidePrev && isEventTarget);

  let prompt = null;
  if (room.phase === 'writing' && myPhrase) {
    const prev = hidePrev ? [] : lastTwoWords(myPhrase);
    prompt = {
      phraseId: myPhrase.id,
      isOpening: (myPhrase.segments || []).length === 0,
      previousWords: prev,
      hidePrevious: hidePrev,
      cursedWord:
        isEventTarget && room.activeEvent?.cursedWord
          ? room.activeEvent.cursedWord
          : null,
      forceRole:
        isEventTarget && room.activeEvent?.forceRole
          ? room.activeEvent.forceRole
          : null
    };
  }

  let reveal = null;
  if (room.phase === 'reveal') {
    const ph = room.phrases[room.revealPhraseIndex];
    const seg = ph?.segments?.[room.revealSegmentIndex] || null;
    const author = seg?.playerId ? getPlayer(room, seg.playerId) : null;
    const shown = (ph?.segments || [])
      .slice(0, room.revealSegmentIndex + 1)
      .map((s) => ({
        playerId: s.playerId,
        name: s.system || !s.playerId
          ? `Thème · ${getTheme(cfg.themeId).label}`
          : getPlayer(room, s.playerId)?.name || '?',
        words: s.words
      }));
    reveal = {
      phraseIndex: room.revealPhraseIndex,
      phraseTotal: room.phrases.length,
      segmentIndex: room.revealSegmentIndex,
      segmentTotal: ph?.segments?.length || 0,
      ownerName: getPlayer(room, ph?.ownerId)?.name || '?',
      currentAuthor: seg?.system || !seg?.playerId
        ? `Thème · ${getTheme(cfg.themeId).label}`
        : author?.name || null,
      currentWords: seg?.words || null,
      shown,
      iAcked: Boolean(room.revealAcks[socketId]),
      waiting: Boolean(room.revealAcks[socketId])
        ? !room.players.every((p) => room.revealAcks[p.id])
        : false
    };
  }

  const showSecrets = room.phase === 'results' || room.phase === 'vote';

  return {
    gameId: room.gameId,
    code: room.code,
    phase: room.phase,
    isHost: isHost(room, socketId),
    myId: socketId,
    myName: me?.name || '',
    reconnectToken: me?.reconnectToken || null,
    hostId: room.hostId,
    config: sanitizeConfig(cfg),
    configFrozen: room.configFrozen,
    modes: Object.fromEntries(
      Object.entries(MODES).map(([k, v]) => [k, { label: v.label, writeSec: v.writeSec }])
    ),
    themes: THEMES.map((t) => ({ id: t.id, label: t.label })),
    awards: AWARDS,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      isHost: p.id === room.hostId,
      ready: Boolean(p.ready),
      disconnected: Boolean(p.disconnectedAt),
      submitted: Boolean(room.submissions[p.id]),
      voteReady: Boolean(room.voteReady[p.id])
    })),
    tableRound: room.tableRound,
    tableRounds: cfg.tableRounds,
    direction: room.direction,
    submittedCount: Object.keys(room.submissions).length,
    mySubmitted: Boolean(room.submissions[socketId]),
    prompt,
    mission: room.missions[socketId] || null,
    persona: room.personas[socketId] || null,
    activeEvent:
      room.activeEvent && (isEventTarget || (room.eventTargets || []).length === room.players.length)
        ? {
            id: room.activeEvent.id,
            text: room.activeEvent.text,
            cursedWord: isEventTarget ? room.activeEvent.cursedWord : null,
            forceRole: isEventTarget ? room.activeEvent.forceRole : null,
            writeSec: room.activeEvent.writeSec
          }
        : room.activeEvent
          ? { id: room.activeEvent.id, text: room.activeEvent.text, global: true }
          : null,
    themeHint:
      cfg.mode === 'a_theme'
        ? {
            id: cfg.themeId,
            label: getTheme(cfg.themeId).label,
            starterWords: room.themeStarter || null
          }
        : null,
    phaseEndsAt: room.phaseEndsAt,
    phaseRemainingMs: room.phaseEndsAt
      ? Math.max(0, room.phaseEndsAt - Date.now())
      : null,
    writeSec: effectiveWriteSec(room),
    reveal,
    phrasesForVote:
      room.phase === 'vote' || room.phase === 'results'
        ? room.phrases.map((ph) => phrasePreview(ph, room))
        : [],
    myVotes: room.votes[socketId] || null,
    results:
      room.phase === 'results'
        ? {
            ...room.results,
            phrases: room.phrases.map((ph) => ({
              ...phrasePreview(ph, room),
              segments: (ph.segments || []).map((s) => ({
                playerId: s.playerId,
                name: s.system || !s.playerId
                  ? `Thème · ${getTheme(cfg.themeId).label}`
                  : getPlayer(room, s.playerId)?.name || '?',
                words: s.words
              }))
            })),
            missions: showSecrets ? room.results?.missions : null,
            personas: showSecrets ? room.results?.personas : null
          }
        : null,
    minPlayers: MIN_PLAYERS,
    maxPlayers: MAX_PLAYERS,
    modeLabel: mode.label
  };
}

function getRoom(ctx, socket) {
  const room = ctx.rooms.get(ctx.socketToRoom.get(socket.id));
  if (!room || room.gameId !== GAME_ID) return null;
  return room;
}

function registerHandlers(io, ctx) {
  const { broadcastRoom, joinSocketToRoom, leaveRoom, rooms, socketToRoom } = ctx;

  io.on('connection', (socket) => {
    socket.on('dff-update-config', (payload = {}) => {
      const room = getRoom(ctx, socket);
      if (!room || !isHost(room, socket.id) || room.phase !== 'lobby') return;
      room.config = sanitizeConfig({ ...room.config, ...payload });
      broadcastRoom(room);
    });

    socket.on('dff-set-ready', ({ ready } = {}) => {
      const room = getRoom(ctx, socket);
      if (!room || room.phase !== 'lobby') return;
      const p = getPlayer(room, socket.id);
      if (!p) return;
      p.ready = Boolean(ready);
      broadcastRoom(room);
    });

    socket.on('dff-start-game', () => {
      const room = getRoom(ctx, socket);
      if (!room || !isHost(room, socket.id) || room.phase !== 'lobby') return;
      const check = startGame(room);
      if (!check.ok) {
        socket.emit('error-msg', check.msg);
        return;
      }
      broadcastRoom(room);
    });

    socket.on('dff-sync-draft', ({ text } = {}) => {
      const room = getRoom(ctx, socket);
      if (!room || room.phase !== 'writing') return;
      room.drafts[socket.id] = String(text || '').slice(0, 64);
    });

    socket.on('dff-submit', ({ text } = {}) => {
      const room = getRoom(ctx, socket);
      if (!room) {
        socket.emit('error-msg', 'Tu n’es plus dans une partie.');
        return;
      }
      const result = submitWords(room, socket.id, text);
      if (!result.ok) {
        socket.emit('error-msg', result.msg);
        return;
      }
      broadcastRoom(room);
    });

    socket.on('dff-reveal-continue', () => {
      const room = getRoom(ctx, socket);
      if (!room) return;
      const result = ackReveal(room, socket.id);
      if (!result.ok) {
        socket.emit('error-msg', result.msg);
        return;
      }
      broadcastRoom(room);
    });

    socket.on('dff-cast-votes', (ballot = {}) => {
      const room = getRoom(ctx, socket);
      if (!room) return;
      const result = castVotes(room, socket.id, ballot);
      if (!result.ok) {
        socket.emit('error-msg', result.msg);
        return;
      }
      broadcastRoom(room);
    });

    socket.on('dff-back-to-lobby', () => {
      const room = getRoom(ctx, socket);
      if (!room || !isHost(room, socket.id)) return;
      resetToLobby(room);
      broadcastRoom(room);
    });

    socket.on('dff-rematch', () => {
      const room = getRoom(ctx, socket);
      if (!room || !isHost(room, socket.id) || room.phase !== 'results') return;
      room.players.forEach((p) => {
        p.ready = true;
      });
      const check = startGame(room);
      if (!check.ok) {
        socket.emit('error-msg', check.msg);
        return;
      }
      broadcastRoom(room);
    });

    socket.on('dff-reclaim', ({ code, token } = {}) => {
      const roomCode = String(code || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 6);
      const room = rooms.get(roomCode);
      if (!room || room.gameId !== GAME_ID) {
        socket.emit('error-msg', 'Partie introuvable.');
        return;
      }
      if (room.phase === 'lobby' || room.phase === 'results') {
        socket.emit('error-msg', 'Impossible de reprendre.');
        return;
      }
      const prev = socketToRoom.get(socket.id);
      if (prev && prev !== roomCode) leaveRoom(socket);
      const result = reclaimPlayer(room, token, socket.id);
      if (!result.ok) {
        socket.emit('error-msg', result.msg);
        return;
      }
      joinSocketToRoom(socket, room);
      broadcastRoom(room);
    });
  });
}

module.exports = {
  id: GAME_ID,
  createInitialRoomState,
  sanitizeRoom,
  ensureValidMaster,
  softDisconnect,
  onTick,
  registerHandlers,
  MIN_PLAYERS,
  MAX_PLAYERS,
  startGame,
  submitWords,
  sanitizeConfig,
  DEFAULT_CONFIG,
  MODES,
  parseTwoWords
};
