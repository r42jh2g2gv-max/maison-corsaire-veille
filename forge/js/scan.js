// FORGE — scan corporel : photos face / profil / dos → estimation du % de masse grasse par Claude,
// masse maigre, silhouette, points forts et priorités. Historique pour suivre l'évolution.
import { S, esc, $, $$, toast, sheet, today, num, fmtDate, navyBF } from './ui.js';
import { photos, body, kv, uid } from './db.js';
import { structured, extractJSON, fileToBase64 } from './claude.js';

const POSES = [['face', 'Face', true], ['profil', 'Profil', true], ['dos', 'Dos', false]];

const SCAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['bf', 'bf_min', 'bf_max', 'silhouette', 'points_forts', 'priorites', 'conseil', 'confiance'],
  properties: {
    bf: { type: 'number' }, bf_min: { type: 'number' }, bf_max: { type: 'number' },
    silhouette: { type: 'string' },
    points_forts: { type: 'array', items: { type: 'string' } },
    priorites: { type: 'array', items: { type: 'string' } },
    conseil: { type: 'string' },
    confiance: { type: 'string', enum: ['faible', 'moyenne', 'bonne'] },
  },
};

export const getScans = async () => ((await kv.get('scans')) || []).sort((a, b) => b.date.localeCompare(a.date) || (b.at || 0) - (a.at || 0));

async function latestBody() {
  const all = (await body.all()).sort((a, b) => a.date.localeCompare(b.date));
  return all[all.length - 1] || {};
}

function scanPrompt(p, b) {
  const g = p.sex === 'f' ? 'une femme' : 'un homme';
  const mes = [b.waist && `tour de taille ${b.waist} cm`, b.neck && `tour de cou ${b.neck} cm`, b.hip && `tour de hanches ${b.hip} cm`].filter(Boolean).join(', ');
  return `Tu es expert en composition corporelle et en préparation physique. Analyse ces photos de progression (face, profil, éventuellement dos) d’${g} de ${p.age || '?'} ans, ${p.height || '?'} cm, ${b.weight || p.weight || '?'} kg${mes ? ', ' + mes : ''}.
Estime le pourcentage de masse grasse (valeur la plus probable + fourchette réaliste), en t’appuyant sur la définition musculaire visible, la répartition des graisses (ventre, hanches, dos), la vascularisation et les mesures fournies.
Décris la silhouette en une phrase, donne 2 à 3 points forts musculaires visibles et 2 à 3 priorités (muscles à développer ou zones de gras à réduire), puis un conseil concret pour les 4 prochaines semaines.
Si les photos ne permettent pas une bonne estimation (vêtements amples, contre-jour, cadrage), mets la confiance à « faible » et dis-le dans le conseil.`;
}

// ————— Carte dans Progrès → Corps —————
export async function scanCard() {
  const sc = await getScans();
  const last = sc[0], prev = sc[1];
  if (!last) return `<section class="card scancard"><div class="row between"><h3>🧍 Scan corporel IA</h3></div>
    <p class="small muted">2 photos (face + profil) → ton % de masse grasse estimé, ta masse maigre, tes points forts et tes priorités. Refais-le toutes les 3–4 semaines pour suivre ta transformation.</p>
    <button class="btn block big" data-act="scan-new">📸 Faire mon premier scan</button></section>`;
  const d = prev ? last.bf - prev.bf : null;
  return `<section class="card scancard"><div class="row between"><h3>🧍 Scan corporel IA</h3><span class="muted small">${fmtDate(last.date, { day: 'numeric', month: 'short' })}</span></div>
    <button class="scanlast" data-act="scan-open" data-id="${last.id}">
      <div class="bfbig"><b>${num(last.bf)}<small>%</small></b><span>masse grasse</span></div>
      <div class="scanmini"><span><b>${num(last.lean)} kg</b> maigre</span><span><b>${num(last.fat)} kg</b> gras</span>${d != null ? `<span class="${d <= 0 ? 'good' : 'bad'}"><b>${d <= 0 ? '↘' : '↗'} ${num(Math.abs(d))} pt</b> vs scan précédent</span>` : ''}</div>
    </button>
    <div class="row gap"><button class="btn grow" data-act="scan-new">📸 Nouveau scan</button>${sc.length > 1 ? '<button class="btn ghost grow" data-act="scan-hist">Historique</button>' : ''}</div></section>`;
}

