// FORGE — repas en mode simple : saisie rapide de kcal, photo d'assiette ou d'étiquette nutritionnelle.
import { S, esc, $, $$, toast, sheet, today, num, contextText, defTime, mealFromTime, nowTime } from './ui.js';
import { food, uid } from './db.js';
import { structured, FOOD_SCHEMA, FORMAT_HINT, extractJSON, fileToBase64 } from './claude.js';
import { foodReview, photoSheet } from './nutrition.js';

const MEAL_LABEL = { matin: 'Petit-déjeuner', midi: 'Déjeuner', collation: 'Collation', soir: 'Dîner' };

// ————— ✍️ Saisie rapide —————
export function quickKcalSheet(date = today(), rerender, preset = {}) {
  const time = preset.time || (date === today() ? nowTime() : '12:30');
  let meal = preset.meal || mealFromTime(time) || 'midi';
  const w = sheet(`<h3>✍️ Ajouter des calories</h3>
    <div class="kcal-input"><input type="number" inputmode="numeric" id="qk" placeholder="0" value="${preset.kcal ?? ''}" aria-label="Calories"><span>kcal</span></div>
    <div class="chips center-chips" id="qkplus">${[50, 100, 250, 500].map(v => `<button class="chip" data-plus="${v}">+${v}</button>`).join('')}</div>
    <div class="grid2">
      <label class="mini">Protéines (g, optionnel)<input type="number" inputmode="decimal" id="qp" value="${preset.p ?? ''}" placeholder="—"></label>
      <label class="mini">Heure<input type="time" id="qt" value="${time}"></label>
    </div>
    <div class="chips" id="qm">${Object.entries(MEAL_LABEL).map(([k, l]) => `<button class="chip ${k === meal ? 'on' : ''}" data-m="${k}">${l}</button>`).join('')}</div>
    <label class="field">Nom (optionnel)<input id="qn" placeholder="ex : Sandwich, plat du midi…" value="${esc(preset.name || '')}"></label>
    <button class="btn block big" id="qok">Ajouter</button>`, { onClose: rerender });
  const k = $('#qk', w);
  setTimeout(() => k.focus(), 80);
  $('#qkplus', w).onclick = (e) => { const b = e.target.closest('[data-plus]'); if (b) k.value = (+k.value || 0) + +b.dataset.plus; };
  const setMeal = (m) => { meal = m; $$('#qm .chip', w).forEach(c => c.classList.toggle('on', c.dataset.m === m)); };
  $('#qm', w).onclick = (e) => { const b = e.target.closest('[data-m]'); if (b) setMeal(b.dataset.m); };
  $('#qt', w).onchange = (e) => { const m = mealFromTime(e.target.value); if (m) setMeal(m); };
  $('#qok', w).onclick = async () => {
    const kcal = Math.round(+k.value || 0);
    if (!kcal) { toast('Indique un nombre de calories'); k.focus(); return; }
    const p = +$('#qp', w).value || 0;
    await food.put({ id: uid('f'), date, meal, time: $('#qt', w).value || null, name: $('#qn', w).value.trim() || MEAL_LABEL[meal], kcal, p, c: 0, f: 0, src: 'rapide' });
    toast(`+${kcal} kcal ajoutées ✓`); w.close();
  };
}

// ————— 📷 Photo : assiette ou étiquette —————
export function photoChoiceSheet(date = today(), rerender) {
  const hasKey = !!S.settings.apiKey;
  const w = sheet(`<h3>📷 Calories par photo</h3>
    <div class="choice2">
      <button class="choice" data-c="plate"><span class="ci">🍽</span><b>Mon assiette</b><small>${hasKey ? 'Claude estime chaque aliment' : 'Analyse par ton app Claude'}</small></button>
      <button class="choice" data-c="label"><span class="ci">🏷</span><b>Étiquette</b><small>Lit le tableau nutritionnel du paquet</small></button>
    </div>`, { onClose: rerender });
  w.addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]'); if (!b) return;
    w.close();
    setTimeout(() => b.dataset.c === 'plate' ? (hasKey ? plateWithKey(date, rerender) : photoSheet(mealFromTime(nowTime()), rerender)) : labelSheet(date, rerender), 260);
  });
}

function pickPhoto(onFile) {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = 'image/*'; i.setAttribute('capture', 'environment');
  i.onchange = () => i.files[0] && onFile(i.files[0]);
  i.click();
}

