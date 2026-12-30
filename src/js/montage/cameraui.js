// Effet « Caméra » : fenêtre d'édition (aperçu, étapes, marqueurs) et conversion en frames pour l'éditeur pixel
import { M, clipById, mediaById, commit, emitChange } from './model.js';
import { camera, dessineCarte, sceneParDefaut, largeurEntiere, verifieScene, poseCamera, allonge, plage, finUtile, nbFrames, poids, creerFrames, COULEUR, POLICES, TAILLE_MIN, TAILLE_MAX } from './camera.js';
import { pause } from './player.js';
import { el, escapeHtml, clamp, makeCanvas, shortcutKey } from '../util.js';
import { icon } from '../icons.js';
import { modal, toast, confirmDialog, progress } from '../dialogs.js';
import { app, refreshUI } from '../state.js';
import { tr } from '../i18n.js';

const rond = (v, n = 2) => +v.toFixed(n);
const COULEURS = ['#f0503e', '#96e15f', '#2f8cff', '#ffec27', '#c77dff', '#ffa300'];
const EMOJIS = ['📍', '⭐', '🏰', '⚔️', '💀', '🔥', '🏠', '⚓', '👑', '❗'];

/** Le clip et son image, ou null avec un message si l'un des deux n'est plus là */
function sujet(id) {
  const c = clipById(id), m = c && mediaById(c.media), img = m && M.media.get(m.id)?.img;
  if (!c || c.type !== 'image') return toast('L’effet Caméra s’applique à un clip image'), null;
  if (!img) return toast('L’image de ce clip est introuvable', 'error'), null;
  return { c, m, img };
}

export async function ouvreCamera(id, bravo = 'Effet Caméra enregistré') {
  const s = sujet(id);
  if (!s) return;
  pause();
  const depart = structuredClone(s.c.camera || sceneParDefaut(s.m));
  const etat = { scene: depart, avant: JSON.stringify(depart), t: 0, annuler: [], refaire: [], allonger: false };
  if (s.c.camera) etat.t = Math.max(0, plage(s.c)[0]);
  for (;;) {
    const r = await fenetre(s, etat);
    if (r === 'ok' || r === 'frames') {
      const c = clipById(id);
      if (!c) return toast('Ce clip n’existe plus', 'error');
      poseCamera(c, etat.scene);
      if (etat.allonger) allonge(c, finUtile(etat.scene));
      commit();
      emitChange('all');
      if (r === 'frames') return convertirEnFrames(id);
      return toast(bravo, 'ok', 5000);
    }
    if (JSON.stringify(etat.scene) === etat.avant || (await confirmDialog('Abandonner les changements ?', 'Les étapes et les marqueurs modifiés dans cette fenêtre seront perdus.', 'Abandonner', true))) return;
  }
}

/** Mode « Caméra » de l'accueil : nouveau montage avec l'image, et la fenêtre s'ouvre tout de suite */
export async function cameraDepuisImage(fichier, [, width, height]) {
  const [{ openMontage }, { addMedia }, { addMediaClip }] = await Promise.all([import('./index.js'), import('./media.js'), import('./edit.js')]);
  if (!(await openMontage(null, { width, height, fps: 30, name: fichier.name.replace(/\.[a-z0-9]+$/i, ''), sansVisite: true }))) return false;
  try {
    const c = addMediaClip(await addMedia(fichier), { start: 0 });
    c.duration = 8;
    poseCamera(c, sceneParDefaut(mediaById(c.media)));
    M.sel = new Set([c.id]);
    commit();
    emitChange('all');
    ouvreCamera(c.id, 'Caméra prête ! Lis-la avec Espace, puis clique sur Exporter en haut à droite');
  } catch (e) {
    toast('Impossible d’ouvrir : ' + (e.message || e), 'error', 5000);
  }
  return true;
}

export function retireCamera(id) {
  const c = clipById(id);
  if (!c?.camera) return;
  delete c.camera;
  commit();
  emitChange('all');
  toast('Effet Caméra retiré');
}

