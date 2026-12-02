'use strict';

const MISSIONS = [
  { id: 'animal', text: 'Introduis un animal dans la phrase.' },
  { id: 'amour', text: 'Fais déraper la phrase vers une histoire d’amour.' },
  { id: 'celeb', text: 'Introduis une personnalité célèbre.' },
  { id: 'joueur', text: 'Fais référence à un autre joueur.' },
  { id: 'aliment', text: 'Introduis un aliment.' },
  { id: 'crime', text: 'Transforme la phrase en scène de crime.' },
  { id: 'soutenu', text: 'Place un mot particulièrement soutenu.' },
  { id: 'degout', text: 'Introduis quelque chose de complètement dégoûtant.' },
  { id: 'drama', text: 'Fais prendre une tournure dramatique à la phrase.' },
  { id: 'inutile', text: 'Introduis un objet totalement inutile.' }
];

const PERSONAS = [
  { id: 'avocat', text: 'Tu es un avocat grandiloquent.' },
  { id: 'enfant', text: 'Tu es un enfant de 5 ans.' },
  { id: 'aristocrate', text: 'Tu es un aristocrate snob.' },
  { id: 'complotiste', text: 'Tu es un complotiste convaincu.' },
  { id: 'pirate', text: 'Tu es un pirate des mers.' },
  { id: 'romantique', text: 'Tu es un grand romantique.' },
  { id: 'prof', text: 'Tu es un prof un peu perdu.' },
  { id: 'influenceur', text: 'Tu es un influenceur toxique.' }
];

const THEMES = [
  { id: 'mariage', label: 'Mariage', starters: ['Le mariage', 'La mariée', 'Les alliances'] },
  { id: 'embauche', label: 'Entretien d’embauche', starters: ['Bonjour monsieur', 'Le candidat', 'Votre CV'] },
  { id: 'hopital', label: 'Hôpital', starters: ['L’hôpital accueille', 'Le médecin', 'Aux urgences'] },
  { id: 'enterrement', label: 'Enterrement', starters: ['L’enterrement commence', 'Le cercueil', 'Chère assemblée'] },
  { id: 'vacances', label: 'Vacances', starters: ['En vacances', 'La plage', 'Notre valise'] },
  { id: 'repas', label: 'Repas de famille', starters: ['Au repas', 'Tonton Jacques', 'La table'] }
];

const EVENTS = [
  { id: 'panique', text: 'Panique à bord : seulement 5 secondes !', writeSec: 5 },
  { id: 'amnesie', text: 'Amnésie : écris deux mots sans voir les précédents.', hidePrev: true },
  { id: 'saboteur', text: 'Le saboteur : fais volontairement dérailler la phrase.', forceRole: 'saboteur' },
  { id: 'romantique', text: 'Le romantique : donne une tournure romantique.', forceRole: 'romantique' },
  { id: 'menteur', text: 'Le menteur : introduis quelque chose d’impossible.', forceRole: 'menteur' },
  { id: 'maudit', text: 'Le mot maudit : un de tes mots est imposé.', cursedWord: true },
  { id: 'poete', text: 'Le poète : tes deux mots doivent rimer.', forceRole: 'poete' },
  { id: 'demi_tour', text: 'Demi-tour : le sens de circulation s’inverse.', reverse: true },
  { id: 'melange', text: 'Le grand mélange : phrases redistribuées au hasard.', shuffle: true }
];

const CURSED_WORDS = [
  'courgette',
  'trombone',
  'kangourou',
  'mayonnaise',
  'parapluie',
  'ciment',
  'yaourt',
  'ascenseur',
  'flamant',
  'brouillard'
];

const AWARDS = [
  { id: 'drole', label: '🏆 La phrase la plus drôle' },
  { id: 'coherente', label: '🧠 La phrase étonnamment cohérente' },
  { id: 'catastro', label: '💀 La phrase la plus catastrophique' },
  { id: 'retournement', label: '🤨 Le meilleur retournement' },
  { id: 'saboteur', label: '😈 Le meilleur saboteur' },
  { id: 'mission', label: '🎭 La meilleure mission secrète' }
];

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pickMission(used = []) {
  const pool = MISSIONS.filter((m) => !used.includes(m.id));
  const list = pool.length ? pool : MISSIONS;
  return list[Math.floor(Math.random() * list.length)];
}

function pickPersona(used = []) {
  const pool = PERSONAS.filter((p) => !used.includes(p.id));
  const list = pool.length ? pool : PERSONAS;
  return list[Math.floor(Math.random() * list.length)];
}

function pickEvent() {
  return EVENTS[Math.floor(Math.random() * EVENTS.length)];
}

function pickCursedWord() {
  return CURSED_WORDS[Math.floor(Math.random() * CURSED_WORDS.length)];
}

function getTheme(id) {
  return THEMES.find((t) => t.id === id) || THEMES[0];
}

module.exports = {
  MISSIONS,
  PERSONAS,
  THEMES,
  EVENTS,
  AWARDS,
  shuffle,
  pickMission,
  pickPersona,
  pickEvent,
  pickCursedWord,
  getTheme
};
