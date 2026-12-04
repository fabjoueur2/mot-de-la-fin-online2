/* De fil en mots */
const GAME_ID = 'de-fil-en-mots';
const GAME_PATH = '/games/de-fil-en-mots/';
const SESSION_KEY = 'dff-session';
const socket = io({ transports: ['websocket', 'polling'] });

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

let state = null;
let ballot = {};
let selectedAward = null;
let configTimer = null;
let lastWriteKey = null;

function clearWordInputs() {
  if ($('word1')) $('word1').value = '';
  if ($('word2')) {
    $('word2').value = '';
    delete $('word2').dataset.cursed;
  }
}

const escapeHtml =
  typeof window !== 'undefined' && window.escapeHtml
    ? window.escapeHtml
    : (s) =>
        String(s ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');

function showToast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg || 'Erreur';
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2800);
}

function showScreen(id) {
  document.querySelectorAll('.screen').forEach((el) => el.classList.remove('active'));
  $(id)?.classList.add('active');
}

function setStatus(text, ok) {
  const el = $('connection-status');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('ok', Boolean(ok));
}

function playerName() {
  return $('player-name')?.value.trim() || 'Joueur';
}

function saveSession(s) {
  if (!s?.code || !s?.reconnectToken) return;
  if (s.phase === 'lobby' || s.phase === 'results') return;
  try {
    sessionStorage.setItem(
      SESSION_KEY,
      JSON.stringify({ code: s.code, token: s.reconnectToken })
    );
  } catch {
    /* ignore */
  }
}

function clearSession() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

function loadSession() {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}

function tryReclaim() {
  const s = loadSession();
  if (!s?.code || !s?.token || !socket.connected) return;
  socket.emit('dff-reclaim', { code: s.code, token: s.token });
}

function pushConfig() {
  if (!state?.isHost || state.phase !== 'lobby') return;
  clearTimeout(configTimer);
  configTimer = setTimeout(() => {
    socket.emit('dff-update-config', {
      mode: $('cfg-play-mode-value')?.value || state.config?.mode || 'classique',
      tableRounds: parseInt($('cfg-rounds')?.value || '4', 10),
      writeSec: state.config?.writeSec || 15,
      themeId: $('cfg-theme')?.value || 'mariage'
    });
  }, 150);
}

function renderModes(s) {
  const grid = $('mode-grid');
  if (!grid || !s.modes) return;
  if (!grid.dataset.ready) {
    grid.innerHTML = Object.entries(s.modes)
      .map(
        ([id, m]) =>
          `<button type="button" class="dff-mode-btn" data-mode="${id}">${escapeHtml(m.label)}</button>`
      )
      .join('');
    grid.dataset.ready = '1';
    // hidden field
    if (!$('cfg-play-mode-value')) {
      const inp = document.createElement('input');
      inp.type = 'hidden';
      inp.id = 'cfg-play-mode-value';
      grid.appendChild(inp);
    }
    grid.querySelectorAll('.dff-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state?.isHost) return;
        $('cfg-play-mode-value').value = btn.dataset.mode;
        grid.querySelectorAll('.dff-mode-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        $('theme-wrap').style.display = btn.dataset.mode === 'a_theme' ? 'block' : 'none';
        pushConfig();
      });
    });
  }
  const mode = s.config?.mode || 'classique';
  if ($('cfg-play-mode-value')) $('cfg-play-mode-value').value = mode;
  grid.querySelectorAll('.dff-mode-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  if ($('theme-wrap')) {
    $('theme-wrap').style.display = mode === 'a_theme' ? 'block' : 'none';
  }
}

function fillThemes(s) {
  const sel = $('cfg-theme');
  if (!sel || !s.themes || sel.dataset.ready) return;
  sel.innerHTML = s.themes
    .map((t) => `<option value="${t.id}">${escapeHtml(t.label)}</option>`)
    .join('');
  sel.dataset.ready = '1';
}

function renderPlayers(el, players) {
  if (!el) return;
  el.innerHTML = (players || [])
    .map((p) => {
      const bits = [
        escapeHtml(p.name),
        p.isHost ? 'hôte' : null,
        p.ready ? 'prêt ✓' : null,
        p.disconnected ? '⚠' : null
      ].filter(Boolean);
      return `<li>${bits.join(' · ')}</li>`;
    })
    .join('');
}

