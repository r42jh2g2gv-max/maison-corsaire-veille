// FORGE — Coach Claude : abonnement (copier/coller) ou clé API (intégré).
import { S, esc, $, toast, sheet, confirmBox, contextText, saveProgram, archiveProgram } from './ui.js';
import { kv, recipes, uid } from './db.js';
import { EXERCISES, makeItem } from './data.js';
import { chat, structured, extractJSON, FORMAT_HINT, PROGRAM_SCHEMA, RECIPES_SCHEMA, FOOD_SCHEMA, fileToBase64 } from './claude.js';
import { foodReview, guessMeal } from './nutrition.js';
import { defaultRole } from './train.js';

let history = null, busy = false;

const TASKS = {
  bilan: { label: '📊 Bilan de ma semaine', prompt: 'Fais le bilan de mes 7 derniers jours (entraînement, récupération, nutrition, évolution du corps). Dis-moi ce qui va bien, les 3 points à corriger en priorité et ce que je dois faire la semaine prochaine.' },
  programme: { label: '🏋️ Adapter mon programme', json: 'program', prompt: 'Analyse mes séances récentes (charges, reps, ressenti, notes) et adapte mon programme hybride pour continuer à gagner du muscle, perdre du gras, me tonifier et améliorer endurance, force et cardio. Garde la même structure de jours sauf si une meilleure répartition est justifiée. Garde les noms d’exercices français classiques.' },
  menu: { label: '🍲 Menu Thermomix de la semaine', json: 'recipes', prompt: 'Propose-moi 7 recettes réalisables au Thermomix (style Cookidoo), simples, adaptées à mes cibles caloriques et à ma forte consommation de protéines : 2 petits-déjeuners, 3 plats pour le midi/soir, 2 collations. Donne les macros PAR PORTION et les étapes avec réglages Thermomix (temps / température / vitesse).' },
  repas: { label: '🍽 Estimer un repas', json: 'food', ask: 'Décris ton repas (aliments, quantités approximatives)…', prompt: 'Estime les calories et macros de ce repas, aliment par aliment, avec des quantités réalistes :' },
  libre: { label: '💬 Question libre', ask: 'Ta question pour ton coach…', prompt: '' },
};

export async function renderCoach(view) {
  if (!history) history = (await kv.get('chat')) || [];
  const hasKey = !!S.settings.apiKey;
  view.innerHTML = `
  <section class="card">
    <h2>Coach Claude</h2>
    <p class="small">Claude connaît ton profil, ton programme, tes séances, tes mesures et ton journal alimentaire. Il peut <b>adapter ton programme</b>, faire ton <b>bilan</b>, créer un <b>menu Thermomix</b> ou <b>estimer un repas</b>.</p>
    <div class="seg sm"><button class="${!hasKey || S.coachMode === 'abo' ? 'on' : ''}" data-act="cmode" data-m="abo">Mon abonnement Claude</button><button class="${hasKey && S.coachMode !== 'abo' ? 'on' : ''}" data-act="cmode" data-m="api">Coach intégré (API)</button></div>
  </section>
  <div id="cbody"></div>`;
  if (!hasKey || S.coachMode === 'abo') aboMode($('#cbody', view)); else apiMode($('#cbody', view));
}

// ————— Voie 1 : abonnement claude.ai —————
function aboMode(el) {
  el.innerHTML = `
  <section class="card">
    <h3>1 · Choisis une demande</h3>
    <p class="muted small">FORGE prépare un message complet (toutes tes données) et le copie. Tu le colles dans l’app Claude : c’est inclus dans ton abonnement.</p>
    <div class="tasks">${Object.entries(TASKS).map(([k, t]) => `<button class="btn ghost block" data-act="abo-task" data-k="${k}">${t.label}</button>`).join('')}</div>
  </section>
  <section class="card">
    <h3>2 · Recolle la réponse de Claude</h3>
    <p class="muted small">Pour un programme, un menu ou un repas, Claude répond avec un bloc JSON : colle toute sa réponse ici, FORGE l’importe.</p>
    <textarea id="paste" rows="5" placeholder="Colle ici la réponse complète de Claude…"></textarea>
    <button class="btn block" data-act="abo-import">Importer dans FORGE</button>
  </section>
  ${!S.settings.apiKey ? `<section class="card muted small"><b>Envie que le coach réponde directement dans l’app ?</b> Il faut une clé API Anthropic (console.anthropic.com), facturée à l’usage, en plus de l’abonnement. À renseigner dans Profil → Claude.</section>` : ''}`;
}