// ————— Nouveau scan —————
export function scanSheet(rerender) {
  const files = {};
  const hasKey = !!S.settings.apiKey;
  const w = sheet(`<h3>📸 Scan corporel</h3>
    <details class="tips"><summary>Conseils pour un scan fiable</summary><ul class="small">
      <li>Le matin, à jeun, même endroit et même lumière à chaque fois (face à une fenêtre).</li>
      <li>Torse nu ou brassière, short près du corps. Pas de vêtements amples.</li>
      <li>Téléphone à hauteur de poitrine, à ~2 m, tout le corps visible. Utilise le retardateur ou un miroir.</li>
      <li>Position naturelle, bras légèrement écartés, sans contracter.</li></ul></details>
    <div class="poses">${POSES.map(([k, l, req]) => `<label class="pose" data-p="${k}"><input type="file" accept="image/*" hidden data-pose="${k}"><span class="ph-empty">${k === 'face' ? '🧍' : k === 'profil' ? '🚶' : '🔙'}</span><b>${l}</b><small>${req ? 'obligatoire' : 'optionnel'}</small></label>`).join('')}</div>
    <button class="btn block big" id="sgo" disabled>${hasKey ? '🔍 Analyser avec Claude' : '📤 Envoyer à Claude'}</button>
    ${hasKey ? '' : `<p class="small muted">Sans clé API : les photos partent dans ton app Claude (abonnement) avec la consigne, puis tu recolles sa réponse ici.</p>
      <textarea id="spaste" rows="3" placeholder="Colle ici la réponse de Claude…"></textarea><button class="btn ghost block" id="simp">Importer la réponse</button>`}
    <p class="small muted">Les photos restent sur ton téléphone ; elles ne sont envoyées à Claude que pour l’analyse.</p>`, { onClose: rerender });
  w.addEventListener('change', (e) => {
    const k = e.target.dataset.pose; if (!k || !e.target.files[0]) return;
    files[k] = e.target.files[0];
    const box = w.querySelector(`.pose[data-p="${k}"]`);
    box.style.backgroundImage = `url(${URL.createObjectURL(files[k])})`; box.classList.add('has');
    $('#sgo', w).disabled = !(files.face && files.profil);
  });
  const imgs = async () => Promise.all(POSES.filter(([k]) => files[k]).map(([k]) => fileToBase64(files[k], 1400).then(i => ({ ...i, pose: k }))));
  $('#sgo', w).onclick = async () => {
    const p = S.profile || {}, b = await latestBody();
    const list = await imgs();
    if (hasKey) {
      const btn = $('#sgo', w); btn.disabled = true; btn.textContent = 'Analyse en cours… (≈ 30 s)';
      try {
        const r = await structured(scanPrompt(p, b) + `\nPhotos dans l’ordre : ${list.map(i => i.pose).join(', ')}.`, SCAN_SCHEMA, '', { images: list, effort: 'medium' });
        const scan = await saveScan(r, list);
        w.close(); setTimeout(() => showScan(scan, rerender), 260);
      } catch (e) { btn.disabled = false; btn.textContent = '🔍 Analyser avec Claude'; toast('⚠️ ' + (e.status === 401 ? 'Clé API invalide' : e.message), 5000); }
      return;
    }
    // via l'app Claude (abonnement)
    const text = scanPrompt(p, b) + `\n\nRéponds avec un bloc \`\`\`json contenant : {"bf": 18, "bf_min": 16, "bf_max": 20, "silhouette": "...", "points_forts": ["..."], "priorites": ["..."], "conseil": "...", "confiance": "faible|moyenne|bonne"}.`;
    const fl = list.map(i => new File([Uint8Array.from(atob(i.data), c => c.charCodeAt(0))], `scan-${i.pose}.jpg`, { type: 'image/jpeg' }));
    w._pending = list;
    try { await navigator.clipboard.writeText(text); } catch (e) { }
    try { if (navigator.canShare?.({ files: fl })) { await navigator.share({ files: fl, text }); return; } } catch (e) { if (e.name === 'AbortError') return; }
    toast('Consigne copiée : dans Claude, joins les photos et colle le texte', 5000);
    setTimeout(() => window.open('https://claude.ai/new', '_blank', 'noopener'), 600);
  };
  const imp = $('#simp', w);
  if (imp) imp.onclick = async () => {
    try {
      const r = extractJSON($('#spaste', w).value);
      if (!(+r.bf > 2 && +r.bf < 70)) throw new Error('pourcentage absent');
      const scan = await saveScan(r, w._pending || await imgs());
      w.close(); setTimeout(() => showScan(scan, rerender), 260);
    } catch (e) { toast('Réponse illisible : vérifie qu’elle contient le bloc JSON', 4000); }
  };
}