function renderLobby(s) {
  clearSession();
  showScreen('screen-lobby');
  $('lobby-code').textContent = s.code || '------';
  $('lobby-count').textContent = `(${s.players?.length || 0}/${s.maxPlayers || 12})`;
  renderPlayers($('lobby-players'), s.players);
  const me = s.players?.find((p) => p.id === s.myId);
  $('lobby-hint').textContent =
    (s.players?.length || 0) < (s.minPlayers || 3)
      ? `Encore ${s.minPlayers - (s.players?.length || 0)} joueur(s)…`
      : s.players.every((p) => p.ready)
        ? 'Tout le monde est prêt !'
        : 'Chacun doit être prêt.';
  $('btn-ready').textContent = me?.ready ? 'Pas prêt' : 'Je suis prêt';
  $('btn-start').style.display = s.isHost ? 'inline-block' : 'none';
  $('host-config').style.display = s.isHost ? 'block' : 'none';
  renderModes(s);
  fillThemes(s);
  if (s.isHost && !document.activeElement?.closest?.('#host-config')) {
    if ($('cfg-rounds')) $('cfg-rounds').value = String(s.config?.tableRounds || 4);
    if ($('cfg-theme') && s.config?.themeId) $('cfg-theme').value = s.config.themeId;
  }
}

function renderWrite(s) {
  saveSession(s);
  showScreen('screen-write');
  $('write-round').textContent = `Tour ${Math.min(s.tableRound + 1, s.tableRounds)}/${s.tableRounds}`;
  $('write-progress').textContent = `${s.submittedCount || 0}/${s.players?.length || 0}`;

  const ev = $('write-event');
  if (s.activeEvent) {
    ev.style.display = 'block';
    ev.textContent = s.activeEvent.text + (s.activeEvent.cursedWord ? ` → « ${s.activeEvent.cursedWord} »` : '');
  } else {
    ev.style.display = 'none';
  }

  const secret = $('write-secret');
  const bits = [];
  if (s.mission) bits.push(`Mission secrète : ${s.mission.text}`);
  if (s.persona) bits.push(`Personnage : ${s.persona.text}`);
  if (s.themeHint) bits.push(`Thème : ${s.themeHint.label}`);
  if (bits.length) {
    secret.style.display = 'block';
    secret.textContent = bits.join(' · ');
  } else {
    secret.style.display = 'none';
  }

  if (s.mySubmitted) {
    $('write-panel').style.display = 'none';
    $('write-waiting').style.display = 'block';
    lastWriteKey = `${s.tableRound}|waiting|${s.phaseEndsAt}`;
    return;
  }
  $('write-panel').style.display = 'block';
  $('write-waiting').style.display = 'none';

  const prompt = s.prompt;
  const writeKey = `${s.tableRound}|${prompt?.phraseId || ''}|${s.phaseEndsAt}|${(
    prompt?.previousWords || []
  ).join(' ')}`;
  if (writeKey !== lastWriteKey) {
    clearWordInputs();
    if (prompt?.cursedWord && $('word2')) {
      $('word2').value = prompt.cursedWord;
      $('word2').dataset.cursed = '1';
    }
    lastWriteKey = writeKey;
  }

  if (prompt?.isOpening) {
    $('write-hint').textContent = 'Commence ta phrase — écris exactement deux mots';
    $('write-prev').textContent = '…';
  } else if (prompt?.hidePrevious) {
    $('write-hint').textContent = 'Amnésie — écris deux mots sans voir les précédents';
    $('write-prev').textContent = '??? ???';
  } else if (s.themeHint?.starterWords && (prompt?.previousWords || []).join(' ') === s.themeHint.starterWords.join(' ')) {
    $('write-hint').textContent = `Thème « ${s.themeHint.label} » — continue avec deux mots`;
    $('write-prev').textContent = (prompt?.previousWords || []).join(' ') || '—';
  } else {
    $('write-hint').textContent = 'Continue avec exactement deux mots';
    $('write-prev').textContent = (prompt?.previousWords || []).join(' ') || '—';
  }
}

function renderReveal(s) {
  saveSession(s);
  showScreen('screen-reveal');
  const r = s.reveal;
  if (!r) return;
  $('rev-meta').textContent = `Phrase ${r.phraseIndex + 1}/${r.phraseTotal} · bout ${r.segmentIndex + 1}/${r.segmentTotal}`;
  $('rev-author').textContent = r.currentAuthor
    ? `${r.currentAuthor} a écrit :`
    : `Phrase de ${r.ownerName}`;
  $('rev-words').textContent = (r.currentWords || []).join(' ') || '—';
  $('rev-sofar').innerHTML = (r.shown || [])
    .map(
      (seg) =>
        `<span class="dff-chip" title="${escapeHtml(seg.name)}">${escapeHtml(
          (seg.words || []).join(' ')
        )}</span>`
    )
    .join(' ');
  if (r.iAcked) {
    $('btn-reveal-next').style.display = 'none';
    $('rev-wait').style.display = 'block';
  } else {
    $('btn-reveal-next').style.display = 'block';
    $('rev-wait').style.display = 'none';
  }
}