function plateWithKey(date, rerender) {
  pickPhoto(async (file) => {
    const w = sheet(`<h3>🍽 Analyse de l’assiette…</h3><div class="loader"></div><p class="muted center">Claude identifie les aliments et les portions.</p>`);
    try {
      const img = await fileToBase64(file);
      const data = await structured('Estime les calories et macros du repas sur la photo : identifie chaque aliment et estime le poids de chaque portion visible (taille de l’assiette, couverts et contenants comme repères), de façon réaliste.', FOOD_SCHEMA, await contextText({ days: 2 }), { images: [img], effort: 'medium' });
      w.close(); foodReview(data.items, data.comment, mealFromTime(nowTime()), rerender, date);
    } catch (e) { w.close(); toast('⚠️ ' + (e.status === 401 ? 'Clé API invalide' : e.message), 5000); }
  });
}

// — Étiquette nutritionnelle —
const LABEL_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['name', 'kcal', 'protein', 'carbs', 'fat', 'serving_g'],
  properties: { name: { type: 'string' }, kcal: { type: 'number' }, protein: { type: 'number' }, carbs: { type: 'number' }, fat: { type: 'number' }, serving_g: { type: 'number' } },
};

function labelSheet(date, rerender) {
  pickPhoto(async (file) => {
    const w = sheet(`<h3>🏷 Lecture de l’étiquette…</h3><div class="loader"></div><p class="muted center" id="ocrst">Préparation…</p>`);
    let r = null;
    try {
      if (S.settings.apiKey && navigator.onLine) {
        $('#ocrst', w).textContent = 'Claude lit le tableau nutritionnel…';
        const img = await fileToBase64(file, 1800);
        const d = await structured('Lis le tableau nutritionnel sur la photo. Donne le nom du produit si visible, les valeurs POUR 100 g (ou 100 ml) : kcal, protéines, glucides, lipides, et la taille d’une portion en grammes si indiquée (0 sinon).', LABEL_SCHEMA, '', { images: [img], effort: 'low' });
        r = { name: d.name, kcal: d.kcal, p: d.protein, c: d.carbs, f: d.fat, serving: d.serving_g || null };
      } else {
        const text = await ocr(file, (m) => { const s = $('#ocrst', w); if (s) s.textContent = m; });
        r = parseLabel(text);
      }
    } catch (e) { console.error(e); }
    w.close();
    labelResult(r, date, rerender);
  });
}

function labelResult(r, date, rerender) {
  const ok = r && r.kcal;
  const f = r || {};
  const w = sheet(`<h3>🏷 ${ok ? 'Étiquette lue' : 'Lecture incomplète'}</h3>
    ${ok ? '' : '<p class="small muted">Je n’ai pas tout lu sur la photo : complète les valeurs « pour 100 g » du paquet.</p>'}
    <label class="field">Produit<input id="ln" value="${esc(f.name || '')}" placeholder="ex : Biscuits, céréales…"></label>
    <p class="eyebrow">Pour 100 g</p>
    <div class="grid4"><label class="mini">Kcal<input type="number" inputmode="decimal" id="lk" value="${f.kcal ?? ''}"></label><label class="mini">Prot.<input type="number" inputmode="decimal" id="lp" value="${f.p ?? ''}"></label><label class="mini">Gluc.<input type="number" inputmode="decimal" id="lc" value="${f.c ?? ''}"></label><label class="mini">Lip.<input type="number" inputmode="decimal" id="lf" value="${f.f ?? ''}"></label></div>
    <p class="eyebrow">Combien en as-tu mangé ?</p>
    <div class="kcal-input sm"><input type="number" inputmode="decimal" id="lg" value="${f.serving || 100}"><span>g</span></div>
    <div class="chips center-chips">${[...new Set([f.serving, 30, 50, 100, 150, 200].filter(Boolean))].map(g => `<button class="chip" data-g="${g}">${g} g${g === f.serving ? ' (1 portion)' : ''}</button>`).join('')}</div>
    <div class="etotal" id="ltot"></div>
    <button class="btn block big" id="lok">Ajouter</button>`, { onClose: rerender });
  const calc = () => {
    const g = +$('#lg', w).value || 0, m = g / 100;
    const v = { kcal: (+$('#lk', w).value || 0) * m, p: (+$('#lp', w).value || 0) * m };
    $('#ltot', w).innerHTML = `<b>${Math.round(v.kcal)} kcal</b><span>${num(v.p)} g de protéines</span>`;
    return { g, m };
  };
  w.addEventListener('input', calc); calc();
  w.addEventListener('click', (e) => { const b = e.target.closest('[data-g]'); if (b) { $('#lg', w).value = b.dataset.g; calc(); } });
  $('#lok', w).onclick = async () => {
    const { g, m } = calc();
    const per = { kcal: +$('#lk', w).value || 0, p: +$('#lp', w).value || 0, c: +$('#lc', w).value || 0, f: +$('#lf', w).value || 0 };
    if (!per.kcal) return toast('Indique les kcal pour 100 g');
    const time = nowTime(), meal = mealFromTime(time) || 'midi';
    await food.put({ id: uid('f'), date, meal, time: date === today() ? time : defTime(date, meal), name: $('#ln', w).value.trim() || 'Produit', grams: g,
      kcal: Math.round(per.kcal * m), p: +(per.p * m).toFixed(1), c: +(per.c * m).toFixed(1), f: +(per.f * m).toFixed(1), src: 'etiquette', per100: { ...per, brand: '', src: 'etiquette' } });
    toast(`+${Math.round(per.kcal * m)} kcal ajoutées ✓`); w.close();
  };
}