function fenetre({ c, m, img }, etat) {
  const W = M.project.width, H = M.project.height, entiere = largeurEntiere(m);
  const vitesse = c.speed;
  const clip = c.camera ? c : { ...c, in: 0 }; // premier ajout : le temps part du début du clip
  const [debut, fin] = plage(clip);
  const scene = () => etat.scene;
  let vue = null; // cadrage déplacé à la main, pas encore enregistré comme étape
  let joue = false, placer = false, raf = 0, dernier = 0, choisi = null;
  const cam = () => vue || camera(scene().cles, etat.t);

  const root = el('div', 'cam');
  root.innerHTML = `<div class="cam-main">
      <div class="cam-stage"><canvas></canvas><div class="cam-info"></div></div>
      <div class="cam-ctl"><button class="icon-btn play" data-a="play" title="Lecture / pause (Espace)"></button>
        <div class="cam-bar"><div class="cam-clip"></div><input type="range" step="0.01"><div class="cam-ticks"></div></div>
        <input type="number" class="cam-t" step="0.1" min="0" title="Temps (secondes)"><span class="mt-unit">s</span></div>
      <div class="cam-btns"><button class="btn primary" data-a="etape" title="Enregistre le cadrage actuel à cet instant">+ étape</button>
        <button class="btn" data-a="marqueur" title="Clique ensuite sur l’image pour le poser">+ marqueur</button>
        <button class="btn" data-a="tout" title="Montrer toute l’image">${icon('fit', 14)} Toute l’image</button>
        <button class="icon-btn" data-a="undo" title="Annuler (Ctrl+Z)">${icon('undo', 16)}</button>
        <button class="icon-btn" data-a="redo" title="Rétablir (Ctrl+Y)">${icon('redo', 16)}</button></div>
      <p class="mt-tip">Glisse l’image pour déplacer la caméra, molette pour zoomer, puis « + étape ».</p>
      <div class="cam-warn hidden"></div>
    </div>
    <div class="cam-side"><h3>Étapes</h3><div class="cam-list" data-l="cles"></div><h3>Marqueurs</h3><label class="cam-police"><span>Police des noms</span><select></select></label><div class="cam-list" data-l="marqueurs"></div></div>`;
  const $ = (q) => root.querySelector(q);
  const cv = $('canvas'), bar = $('.cam-bar input'), champT = $('.cam-t'), scenePx = $('.cam-stage');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');
  const total = () => Math.max(fin, finUtile(scene()));

  // ---- affichage
  function dessine() {
    dessineCarte(ctx, img, scene(), etat.t, cam());
    bar.value = etat.t;
    if (document.activeElement !== champT) champT.value = rond(etat.t);
    const v = cam();
    $('.cam-info').textContent = `x ${Math.round(v.x)} · y ${Math.round(v.y)} · largeur ${Math.round(v.largeur)}`;
    $('.cam-info').classList.toggle('neuf', !!vue);
  }
  function rendu() {
    const s = scene(), T = total(), pc = (t) => (clamp(t / T, 0, 1) * 100).toFixed(3) + '%';
    bar.min = 0;
    bar.max = T;
    champT.max = T;
    Object.assign($('.cam-clip').style, { left: pc(debut), width: ((clamp(fin / T, 0, 1) - clamp(debut / T, 0, 1)) * 100).toFixed(3) + '%' });
    $('.cam-ticks').innerHTML = s.cles.map((k) => `<i style="left:${pc(k.t)}"></i>`).join('') + s.marqueurs.map((k) => `<i class="m" style="left:${pc(k.t)};background:${k.couleur}"></i>`).join('');
    listeEtapes();
    listeMarqueurs();
    $('[data-a=undo]').disabled = !etat.annuler.length;
    $('[data-a=redo]').disabled = !etat.refaire.length;
    const w = $('.cam-warn'), manque = finUtile(s) > fin + 1e-6;
    w.classList.toggle('hidden', !manque);
    if (manque) {
      w.innerHTML = `<label class="rcheck"><input type="checkbox" ${etat.allonger ? 'checked' : ''}><span></span></label>`;
      w.querySelector('span').textContent = `La scène dure plus longtemps que le clip : allonger le clip de ${rond((finUtile(s) - fin) / vitesse)} s`;
      w.querySelector('input').onchange = (e) => (etat.allonger = e.target.checked);
    } else etat.allonger = false;
    dessine();
  }
  /** Modifie la scène : une étape d'annulation dans la fenêtre. Refusée (avec la raison) si elle devient invalide */
  function change(fn) {
    const neuve = structuredClone(scene());
    fn(neuve);
    neuve.cles.sort((a, b) => a.t - b.t);
    try {
      const propre = verifieScene(neuve);
      if (JSON.stringify(propre) !== JSON.stringify(scene())) {
        etat.annuler.push(etat.scene);
        etat.refaire = [];
        etat.scene = propre;
      }
    } catch (e) {
      toast(e.message, 'warn', 5000);
    }
    rendu();
  }
  function histo(de, vers) {
    if (!de.length) return;
    vers.push(etat.scene);
    etat.scene = de.pop();
    vue = null;
    rendu();
  }
  function va(t) {
    etat.t = clamp(t, 0, total());
    vue = null;
    dessine();
  }
  function lecture(oui) {
    joue = oui;
    cancelAnimationFrame(raf);
    $('[data-a=play]').innerHTML = icon(joue ? 'pause' : 'play', 18);
    if (!joue) return;
    vue = null;
    dernier = performance.now();
    const boucle = (now) => {
      if (!joue || !root.isConnected) return;
      let t = etat.t + ((now - dernier) / 1000) * vitesse;
      dernier = now;
      if (t >= total()) t = Math.max(0, debut);
      va(t);
      raf = requestAnimationFrame(boucle);
    };
    raf = requestAnimationFrame(boucle);
  }
  function mode(oui) {
    placer = oui;
    if (oui) lecture(false);
    scenePx.classList.toggle('placer', oui);
    $('[data-a=marqueur]').classList.toggle('primary', oui);
  }

  // ---- listes
  function nombre(o, k, titre, poser, pas = 1) {
    const i = el('input');
    Object.assign(i, { type: 'number', step: pas, value: rond(o[k]), title: titre });
    i.onchange = () => (i.value === '' ? rendu() : poser(+i.value));
    return i;
  }
  function boutons(t, supprimer, seul) {
    const b = el('button', 'icon-btn', icon('eye', 15)), x = el('button', 'icon-btn', icon('trash', 15));
    b.title = 'Aller à ce moment';
    b.onclick = () => (lecture(false), va(t));
    x.title = seul ? 'Il faut garder au moins une étape' : 'Supprimer';
    x.disabled = !!seul;
    x.onclick = supprimer;
    return [b, x];
  }
  function listeEtapes() {
    const l = $('[data-l=cles]');
    l.innerHTML = '<div class="cam-row head"><span>t (s)</span><span>x</span><span>y</span><span>largeur</span></div>';
    scene().cles.forEach((k, i) => {
      const r = el('div', 'cam-row');
      const poser = (cle) => (v) => change((s) => (s.cles[i][cle] = v));
      r.append(nombre(k, 't', 'Temps (secondes)', poser('t'), 0.1), nombre(k, 'x', 'Centre x (pixels de l’image)', poser('x')), nombre(k, 'y', 'Centre y (pixels de l’image)', poser('y')), nombre(k, 'largeur', 'Largeur visible (petit = zoomé)', poser('largeur'), 10),
        ...boutons(k.t, () => change((s) => s.cles.splice(i, 1)), scene().cles.length < 2));
      l.appendChild(r);
    });
  }
  function listeMarqueurs() {
    const l = $('[data-l=marqueurs]');
    l.innerHTML = scene().marqueurs.length ? '' : '<p class="mt-tip">Aucun marqueur pour l’instant.</p>';
    const po = $('.cam-police select');
    po.replaceChildren(...Object.entries(POLICES).map(([id, [nom]]) => { const o = el('option', null, escapeHtml(nom)); o.value = id; o.selected = id === (scene().police || 'classique'); return o; }));
    po.onchange = () => change((s) => (s.police = po.value));
    scene().marqueurs.forEach((k, i) => {
      const poser = (fn) => change((s) => fn(s.marqueurs[i]));
      const r = el('div', 'cam-mk' + (choisi === i ? ' on' : ''));
      const nom = el('input', 'cam-nom');
      Object.assign(nom, { type: 'text', value: k.nom, maxLength: 80, placeholder: 'Nom' });
      nom.onchange = () => poser((x) => (x.nom = nom.value));
      const coul = el('input');
      Object.assign(coul, { type: 'color', value: k.couleur, title: 'Couleur' });
      coul.onchange = () => poser((x) => (x.couleur = coul.value));
      const haut = el('div', 'cam-row1');
      haut.append(coul, nom, ...boutons(k.t, () => ((choisi = null), change((s) => s.marqueurs.splice(i, 1)))));
      const ic = el('select');
      ic.title = 'Icône';
      const opt = (parent, v, txt, sel) => { const o = el('option', null, escapeHtml(txt)); o.value = v; o.selected = sel; parent.appendChild(o); };
      opt(ic, '', 'Carré de couleur', !k.icone);
      const ge = el('optgroup'), gi = el('optgroup');
      ge.label = 'Emoji';
      gi.label = tr('Images du montage');
      for (const e of new Set([...(k.icone?.emoji ? [k.icone.emoji] : []), ...EMOJIS])) opt(ge, 'e' + e, e, k.icone?.emoji === e);
      opt(ge, '?', 'Autre emoji…', false);
      const images = M.project.media.filter((x) => x.kind === 'image' && x.id !== m.id);
      for (const x of images) opt(gi, 'm' + x.id, x.name, k.icone?.media === x.id);
      if (k.icone?.media && !images.some((x) => x.id === k.icone.media)) opt(gi, 'm' + k.icone.media, 'Image supprimée (carré de couleur)', true);
      ic.append(ge);
      if (gi.children.length) ic.append(gi);
      ic.onchange = () => {
        if (ic.value === '?') return autreEmoji(ic, poser);
        poser((x) => { if (!ic.value) delete x.icone; else x.icone = ic.value[0] === 'e' ? { emoji: ic.value.slice(1) } : { media: ic.value.slice(1) }; });
      };
      const bas = el('div', 'cam-row2');
      bas.append(el('span', null, 't'), nombre(k, 't', 'Moment d’apparition (secondes)', (v) => poser((x) => (x.t = v)), 0.1), el('span', null, 'x'), nombre(k, 'x', 'Position x (pixels de l’image)', (v) => poser((x) => (x.x = v))), el('span', null, 'y'), nombre(k, 'y', 'Position y (pixels de l’image)', (v) => poser((x) => (x.y = v))));
      const der = el('div', 'cam-row3'), ta = el('input'), val = el('b', null, `×${k.taille ?? 1}`);
      Object.assign(ta, { type: 'range', min: TAILLE_MIN, max: TAILLE_MAX, step: 0.1, title: 'Taille du marqueur' });
      ta.value = k.taille ?? 1;
      // pendant le glissé : aperçu seulement ; au relâchement : une seule étape d'annulation
      const avant = etat.scene;
      ta.oninput = () => {
        etat.scene = structuredClone(avant);
        etat.scene.marqueurs[i].taille = +ta.value;
        val.textContent = `×${+ta.value}`;
        dessine();
      };
      ta.onchange = () => { etat.scene = avant; poser((x) => (x.taille = +ta.value)); };
      der.append(ic, el('span', null, 'Taille'), ta, val);
      r.append(haut, bas, der);
      l.appendChild(r);
    });
  }
  function autreEmoji(ic, poser) {
    const i = el('input');
    Object.assign(i, { type: 'text', maxLength: 16, placeholder: '🐉', title: 'Tape ou colle un emoji' });
    i.onchange = () => (i.value.trim() ? poser((x) => (x.icone = { emoji: i.value.trim() })) : rendu());
    i.onblur = () => setTimeout(() => i.isConnected && rendu());
    ic.replaceWith(i);
    i.focus();
  }

  // ---- souris : glisser = déplacer, molette = zoomer autour du curseur
  const surImage = (e) => {
    const r = cv.getBoundingClientRect(), v = cam();
    return { x: v.x + ((e.clientX - r.left) / r.width - 0.5) * v.largeur, y: v.y + (((e.clientY - r.top) / r.height - 0.5) * v.largeur * H) / W, k: v.largeur / r.width };
  };
  const borne = (v) => ({ x: clamp(v.x, 0, m.width), y: clamp(v.y, 0, m.height), largeur: clamp(v.largeur, 8, entiere * 4) });
  let tire = null;
  cv.onpointerdown = (e) => {
    if (e.button) return;
    const p = surImage(e);
    if (placer) {
      mode(false);
      const n = scene().marqueurs.length;
      choisi = n;
      change((s) => s.marqueurs.push({ t: rond(etat.t), x: Math.round(p.x), y: Math.round(p.y), nom: tr('Lieu {0}').replace('{0}', n + 1), couleur: COULEURS[n % COULEURS.length] || COULEUR }));
      const champ = root.querySelectorAll('.cam-nom')[n];
      setTimeout(() => (champ?.focus(), champ?.select(), champ?.scrollIntoView({ block: 'nearest' })));
      e.preventDefault();
      return;
    }
    lecture(false);
    cv.setPointerCapture(e.pointerId);
    tire = { x: e.clientX, y: e.clientY, v: { ...cam() }, k: p.k };
  };
  cv.onpointermove = (e) => {
    if (!tire) return;
    const dx = e.clientX - tire.x, dy = e.clientY - tire.y;
    if (!vue && Math.hypot(dx, dy) < 3) return;
    vue = borne({ ...tire.v, x: tire.v.x - dx * tire.k, y: tire.v.y - dy * tire.k });
    dessine();
  };
  cv.onpointerup = cv.onpointercancel = () => (tire = null);
  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    lecture(false);
    const p = surImage(e), v = cam(), largeur = clamp(v.largeur * Math.exp(clamp(e.deltaY, -240, 240) * 0.0015), 8, entiere * 4), q = largeur / v.largeur;
    vue = borne({ largeur, x: p.x + (v.x - p.x) * q, y: p.y + (v.y - p.y) * q });
    dessine();
  }, { passive: false });

  const actions = {
    play: () => (mode(false), lecture(!joue)),
    etape() {
      lecture(false);
      const v = cam(), t = rond(etat.t), k = { t, x: rond(v.x), y: rond(v.y), largeur: rond(v.largeur) };
      vue = null;
      change((s) => {
        const i = s.cles.findIndex((x) => Math.abs(x.t - t) < 0.02); // déjà une étape à cet instant : remplacée
        if (i >= 0) s.cles[i] = { ...k, t: s.cles[i].t };
        else s.cles.push(k);
      });
    },
    marqueur: () => mode(!placer),
    tout() { lecture(false); vue = { x: m.width / 2, y: m.height / 2, largeur: entiere }; dessine(); },
    undo: () => histo(etat.annuler, etat.refaire),
    redo: () => histo(etat.refaire, etat.annuler),
  };
  for (const b of root.querySelectorAll('[data-a]')) b.onclick = () => (actions[b.dataset.a](), b.blur());
  bar.oninput = () => (lecture(false), va(+bar.value));
  champT.onchange = () => (lecture(false), va(+champT.value || 0));

  const clavier = (e) => {
    const champ = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target !== bar;
    const k = shortcutKey(e), mod = e.ctrlKey || e.metaKey;
    let a = null;
    if (e.key === 'Escape' && placer) a = () => mode(false);
    else if (champ) return;
    else if (mod && k === 'z') a = e.shiftKey ? actions.redo : actions.undo;
    else if (mod && k === 'y') a = actions.redo;
    else if (e.key === ' ') a = actions.play;
    if (!a) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    a();
  };
  window.addEventListener('keydown', clavier, true);
  return modal({
    title: 'Caméra',
    content: root,
    buttons: [],
    onOpen(box, close) {
      box.classList.add('cam-modal');
      const pied = el('div', 'modal-foot');
      const bouton = (txt, cls, v) => { const b = el('button', 'btn' + cls, txt); b.onclick = () => close(v); pied.appendChild(b); };
      bouton('Convertir en frames…', ' cam-left', 'frames');
      bouton('Annuler', '', null);
      bouton('Valider', ' primary', 'ok');
      box.appendChild(pied);
      lecture(false);
      rendu();
    },
  }).finally(() => {
    joue = false;
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', clavier, true);
    cv.width = cv.height = 0; // rend la mémoire tout de suite
  });
}