async function saveScan(r, list) {
  const p = S.profile || {}, b = await latestBody();
  const weight = +b.weight || +p.weight || 0;
  const bf = Math.round(+r.bf * 10) / 10;
  const fat = Math.round(weight * bf / 100 * 10) / 10, lean = Math.round((weight - fat) * 10) / 10;
  const bmi = p.height ? Math.round(weight / ((p.height / 100) ** 2) * 10) / 10 : null;
  const id = uid('sc'), date = today();
  const photoIds = [];
  for (const i of list || []) {
    const blob = await (await fetch(`data:${i.type};base64,${i.data}`)).blob();
    const pid = uid('ph'); photoIds.push(pid);
    await photos.put({ id: pid, date, pose: i.pose, blob, scanId: id });
  }
  const scan = { id, date, at: Date.now(), weight, bf, bf_min: +r.bf_min || null, bf_max: +r.bf_max || null, fat, lean, bmi, navy: navyBF(p.sex, p.height, b.neck, b.waist, b.hip),
    silhouette: r.silhouette || '', forts: r.points_forts || [], priorites: r.priorites || [], conseil: r.conseil || '', confiance: r.confiance || 'moyenne', photoIds };
  const all = (await kv.get('scans')) || []; all.push(scan); await kv.set('scans', all);
  // la mesure du jour reprend le % du scan (sauf si une valeur de balance a été saisie)
  const bb = await body.all(), same = bb.find(x => x.date === date);
  const e = { ...(same || { id: uid('b'), date, weight }), bfScan: bf };
  if (!e.bfManual) { e.bf = bf; e.lean = lean; }
  if (!e.weight) e.weight = weight;
  await body.put(e);
  if (S.profile && !e.bfManual) { S.profile.bodyfat = bf; await kv.set('profile', S.profile); }
  return scan;
}

export async function showScan(scan, rerender) {
  const sc = await getScans();
  const prev = sc.find(x => x.id !== scan.id && (x.date < scan.date || (x.date === scan.date && (x.at || 0) < (scan.at || 0))));
  const ph = (await Promise.all((scan.photoIds || []).map(id => photos.get(id)))).filter(Boolean);
  const urls = ph.map(x => ({ pose: x.pose, url: URL.createObjectURL(x.blob) }));
  const d = prev ? scan.bf - prev.bf : null;
  const w = sheet(`<h3>🧍 Scan du ${fmtDate(scan.date, { day: 'numeric', month: 'long', year: 'numeric' })}</h3>
    <div class="scanres">
      <div class="bfbig xl"><b>${num(scan.bf)}<small>%</small></b><span>masse grasse${scan.bf_min ? ` · fourchette ${num(scan.bf_min)}–${num(scan.bf_max)} %` : ''}</span></div>
      <div class="stats3"><div><b>${num(scan.lean)} kg</b><small>masse maigre</small></div><div><b>${num(scan.fat)} kg</b><small>masse grasse</small></div><div><b>${scan.bmi ? num(scan.bmi) : '—'}</b><small>IMC</small></div></div>
      ${d != null ? `<p class="small center ${d <= 0 ? 'good' : 'bad'}"><b>${d <= 0 ? '↘' : '↗'} ${num(Math.abs(d))} point${Math.abs(d) >= 2 ? 's' : ''}</b> depuis le scan du ${fmtDate(prev.date, { day: 'numeric', month: 'short' })} (${num(prev.lean)} → ${num(scan.lean)} kg de masse maigre)</p>` : ''}
    </div>
    ${urls.length ? `<div class="scanph">${urls.map(u => `<figure><img src="${u.url}" alt="${u.pose}"><figcaption>${u.pose}</figcaption></figure>`).join('')}</div>` : ''}
    ${scan.silhouette ? `<p><b>Silhouette :</b> ${esc(scan.silhouette)}</p>` : ''}
    ${scan.forts.length ? `<div class="tech"><div><b>💪 Points forts</b><p>${scan.forts.map(esc).join(' · ')}</p></div><div><b>🎯 Priorités</b><p>${scan.priorites.map(esc).join(' · ')}</p></div><div><b>📅 Les 4 prochaines semaines</b><p>${esc(scan.conseil)}</p></div></div>` : ''}
    <p class="small muted">Estimation visuelle (±3 à 4 points), confiance ${scan.confiance}.${scan.navy ? ` Méthode US Navy avec tes mesures : ${num(scan.navy)} %.` : ''} Ce qui compte, c’est la tendance d’un scan à l’autre, dans les mêmes conditions.</p>
    <button class="btn ghost danger block" id="sdel">Supprimer ce scan</button>`, { onClose: rerender });
  $('#sdel', w).onclick = async () => {
    const all = ((await kv.get('scans')) || []).filter(x => x.id !== scan.id); await kv.set('scans', all);
    for (const id of scan.photoIds || []) await photos.del(id);
    toast('Scan supprimé'); w.close();
  };
}

function historySheet(rerender) {
  getScans().then(sc => {
    const w = sheet(`<h3>Historique des scans</h3><div class="table">${sc.map(s => `<button class="tr" data-id="${s.id}"><span>${fmtDate(s.date, { day: 'numeric', month: 'short', year: 'numeric' })}</span><b>${num(s.bf)} %</b><small>${num(s.lean)} kg maigre</small></button>`).join('')}</div>`, { onClose: rerender });
    w.addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (!b) return; const s = sc.find(x => x.id === b.dataset.id); w.close(); setTimeout(() => showScan(s, rerender), 260); });
  });
}

export async function onScanAction(act, el, rerender) {
  if (act === 'scan-new') return scanSheet(rerender);
  if (act === 'scan-hist') return historySheet(rerender);
  if (act === 'scan-open') { const s = (await getScans()).find(x => x.id === el.dataset.id); if (s) showScan(s, rerender); }
}