// — OCR local (sans clé API) : Tesseract chargé à la demande, puis gardé en cache —
let worker = null;
const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('chargement impossible')); document.head.appendChild(s); });
async function ocr(file, status) {
  if (!window.Tesseract) { status('Chargement du lecteur d’étiquettes (1re fois, ~1 Mo)…'); await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'); }
  if (!worker) worker = await window.Tesseract.createWorker('fra', 1, {
    workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
    corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
    langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/fra/4.0.0_best_int',
    logger: (m) => { if (m.status === 'recognizing text') status(`Lecture… ${Math.round(m.progress * 100)} %`); },
  });
  status('Lecture de l’étiquette…');
  const canvas = await prepImage(file);
  const { data } = await worker.recognize(canvas);
  return data.text || '';
}
// gris + contraste + taille utile pour l'OCR
function prepImage(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(2, 1800 / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
      const d = x.getImageData(0, 0, c.width, c.height), a = d.data;
      for (let i = 0; i < a.length; i += 4) { let g = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2]; g = Math.max(0, Math.min(255, (g - 128) * 1.5 + 128)); a[i] = a[i + 1] = a[i + 2] = g; }
      x.putImageData(d, 0, 0); URL.revokeObjectURL(img.src); res(c);
    };
    img.onerror = rej; img.src = URL.createObjectURL(file);
  });
}
// Lit « Énergie 1550 kJ / 370 kcal », « Protéines 8,5 g », etc. (colonne « pour 100 g » = 1re valeur)
export function parseLabel(text) {
  const t = text.replace(/[|]/g, ' ').replace(/\bO(?=[,.]?\d)|(?<=\d)O\b/g, '0').replace(/(\d)\s*[,.]\s*(\d)/g, '$1.$2');
  const num1 = (re) => { const m = t.match(re); return m ? +m[1] : null; };
  let kcal = num1(/(\d{2,4}(?:\.\d)?)\s*k\s*c\s*a/i);
  if (kcal == null) { const kj = num1(/(\d{3,4}(?:\.\d)?)\s*k\s*j/i); if (kj) kcal = Math.round(kj / 4.184); }
  if (kcal != null && kcal > 950) kcal = null; // impossible pour 100 g
  // l'OCR colle souvent le « g » au nombre et le lit « 9 » (63 g → « 639 », 6,2 g → « 6,29 ») : on corrige
  const fixG = (tok, hasG) => {
    let s = tok;
    if (!hasG && /9$/.test(s) && s.replace('.', '').length >= 2) s = s.slice(0, -1);
    if (s.endsWith('.')) s = s.slice(0, -1);
    if (/^0\d/.test(s)) s = '0.' + s.slice(1);
    let v = +s;
    if (v > 100 && !s.includes('.')) v = +(s.slice(0, -1) + '.' + s.slice(-1));
    return v > 100 || isNaN(v) ? null : v;
  };
  const after = (re) => { const m = t.match(new RegExp('(?:' + re.source + ')' + String.raw`[^\d\n]{0,25}(\d+(?:\.\d+)?)(\s*g\b)?`, 'i')); return m ? fixG(m[1], !!m[2]) : null; };
  const p = after(/prot[eéè]in[eé]s?/);
  const c = after(/glucides|hydrates de carbone/);
  const f = after(/mati[eèé]res?\s*grasses|lipides/);
  const nameLine = text.split('\n').map(s => s.trim()).find(s => s.length > 3 && s.length < 40 && !/\d/.test(s) && !/valeur|nutrition|énergie|energie|pour|portion|dont|sel|sucre/i.test(s));
  if (kcal == null && p == null && c == null && f == null) return null;
  return { name: nameLine || '', kcal, p, c, f, serving: null };
}