async function buildPrompt(k, extra = '') {
  const t = TASKS[k];
  const ctx = await contextText();
  return `Tu es mon coach sportif (entraînement hybride force/hypertrophie/endurance/cardio) et mon diététicien. Voici mes données exportées depuis mon app FORGE :\n\n${ctx}\n\nDEMANDE : ${t.prompt}${extra ? '\n' + extra : ''}${t.json ? '\n\n' + FORMAT_HINT[t.json] : ''}`;
}

async function copyAndOpen(text) {
  try { await navigator.clipboard.writeText(text); toast('Message copié ✓ Colle-le dans Claude'); }
  catch (e) {
    const w = sheet(`<h3>Copie ce message</h3><textarea rows="10" readonly>${esc(text)}</textarea>`);
    const ta = $('textarea', w); ta.focus(); ta.select();
    return;
  }
  setTimeout(() => window.open('https://claude.ai/new', '_blank', 'noopener'), 400);
}

// ————— Voie 2 : API —————
function apiMode(el) {
  el.innerHTML = `
  <div class="tasks row gap wrap">${Object.entries(TASKS).filter(([k]) => k !== 'libre').map(([k, t]) => `<button class="chip" data-act="api-task" data-k="${k}">${t.label}</button>`).join('')}
    <label class="chip">📷 Photo de repas<input type="file" accept="image/*" capture="environment" data-act="meal-photo" hidden></label></div>
  <section class="chat" id="chat">${history.length ? history.map(m => bubble(m.role, m.content)).join('') : `<div class="bubble assistant">Salut ! Je suis ton coach. Pose-moi une question sur ton entraînement, ta nutrition ou ta récupération 💪</div>`}</section>
  <form class="chat-in" data-act="chat-send"><textarea id="msg" rows="1" placeholder="Écris à ton coach…"></textarea><button class="btn" ${busy ? 'disabled' : ''}>Envoyer</button></form>
  ${history.length ? '<button class="btn ghost sm" data-act="chat-clear">Effacer la conversation</button>' : ''}`;
  const c = $('#chat'); c.scrollTop = c.scrollHeight;
}