function renderVote(s) {
  saveSession(s);
  showScreen('screen-vote');
  const phrases = s.phrasesForVote || [];
  const awards = s.awards || [];
  const meReady = s.players?.find((p) => p.id === s.myId)?.voteReady;
  if (!selectedAward || !awards.some((a) => a.id === selectedAward)) {
    const firstMissing = awards.find((a) => !ballot[a.id])?.id;
    selectedAward = firstMissing || awards[0]?.id || null;
  }
  $('vote-phrases').innerHTML = phrases
    .map(
      (ph) =>
        `<div class="dff-phrase-card" data-phrase="${ph.id}">
          <strong>${escapeHtml(ph.ownerName)}</strong>
          <p>${escapeHtml(ph.fullText)}</p>
        </div>`
    )
    .join('');

  if (!$('vote-awards').dataset.ready) {
    $('vote-awards').innerHTML = awards
      .map(
        (a) =>
          `<div style="margin:0.65rem 0;">
            <button type="button" class="btn btn-secondary btn-sm dff-award-pick" data-award="${a.id}">${escapeHtml(a.label)}</button>
            <span class="dff-muted" id="vote-sel-${a.id}">—</span>
          </div>`
      )
      .join('');
    $('vote-awards').dataset.ready = '1';
    $('vote-awards').querySelectorAll('.dff-award-pick').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedAward = btn.dataset.award;
        $('vote-awards')
          .querySelectorAll('.dff-award-pick')
          .forEach((b) => b.classList.toggle('active', b.dataset.award === selectedAward));
        showToast('Choisis une phrase ci-dessous');
      });
    });
  }
  awards.forEach((a) => {
    const sel = $(`vote-sel-${a.id}`);
    const ph = phrases.find((p) => p.id === ballot[a.id]);
    if (sel) sel.textContent = ph?.ownerName || '—';
  });
  $('vote-awards')
    .querySelectorAll('.dff-award-pick')
    .forEach((b) => b.classList.toggle('active', b.dataset.award === selectedAward));

  $('vote-phrases').querySelectorAll('.dff-phrase-card').forEach((card) => {
    card.onclick = () => {
      if (!selectedAward) {
        showToast('Choisis d’abord une récompense');
        return;
      }
      ballot[selectedAward] = card.dataset.phrase;
      const ph = phrases.find((p) => p.id === card.dataset.phrase);
      const label = $(`vote-sel-${selectedAward}`);
      if (label) label.textContent = ph?.ownerName || 'OK';
      $('vote-phrases').querySelectorAll('.dff-phrase-card').forEach((c) => c.classList.remove('selected'));
      card.classList.add('selected');

      const idx = awards.findIndex((a) => a.id === selectedAward);
      const next = awards.slice(idx + 1).find((a) => !ballot[a.id]);
      if (next) {
        selectedAward = next.id;
        $('vote-awards')
          .querySelectorAll('.dff-award-pick')
          .forEach((b) => b.classList.toggle('active', b.dataset.award === selectedAward));
        showToast('Choix validé. Catégorie suivante.');
        return;
      }

      const allChosen = awards.length > 0 && awards.every((a) => Boolean(ballot[a.id]));
      if (allChosen && !meReady) {
        socket.emit('dff-cast-votes', ballot);
      } else {
        showToast('Choix validé.');
      }
    };
  });

  if (meReady) {
    $('btn-vote-submit').style.display = 'none';
    $('vote-wait').style.display = 'block';
    $('vote-wait').textContent = 'Votes enregistrés — en attente…';
  } else {
    $('btn-vote-submit').style.display = awards.some((a) => !ballot[a.id]) ? 'none' : 'block';
    $('vote-wait').style.display = 'none';
  }
}

function renderResults(s) {
  clearSession();
  showScreen('screen-results');
  const r = s.results;
  if (!r) return;
  const phrases = r.phrases || [];
  const byId = Object.fromEntries(phrases.map((p) => [p.id, p]));

  $('results-awards').innerHTML = (s.awards || [])
    .map((a) => {
      const w = r.winners?.[a.id];
      const ph = w ? byId[w.phraseId] : null;
      return `<p><strong>${escapeHtml(a.label)}</strong><br>${
        ph
          ? `${escapeHtml(ph.ownerName)} — « ${escapeHtml(ph.fullText)} » (${w.votes} vote(s))`
          : '—'
      }</p>`;
    })
    .join('');

  $('results-phrases').innerHTML = phrases
    .map(
      (ph) =>
        `<div class="dff-phrase-card"><strong>${escapeHtml(ph.ownerName)}</strong><p>${escapeHtml(
          ph.fullText
        )}</p></div>`
    )
    .join('');

  if (r.missions && Object.keys(r.missions).length) {
    $('results-missions').style.display = 'block';
    $('results-missions-list').innerHTML = s.players
      .map((p) => {
        const m = r.missions[p.id];
        const per = r.personas?.[p.id];
        return `<li><strong>${escapeHtml(p.name)}</strong> — ${
          m ? escapeHtml(m.text) : '—'
        }${per ? ` · ${escapeHtml(per.text)}` : ''}</li>`;
      })
      .join('');
  } else {
    $('results-missions').style.display = 'none';
  }
}