// ---------------------------------------------------------- convertir en frames
const taille = (o) => (o >= 1e9 ? `${(o / 1e9).toFixed(1)} Go` : `${Math.max(1, Math.round(o / 1e6))} Mo`);

export async function convertirEnFrames(id) {
  const s = sujet(id);
  if (!s?.c.camera) return;
  pause();
  const { c, img } = s, P = M.project;
  const w0 = P.width >= P.height ? 320 : Math.max(2, Math.round((320 * P.width) / P.height)), h0 = P.width >= P.height ? Math.max(2, Math.round((320 * P.height) / P.width)) : 320;
  const box = el('div', 'form');
  box.innerHTML = `<label class="form-row"><span>Largeur</span><input type="number" name="w" min="2" max="4096" value="${w0}"></label>
    <label class="form-row"><span>Hauteur</span><input type="number" name="h" min="2" max="4096" value="${h0}"></label>
    <label class="form-row"><span>Images par seconde</span><input type="number" name="fps" min="1" max="60" value="12"></label>
    <p class="cam-nb"></p><p class="cam-poids hidden"></p>
    <p class="mt-tip">Un nouveau projet pixel sera créé. Ton montage sera fermé : Animotion te proposera de l’enregistrer.</p>`;
  const lit = () => {
    const v = (n) => Math.round(+box.querySelector(`[name=${n}]`).value);
    const o = { w: v('w'), h: v('h'), fps: v('fps') };
    return o.w >= 2 && o.w <= 4096 && o.h >= 2 && o.h <= 4096 && o.fps >= 1 && o.fps <= 60 ? o : null;
  };
  let ok = null;
  const maj = () => {
    const o = lit(), av = box.querySelector('.cam-poids'), nb = box.querySelector('.cam-nb');
    if (ok) ok.disabled = !o;
    av.classList.toggle('hidden', !o);
    if (!o) return (nb.textContent = 'Taille : de 2 à 4096. Images par seconde : de 1 à 60.');
    const n = nbFrames(c, o.fps), p = poids(n, o.w, o.h);
    nb.textContent = `${n} frames de ${o.w} × ${o.h}, environ ${taille(p.octets)} en mémoire`;
    av.className = 'cam-poids' + (p.niveau ? ` n${p.niveau}` : ' hidden');
    av.textContent = p.niveau === 2 ? 'Très lourd : l’appli risque de manquer de mémoire et de planter. Réduis la taille ou les images par seconde.' : 'C’est beaucoup : l’éditeur pixel peut ralentir. Une taille ou un nombre d’images par seconde plus petits aideraient.';
    if (ok) { ok.classList.toggle('danger', p.niveau === 2); ok.textContent = p.niveau ? 'Convertir quand même' : 'Convertir'; }
  };
  box.oninput = maj;
  const o = await modal({
    title: 'Convertir en frames',
    content: box,
    buttons: [{ label: 'Annuler', value: null }, { label: 'Convertir', primary: true, value: () => lit() || 'faux' }],
    onOpen(b) { ok = b.querySelector('.modal-foot .primary'); maj(); },
  });
  if (!o) return;
  if (o === 'faux') return toast('Taille ou images par seconde invalides', 'warn'), convertirEnFrames(id);
  let stop = false;
  const pr = progress('Création des frames', { onCancel: () => (stop = true) });
  let doc = null;
  try {
    doc = await creerFrames(c, img, o, { annule: () => stop, onProgress: (q, f, n) => pr.set(q, `Frame ${f} / ${n}`) });
  } catch (e) {
    toast('Conversion impossible : ' + (e.message || e), 'error', 6000);
  } finally {
    pr.close();
  }
  if (!doc) return stop && toast('Conversion annulée');
  const nom = (c.name || 'Caméra').replace(/\.[a-z0-9]+$/i, ''), n = doc.frames.length;
  const [{ closeMontage }, { setDoc, confirmLoseChanges }] = await Promise.all([import('./index.js'), import('../actions.js')]);
  if (!(await confirmLoseChanges()) || !(await closeMontage())) return; // refusé : le montage reste ouvert, rien n'a changé
  setDoc(doc, { name: nom });
  app.dirty = true;
  refreshUI();
  toast(`${n} frames créées ! Pense à enregistrer (Ctrl+S)`, 'ok', 5000);
}