function md(t) {
  // mini-markdown : gras, listes, titres, sauts de ligne
  return esc(t).replace(/^### (.*)$/gm, '<b>$1</b>').replace(/^## (.*)$/gm, '<b>$1</b>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^[-•] (.*)$/gm, '• $1').replace(/\n/g, '<br>');
}
const bubble = (role, text) => `<div class="bubble ${role}">${role === 'assistant' ? md(text) : esc(text)}</div>`;

async function send(text) {
  if (busy || !text.trim()) return;
  busy = true;
  history.push({ role: 'user', content: text });
  const chatEl = $('#chat');
  chatEl.insertAdjacentHTML('beforeend', bubble('user', text) + `<div class="bubble assistant typing" id="live">…</div>`);
  chatEl.scrollTop = chatEl.scrollHeight;
  let acc = '';
  try {
    const ctx = await contextText();
    const reply = await chat(history.slice(-20), ctx, (d) => { acc += d; const l = $('#live'); if (l) { l.innerHTML = md(acc); l.classList.remove('typing'); chatEl.scrollTop = chatEl.scrollHeight; } });
    history.push({ role: 'assistant', content: reply });
    await kv.set('chat', history.slice(-40));
  } catch (e) {
    history.pop();
    const l = $('#live'); if (l) { l.textContent = '⚠️ ' + errText(e); l.classList.add('err'); }
  } finally {
    const l = $('#live'); if (l) l.removeAttribute('id');
    busy = false;
  }
}

function errText(e) {
  const s = e?.status;
  if (s === 401) return 'Clé API invalide. Vérifie-la dans Profil → Claude.';
  if (s === 429) return 'Trop de requêtes, réessaie dans une minute.';
  if (s === 529 || s >= 500) return 'Claude est surchargé, réessaie dans un instant.';
  if (e?.name === 'TypeError' || /fetch|network/i.test(e?.message)) return 'Pas de connexion internet.';
  return e?.message || 'Erreur inconnue';
}

// ————— Imports (communs aux deux voies) —————
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
async function findOrCreateEx(name, role) {
  const all = [...EXERCISES, ...S.custom];
  const n = norm(name);
  let ex = all.find(e => norm(e.name) === n) || all.find(e => norm(e.name).includes(n) || n.includes(norm(e.name)));
  if (ex) return ex;
  ex = { id: uid('x'), name, muscle: role === 'cardio' ? 'Cardio' : role === 'hiit' ? 'HIIT' : role === 'core' ? 'Abdos' : 'Corps entier', eq: 'smp', unit: role === 'cardio' ? 'cardio' : role === 'core' ? 'pdc' : 'kg', kind: role === 'iso' ? 'iso' : role, inc: 2.5, met: role === 'cardio' ? 7 : 5, custom: true };
  S.custom.push(ex); await kv.set('customExercises', S.custom);
  return ex;
}

// Accepte les variantes de format que Claude peut renvoyer (clés françaises, reps « 8-12 », repos « 1:30 »…)
const pickKey = (o, keys) => { if (!o || typeof o !== 'object') return undefined; for (const k of keys) if (o[k] != null && o[k] !== '') return o[k]; const low = Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''), v])); for (const k of keys) { const v = low[k.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')]; if (v != null && v !== '') return v; } return undefined; };
const toNum = (v) => { if (v == null) return undefined; if (typeof v === 'number') return v; const m = String(v).replace(',', '.').match(/\d+(\.\d+)?/); return m ? +m[0] : undefined; };
const toSecs = (v) => {
  if (v == null) return undefined; if (typeof v === 'number') return v;
  const s = String(v).toLowerCase().replace(',', '.');
  const mmss = s.match(/(\d+)\s*[:']\s*(\d{1,2})/); if (mmss) return +mmss[1] * 60 + +mmss[2];
  const n = toNum(s); if (n == null) return undefined;
  return /min/.test(s) && !/sec|\bs\b/.test(s) ? n * 60 : n;
};
const ROLES = { force: 'force', strength: 'force', hyper: 'hyper', hypertrophie: 'hyper', muscle: 'hyper', iso: 'iso', isolation: 'iso', core: 'core', gainage: 'core', abdos: 'core', cardio: 'cardio', endurance: 'cardio', hiit: 'hiit', fractionne: 'hiit', interval: 'hiit', intervalles: 'hiit' };
function normalizeProgram(data) {
  const root = Array.isArray(data) ? { days: data } : (pickKey(data, ['programme', 'program']) && typeof pickKey(data, ['programme', 'program']) === 'object' && !Array.isArray(pickKey(data, ['programme', 'program'])) ? { ...data, ...pickKey(data, ['programme', 'program']) } : data);
  let days = pickKey(root, ['days', 'jours', 'seances', 'séances', 'sessions', 'workouts', 'programme', 'program', 'semaine', 'week']);
  if (days && !Array.isArray(days) && typeof days === 'object') days = Object.entries(days).map(([k, v]) => (Array.isArray(v) ? { name: k, items: v } : { name: k, ...v }));
  if (!Array.isArray(days)) return null;
  const out = {
    name: pickKey(root, ['name', 'nom', 'titre', 'title']) || 'Programme Claude',
    explanation: pickKey(root, ['explanation', 'explication', 'description', 'resume', 'résumé', 'notes']) || '',
    days: days.map((d, i) => {
      let items = pickKey(d, ['items', 'exercises', 'exercices', 'exercice', 'exos', 'mouvements', 'blocks', 'blocs']);
      if (!Array.isArray(items)) items = [];
      const dn = pickKey(d, ['name', 'nom', 'titre', 'title', 'jour', 'day', 'seance', 'séance']);
      return {
        name: typeof dn === 'string' ? dn : `J${i + 1}${dn ? ' · ' + dn : ''}`,
        focus: pickKey(d, ['focus', 'objectif', 'type', 'theme', 'thème']) || '',
        items: items.map(it => {
          if (typeof it === 'string') return { exercise: it, role: 'hyper', sets: 3, repMin: 8, repMax: 12, rest: 90 };
          const name = pickKey(it, ['exercise', 'exercice', 'name', 'nom', 'mouvement', 'titre', 'title']);
          const reps = pickKey(it, ['reps', 'repetitions', 'répétitions', 'rep', 'repetition']);
          let repMin = toNum(pickKey(it, ['repMin', 'reps_min', 'repsMin', 'min_reps'])), repMax = toNum(pickKey(it, ['repMax', 'reps_max', 'repsMax', 'max_reps']));
          if (reps != null && repMin == null) { const m = String(reps).match(/(\d+)\s*(?:-|–|à|a|to)\s*(\d+)/); if (m) { repMin = +m[1]; repMax = +m[2]; } else { repMin = repMax = toNum(reps); } }
          const rawRole = String(pickKey(it, ['role', 'rôle', 'type', 'categorie', 'catégorie']) || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
          let role = ROLES[rawRole] || Object.entries(ROLES).find(([k]) => rawRole.includes(k))?.[1];
          const minutes = toNum(pickKey(it, ['minutes', 'duree', 'durée', 'duration', 'temps']));
          const rounds = toNum(pickKey(it, ['rounds', 'tours', 'series_hiit']));
          const secs = toSecs(pickKey(it, ['secs', 'secondes', 'seconds', 'hold', 'tenue']));
          if (!role) role = rounds ? 'hiit' : (minutes && !repMin) ? 'cardio' : secs && !repMin ? 'core' : (repMax && repMax <= 6 ? 'force' : repMin >= 12 ? 'iso' : 'hyper');
          return {
            exercise: typeof name === 'string' ? name : 'Exercice',
            role,
            sets: toNum(pickKey(it, ['sets', 'series', 'séries', 'serie', 'série'])),
            repMin, repMax,
            rest: toSecs(pickKey(it, ['rest', 'repos', 'recup', 'récup', 'recuperation', 'récupération', 'rest_seconds', 'restSec'])),
            secs, minutes: minutes != null ? Math.round(minutes) : undefined, rounds,
            work: toSecs(pickKey(it, ['work', 'effort', 'travail'])), restWork: toSecs(pickKey(it, ['restWork', 'recup_effort', 'repos_effort', 'off'])),
          };
        }),
      };
    }).filter(d => d.items.length),
  };
  return out.days.length ? out : null;
}

async function importProgram(data) {
  if (!data?.days?.length) throw new Error('Aucun jour dans le programme');
  const w = sheet(`<h3>${esc(data.name || 'Programme proposé')}</h3>${data.explanation ? `<p class="small">${esc(data.explanation)}</p>` : ''}
    ${data.days.map(d => `<div class="hist-ex"><b>${esc(d.name)}</b><span>${d.items.map(i => esc(i.exercise)).join(' · ')}</span></div>`).join('')}
    <div class="row gap"><button class="btn ghost grow" data-close>Annuler</button><button class="btn grow" id="apply">Appliquer ce programme</button></div>`);
  $('#apply', w).onclick = async () => {
   try {
    const days = [];
    for (const [i, d] of data.days.entries()) {
      const items = [];
      for (const it of d.items || []) {
        const role = it.role || 'hyper';
        if (role === 'hiit' && !it.restWork && it.rest) it.restWork = it.rest;
        const ex = await findOrCreateEx(String(it.exercise || 'Exercice'), role);
        const base = makeItem(ex, role);
        const keys = role === 'cardio' ? ['minutes'] : role === 'hiit' ? ['rounds', 'work', 'restWork'] : it.secs && role === 'core' ? ['sets', 'secs', 'rest'] : ['sets', 'repMin', 'repMax', 'rest'];
        if (role === 'core' && it.secs) { delete base.repMin; delete base.repMax; }
        for (const k of keys) if (it[k] != null && it[k] !== 0) base[k] = it[k];
        items.push(base);
      }
      const wdm = String(d.name || '').toLowerCase().match(/lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche/);
      days.push({ id: uid('d' + i), name: d.name, focus: d.focus || '', items, weekday: wdm ? ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].indexOf(wdm[0]) : null });
    }
    const keepStart = S.program?.startDate;
    await archiveProgram();
    S.program = { id: uid('p'), name: data.name || 'Programme Claude', created: new Date().toISOString(), startDate: keepStart || new Date().toISOString().slice(0, 10), weeks: 12, days, source: 'claude' };
    await saveProgram(); w.close(); toast('Programme mis à jour ✓ (l’ancien est dans Mes programmes)'); location.hash = '#/entrainement';
   } catch (e) { console.error(e); toast('Import impossible : ' + e.message + '. Renvoie-moi la réponse de Claude.', 6000); }
  };
}

async function importRecipes(data) {
  const list = data?.recipes || [];
  if (!list.length) throw new Error('Aucune recette trouvée');
  for (const r of list) await recipes.put({ id: uid('r'), name: r.name, portions: r.portions || 1, kcal: Math.round(r.kcal), protein: Math.round(r.protein), carbs: Math.round(r.carbs), fat: Math.round(r.fat), ingredients: r.ingredients || [], steps: r.steps || [], meal: r.meal, source: 'claude', created: new Date().toISOString() });
  toast(`${list.length} recette(s) ajoutée(s) dans Nutrition → Recettes`);
}

async function importFood(data) {
  const items = data?.items || [];
  if (!items.length) throw new Error('Aucun aliment trouvé');
  foodReview(items, data.comment, guessMeal(), null, new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10));
}

function importAny(data) {
  if (data.recipes || data.recettes) return importRecipes({ recipes: data.recipes || data.recettes });
  const prog = normalizeProgram(data);
  if (prog) return importProgram(prog);
  if (data.items) return importFood(data);
  throw new Error('Format non reconnu');
}

async function runApiTask(k, extra = '', images = []) {
  const t = TASKS[k];
  const schema = { program: PROGRAM_SCHEMA, recipes: RECIPES_SCHEMA, food: FOOD_SCHEMA }[t.json];
  const w = sheet(`<h3>${t.label}</h3><div class="loader"></div><p class="muted center">Claude réfléchit… (jusqu’à une minute)</p>`);
  try {
    const ctx = await contextText();
    if (!schema) {
      w.close();
      $('#msg').value = t.prompt + (extra ? '\n' + extra : '');
      return send($('#msg').value).then(() => { $('#msg').value = ''; });
    }
    const data = await structured(t.prompt + (extra ? '\n' + extra : ''), schema, ctx, { images, effort: k === 'programme' ? 'high' : 'medium' });
    w.close();
    await importAny(data);
  } catch (e) { w.close(); toast('⚠️ ' + errText(e), 5000); }
}

function ask(k, then) {
  const t = TASKS[k];
  if (!t.ask) return then('');
  const w = sheet(`<h3>${t.label}</h3><textarea id="askv" rows="4" placeholder="${esc(t.ask)}"></textarea><button class="btn block" id="askgo">Continuer</button>`);
  $('#askgo', w).onclick = () => { const v = $('#askv', w).value.trim(); if (!v) return; w.close(); then(v); };
  setTimeout(() => $('#askv', w)?.focus(), 50);
}

export async function onCoachAction(act, el, rerender) {
  if (act === 'cmode') {
    if (el.dataset.m === 'api' && !S.settings.apiKey) { toast('Ajoute d’abord ta clé API dans Profil → Claude'); location.hash = '#/profil'; return; }
    S.coachMode = el.dataset.m; return rerender();
  }
  if (act === 'abo-task') { const k = el.dataset.k; return ask(k, async (v) => copyAndOpen(await buildPrompt(k, v))); }
  if (act === 'abo-import') {
    const txt = $('#paste').value; if (!txt.trim()) return toast('Colle d’abord la réponse de Claude');
    try { await importAny(extractJSON(txt)); $('#paste').value = ''; } catch (e) { toast('Import impossible : ' + e.message + '. Vérifie que la réponse contient le bloc JSON.', 5000); }
  }
  if (act === 'api-task') { const k = el.dataset.k; return ask(k, (v) => runApiTask(k, v)); }
  if (act === 'chat-clear') { if (await confirmBox('Effacer la conversation ?', 'Effacer')) { history = []; await kv.set('chat', []); rerender(); } }
}

export async function onCoachChange(act, el) {
  if (act === 'meal-photo' && el.files[0]) {
    const img = await fileToBase64(el.files[0]);
    runApiTask('repas', 'Le repas est sur la photo jointe. Identifie chaque aliment et estime les portions visibles.', [img]);
  }
}

export async function onCoachSubmit(form) {
  const t = $('#msg'); const v = t.value; t.value = '';
  await send(v);
}