function render(s) {
  state = s;
  if ($('room-nav')) $('room-nav').style.display = s.phase === 'lobby' ? 'none' : 'flex';

  if (s.phase === 'lobby') return renderLobby(s);
  if (s.phase === 'writing') return renderWrite(s);
  if (s.phase === 'reveal') return renderReveal(s);
  if (s.phase === 'vote') return renderVote(s);
  if (s.phase === 'results') return renderResults(s);
}

socket.on('connect', () => {
  setStatus('Connecté', true);
  if (state && state.phase !== 'lobby' && state.phase !== 'results') tryReclaim();
  else if (!state && loadSession()) tryReclaim();
});
socket.on('disconnect', () => setStatus('Déconnecté…', false));
socket.on('error-msg', (msg) => showToast(msg));
socket.on('left-room', () => {
  state = null;
  clearSession();
  showScreen('screen-home');
  if ($('room-nav')) $('room-nav').style.display = 'none';
});
socket.on('room-state', (s) => {
  if (s.gameId && s.gameId !== GAME_ID) return;
  try {
    render(s);
  } catch (err) {
    console.error(err);
    showToast('Erreur d’affichage');
  }
});

function submitWords() {
  const text = `${$('word1')?.value || ''} ${$('word2')?.value || ''}`.trim();
  socket.emit('dff-submit', { text });
  clearWordInputs();
}

$('btn-create')?.addEventListener('click', () => {
  clearSession();
  socket.emit('create-room', { playerName: playerName(), gameId: GAME_ID });
});
$('btn-show-join')?.addEventListener('click', () => {
  $('join-panel').style.display = 'block';
});
$('btn-join')?.addEventListener('click', () => {
  clearSession();
  socket.emit('join-room', {
    code: $('join-code').value.trim().toUpperCase(),
    playerName: playerName(),
    gameId: GAME_ID
  });
});
$('btn-ready')?.addEventListener('click', () => {
  const me = state?.players?.find((p) => p.id === state.myId);
  socket.emit('dff-set-ready', { ready: !me?.ready });
});
$('btn-start')?.addEventListener('click', () => {
  pushConfig();
  socket.emit('dff-start-game');
});
$('cfg-rounds')?.addEventListener('change', pushConfig);
$('cfg-theme')?.addEventListener('change', pushConfig);

['word1', 'word2'].forEach((id) => {
  $(id)?.addEventListener('input', () => {
    socket.emit('dff-sync-draft', {
      text: `${$('word1')?.value || ''} ${$('word2')?.value || ''}`.trim()
    });
  });
});
$('btn-submit')?.addEventListener('click', submitWords);
$('word2')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitWords();
});

$('btn-reveal-next')?.addEventListener('click', () => socket.emit('dff-reveal-continue'));
$('btn-vote-submit')?.addEventListener('click', () => {
  socket.emit('dff-cast-votes', ballot);
});
$('btn-rematch')?.addEventListener('click', () => {
  if (state?.isHost) socket.emit('dff-rematch');
});
$('btn-end-lobby')?.addEventListener('click', () => {
  if (state?.isHost) socket.emit('dff-back-to-lobby');
});
$('btn-salon')?.addEventListener('click', () => {
  if (state?.isHost) socket.emit('dff-back-to-lobby');
});
$('btn-menu')?.addEventListener('click', () => {
  clearSession();
  socket.emit('leave-room');
  location.href = '/';
});
$('btn-copy-code')?.addEventListener('click', () => {
  if (state?.code) navigator.clipboard?.writeText(state.code);
});
$('btn-copy-link')?.addEventListener('click', () => {
  if (state?.code) {
    navigator.clipboard?.writeText(`${location.origin}${GAME_PATH}?room=${state.code}`);
  }
});

if (params.get('room')) {
  if ($('join-panel')) $('join-panel').style.display = 'block';
  if ($('join-code')) $('join-code').value = params.get('room').toUpperCase();
}
