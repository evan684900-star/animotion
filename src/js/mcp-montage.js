// Claude pilote le MONTAGE vidéo (MCP) : ouvrir, importer, placer des clips, les régler, exporter.
// Les modules du montage sont chargés à la demande (comme dans l'appli).
import { app, hooks } from './state.js';
import { readPath, isTauri } from './platform.js';

let MOD = null;
async function mods() {
  if (MOD) return MOD;
  const [index, model, edit, media, player, engine, fx, exporter, audio, grade, camera] = await Promise.all([
    import('./montage/index.js'), import('./montage/model.js'), import('./montage/edit.js'), import('./montage/media.js'),
    import('./montage/player.js'), import('./montage/engine.js'), import('./montage/fx.js'), import('./montage/exporter.js'), import('./montage/audiotools.js'), import('./montage/grade.js'), import('./montage/camera.js'),
  ]);
  MOD = { index, model, edit, media, player, engine, fx, exporter, audio, grade, camera };
  return MOD;
}

/** Fabrique les actions ; h = outils communs de mcp.js (need, text, UserError, guardDirty, documentsPath) */
export function montageTools(h) {
  const { need, text, guardDirty, documentsPath } = h;

  async function requireMontage() {
    const m = await mods();
    need(m.index.isMontageOpen(), 'Aucun montage ouvert : utilise montage_open (nouveau ou fichier .animo de montage).');
    return m;
  }
  const r2 = (v) => Math.round(v * 100) / 100;
  /** Résumé d'un clip */
  function clipInfo(m, c) {
    const P = m.model.M.project, line = P.tracks.findIndex((t) => t.id === c.track) + 1;
    const media = c.media ? m.model.mediaById(c.media) : null;
    const o = { id: c.id, type: c.type, nom: c.name, ligne: line, debut: r2(c.start), duree: r2(c.duration), fin: r2(c.start + c.duration) };
    if (media) o.media = media.name;
    if (c.type === 'text') o.texte = c.text?.content;
    if (c.type === 'shape') o.forme = c.shape?.kind;
    if (c.type === 'color') o.couleur = c.color;
    if (c.type === 'effect') o.effet = c.effect?.type;
    if (c.filter?.name && c.filter.name !== 'none') o.filtre = `${c.filter.name} ${c.filter.amount}%`;
    if (c.transition?.type && c.transition.type !== 'none') o.transition = `${c.transition.type} ${c.transition.duration}s`;
    if (c.animIn?.type && c.animIn.type !== 'none') o.entree = c.animIn.type;
    if (c.animOut?.type && c.animOut.type !== 'none') o.sortie = c.animOut.type;
    if (c.animLoop?.type && c.animLoop.type !== 'none') o.boucle = c.animLoop.type;
    if (c.speed !== 1) o.vitesse = c.speed;
    if (c.muted) o.muet = true;
    else if (c.volume !== 1 && c.type !== 'text' && c.type !== 'shape') o.volume = c.volume;
    const tf = c.transform;
    if (tf && (tf.x !== 0.5 || tf.y !== 0.5 || tf.scale !== 1 || tf.rotation || tf.opacity !== 1)) o.position = { x: r2(tf.x), y: r2(tf.y), taille: r2(tf.scale), rotation: tf.rotation, opacite: r2(tf.opacity) };
    if (c.camera) o.camera = cameraInfo(m, c);
    return o;
  }
  /** Nom d'un média, ou son id si deux médias ont le même nom */
  const nomMedia = (m, id) => { const x = m.model.mediaById(id); return !x ? 'image supprimée' : m.model.M.project.media.filter((q) => q.name === x.name).length > 1 ? id : x.name; };
  /** Effet « Caméra » : étapes, marqueurs et trajets, au format accepté par montage_camera */
  function cameraInfo(m, c) {
    const im = m.model.mediaById(c.media), [a, b] = m.camera.plage(c);
    return {
      etapes: c.camera.cles.map((k) => ({ ...k })),
      marqueurs: c.camera.marqueurs.map(({ icone, ...k }) => ({ ...k, taille: k.taille ?? 1, ...(icone ? { icone: icone.emoji || m.model.mediaById(icone.media)?.name || 'image supprimée' } : {}) })),
      ...(c.camera.trajets ? { trajets: c.camera.trajets.map((j) => ({
        image: nomMedia(m, j.media), ...(j.gauche ? { image_gauche: j.gauche === j.media ? 'aucune' : nomMedia(m, j.gauche) } : {}),
        hauteur: j.hauteur, ...(j.pointilles ? { pointilles: j.pointilles } : {}), etapes: j.etapes.map((k) => ({ ...k })),
      })) } : {}),
      police: c.camera.police || 'classique',
      image: im ? { largeur: im.width, hauteur: im.height } : undefined,
      visible_s: [r2(a), r2(b)],
    };
  }
  function state(m) {
    const { M, projectDuration } = m.model, P = M.project;
    return {
      ecran: 'montage', nom: M.name, fichier: M.path, modifie: !!M.dirty,
      largeur: P.width, hauteur: P.height, fps: P.fps, duree_s: r2(projectDuration()), tete_de_lecture_s: r2(M.time),
      lignes: P.tracks.map((t, i) => ({ ligne: i + 1, nom: t.name, masquee: !!t.hidden, verrouillee: !!t.locked, muette: !!t.muted })),
      medias: P.media.map((x) => ({ id: x.id, nom: x.name, type: x.kind, duree_s: x.duration ? r2(x.duration) : undefined, taille: x.width ? `${x.width}×${x.height}` : undefined })),
      clips: [...P.clips].sort((a, b) => a.start - b.start).map((c) => clipInfo(m, c)),
      selection: [...M.sel],
      conseil: 'Positions x/y de 0 à 1 (0,5 = centre). Les lignes : 1 = tout en bas (arrière-plan), les suivantes passent devant.',
    };
  }
  function clipArg(m, id) {
    const c = m.model.clipById(id);
    need(c, `Clip « ${id} » introuvable : regarde montage_state.`);
    return c;
  }
  /** Ligne (1 = en bas) → id de piste, en créant les lignes manquantes */
  function trackForLine(m, line) {
    const P = m.model.M.project;
    const n = Math.round(+line);
    need(n >= 1 && n <= 40, 'line : numéro de ligne à partir de 1.');
    while (P.tracks.length < n) m.edit.addTrack();
    return P.tracks[n - 1].id;
  }
  const sec = (v) => String(r2(v)).replace('.', ',') + ' s';
  /** Pose un clip tout juste créé à l'endroit demandé. Renvoie l'explication s'il a fallu le mettre ailleurs, sinon null */
  function poserClip(m, c, { start, line, media }) {
    const { M, placeLibre, clipsOn, clipEnd, trackById } = m.model, P = M.project, tol = 0.5 / (P.fps || 30);
    const voulue = line ? P.tracks[Math.round(+line) - 1] : null, demande = start ?? c.start;
    if (voulue && !voulue.locked) c.track = voulue.id;
    else if (voulue || start !== undefined || !media) c.track = m.edit.trackFor(c.type, null, demande, c.duration, c.id).id;
    const r = placeLibre(c.track, demande, c.duration, c.id), bouge = Math.abs(r.start - demande) > tol;
    const ligne = P.tracks.indexOf(trackById(c.track)) + 1, avis = [];
    if (voulue && voulue.id !== c.track) avis.push(`La ligne ${Math.round(+line)} est verrouillée : le clip a été mis sur la ligne ${ligne}.`);
    if (bouge) {
      const autres = clipsOn(c.track).filter((x) => x.id !== c.id), dessus = autres.find((x) => demande >= x.start - tol && demande < clipEnd(x) - tol);
      const libre = dessus ? 0 : Math.min(...autres.filter((x) => x.start > demande - tol).map((x) => x.start)) - demande;
      avis.push(`Le clip n’est PAS à ${sec(demande)} : ${dessus ? `la place est prise par « ${dessus.name} » (${sec(dessus.start)} → ${sec(clipEnd(dessus))})` : `il dure ${sec(c.duration)} et il n’y a que ${sec(libre)} de libre`} sur la ligne ${ligne}. Il a été placé à ${sec(r.start)}. Pour le garder à ${sec(demande)}, change ${dessus ? 'de ligne (line)' : 'sa durée (duration) ou sa ligne (line)'}.`);
    }
    Object.assign(c, r);
    return avis.length ? avis.join(' ') : null;
  }
  const deep = (target, patch) => {
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') deep(target[k], v);
      else target[k] = v;
    }
  };
  /** Vérifie et applique les réglages d'un clip */
  function applyPatch(m, c, p) {
    const { FILTERS, TRANSITIONS, EFFECTS, ANIMS, LOOPS } = m.engine;
    const opt = (v, list, what) => { need(v in list, `${what} inconnu « ${v} ». Valeurs : voir montage_list.`); return v; };
    if (p.filter) { if (p.filter.name) opt(p.filter.name, FILTERS, 'Filtre'); c.filter = { ...c.filter, ...p.filter }; }
    if (p.transition) { if (p.transition.type) opt(p.transition.type, TRANSITIONS, 'Transition'); c.transition = { ...c.transition, ...p.transition }; }
    for (const k of ['animIn', 'animOut']) if (p[k]) { if (p[k].type) opt(p[k].type, ANIMS, 'Animation'); c[k] = { ...c[k], ...p[k] }; }
    if (p.animLoop) { if (p.animLoop.type) opt(p.animLoop.type, LOOPS, 'Animation en boucle'); c.animLoop = { type: 'none', speed: 1, ...c.animLoop, ...p.animLoop }; }
    if (p.effect) { if (p.effect.type) opt(p.effect.type, EFFECTS, 'Effet'); c.effect = { ...c.effect, ...p.effect }; }
    if (p.grade && !c.grade) c.grade = m.grade.GRADE();
    for (const k of ['transform', 'text', 'adjust', 'chroma', 'crop', 'motion', 'shape', 'grade']) if (p[k]) { if (!c[k]) c[k] = {}; deep(c[k], p[k]); }
    for (const k of ['name', 'volume', 'muted', 'fadeIn', 'fadeOut', 'blend', 'fit', 'loop', 'color', 'in']) if (p[k] !== undefined) c[k] = p[k];
    if (p.duration !== undefined) c.duration = Math.max(0.05, +p.duration);
    if (p.line !== undefined) c.track = trackForLine(m, p.line);
    if (p.start !== undefined) c.start = Math.max(0, +p.start);
    if (p.speed !== undefined) m.edit.setSpeed(c, +p.speed);
  }

  return {
    async montage_open({ width, height, fps, path, discard_changes }) {
      const m = await mods();
      guardDirty(discard_changes);
      if (discard_changes && hooks.montage?.dirty()) hooks.montage.setDirty(false);
      let ok;
      if (path) {
        let f;
        try { f = await readPath(path); } catch (e) { need(false, 'Fichier illisible : ' + (e.message || e)); }
        const obj = m.media.parseAnimo(f.bytes);
        need(obj && obj.mode === 'montage', 'Ce fichier n’est pas un montage (pour une animation, utilise open_animo).');
        ok = await m.index.openMontage(obj, { path, name: f.name.replace(/\.animo$/i, '') });
      } else ok = await m.index.openMontage(null, { width: width || 1920, height: height || 1080, fps: fps || 30 });
      need(ok, 'Le montage n’a pas pu s’ouvrir.');
      return text(state(m));
    },

    async montage_state() {
      return text(state(await requireMontage()));
    },

    async montage_import({ paths, add_to_timeline = false, line, start }) {
      const m = await requireMontage();
      const list = Array.isArray(paths) ? paths : paths ? [paths] : [];
      need(list.length, 'paths : liste de chemins de fichiers (vidéos, images, GIF, sons, projets .animo).');
      const out = [];
      for (const p of list) {
        try {
          // vidéo / son : pas lus en entier, l'appli les lit sur le disque morceau par morceau
          const name = p.split(/[\\/]/).pop();
          const f = m.media.streamable(name) && isTauri ? { path: p, name, bytes: null } : await readPath(p);
          let entry;
          if (/\.(srt|vtt)$/i.test(f.name)) {
            // sous-titres : des textes sur une nouvelle ligne « Sous-titres »
            const S = await import('./montage/subtitles.js');
            const cues = S.parseSubtitles(new TextDecoder().decode(f.bytes));
            out.push({ fichier: f.name, sous_titres: S.addSubtitles(cues) });
            continue;
          }
          if (/\.animo$/i.test(f.name)) entry = await m.media.addAnimation(m.media.parseAnimo(f.bytes), f.name.replace(/\.animo$/i, ''), isTauri ? p : null);
          else entry = await m.media.addMedia(f);
          let clip = null, deplace = null;
          if (add_to_timeline) {
            clip = m.edit.addMediaClip(entry, { track: line ? trackForLine(m, line) : undefined, start });
            if (start !== undefined && Math.abs(clip.start - Math.max(0, +start)) > 0.5 / m.model.M.project.fps) deplace = `Pas assez de place à ${sec(+start)} pour ${sec(clip.duration)} : le clip a été placé à ${sec(clip.start)}.`;
          }
          out.push({ media: entry.id, nom: entry.name, type: entry.kind, duree_s: entry.duration ? r2(entry.duration) : undefined, clip: clip?.id, ...(deplace ? { deplace } : {}) });
        } catch (e) {
          out.push({ fichier: p, erreur: e.message || String(e) });
        }
      }
      return text({ importes: out });
    },

    async montage_add({ kind, media, text: txt, preset, shape, color, effect, sfx, sticker, start, line, duration, ...rest }) {
      const m = await requireMontage();
      const { M } = m.model, E = m.edit;
      if (start !== undefined) M.time = Math.max(0, +start);
      const lignes = M.project.tracks.length, positions = new Map(M.project.clips.map((x) => [x.id, x.start]));
      let c;
      switch (kind) {
        case 'media': {
          const entry = m.model.M.project.media.find((x) => x.id === media || x.name.toLowerCase() === String(media || '').toLowerCase());
          need(entry, `Média « ${media} » introuvable (montage_import d'abord, puis montage_state).`);
          c = E.addMediaClip(entry, { track: line ? trackForLine(m, line) : undefined, start: start !== undefined ? +start : undefined });
          break;
        }
        case 'text':
          need(!preset || E.TEXT_PRESETS[preset], 'preset de texte : ' + Object.keys(E.TEXT_PRESETS).join(', '));
          c = E.addText(preset || 'titre');
          if (txt !== undefined) c.text.content = String(txt);
          break;
        case 'shape': c = E.addShape(shape || 'rect', color || '#2f8cff'); break;
        case 'sticker': {
          if (typeof sticker === 'number' || /^\d+$/.test(String(sticker))) { need(E.ANIMATED_STICKERS[+sticker], 'sticker : 0 à ' + (E.ANIMATED_STICKERS.length - 1)); c = E.addAnimatedSticker(+sticker); }
          else {
            const i = E.ANIMATED_STICKERS.findIndex((s) => s[2].toLowerCase() === String(sticker || '').toLowerCase() || s[0] === sticker);
            if (i >= 0) c = E.addAnimatedSticker(i);
            else { need(sticker, 'sticker : un emoji (ex. « 🔥 ») ou un autocollant animé (voir montage_list stickers).'); c = E.addSticker(String(sticker)); }
          }
          break;
        }
        case 'color': c = E.addColor(color || '#000000'); break;
        case 'effect': need(m.engine.EFFECTS[effect], `Effet inconnu « ${effect} » (montage_list effects).`); c = E.addEffect(effect); break;
        case 'sfx': {
          const i = m.audio.SFX.findIndex((s) => s[0] === sfx || s[2].toLowerCase() === String(sfx || '').toLowerCase());
          need(i >= 0, 'sfx : ' + m.audio.SFX.map((s) => s[0]).join(', '));
          await m.audio.addSfx(i);
          c = m.model.clipById([...M.sel][0]);
          break;
        }
        default: need(false, "kind : 'media', 'text', 'shape', 'sticker', 'color', 'effect' ou 'sfx'.");
      }
      need(c, 'Le clip n’a pas pu être ajouté.');
      if (line && kind !== 'media') c.track = trackForLine(m, line);
      if (duration !== undefined) c.duration = Math.max(0.05, +duration);
      applyPatch(m, c, rest);
      // la place se cherche avec la durée FINALE (à la création, le clip avait sa durée par défaut : 4 s pour une image)
      for (const [id, s] of positions) { const x = m.model.clipById(id); if (x) x.start = s; } // la vitesse du nouveau clip ne pousse pas les autres
      const deplace = poserClip(m, c, { start: start !== undefined ? Math.max(0, +start) : undefined, line, media: kind === 'media' });
      // lignes créées en route et restées vides
      while (M.project.tracks.length > lignes && !m.model.clipsOn(M.project.tracks.at(-1).id).length) M.project.tracks.pop();
      m.model.commit();
      m.model.emitChange('all');
      return text({ ajoute: clipInfo(m, c), ...(deplace ? { deplace } : {}) });
    },

    async montage_update({ clip, clips, ...patch }) {
      const m = await requireMontage();
      const ids = clips || (clip ? [clip] : []);
      need(ids.length, 'clip : id du clip à modifier (ou clips : liste d’ids).');
      const done = ids.map((id) => { const c = clipArg(m, id); applyPatch(m, c, patch); return c; });
      m.model.commit();
      return text({ modifies: done.map((c) => clipInfo(m, c)) });
    },

    async montage_edit({ action, clips, clip, time, ripple, type, duration = 0.6, key }) {
      const m = await requireMontage();
      const { M } = m.model, E = m.edit;
      const ids = clips || (clip ? [clip] : []);
      if (ids.length) { ids.forEach((id) => clipArg(m, id)); M.sel = new Set(ids); }
      const needSel = () => need(M.sel.size, 'Indique clip ou clips.');
      switch (action) {
        case 'split': needSel(); E.split(time !== undefined ? +time : M.time); break;
        case 'delete': needSel(); E.removeSelected(!!ripple); break;
        case 'duplicate': needSel(); E.duplicateSelected(); break;
        case 'extract_audio': needSel(); E.extractAudio(); break;
        case 'freeze_frame': needSel(); if (time !== undefined) M.time = +time; await E.freezeFrame(duration || 2); break;
        case 'transitions_all': {
          need(type === 'none' || m.engine.TRANSITIONS[type], 'type : une transition (montage_list transitions) ou none.');
          const n = E.setTransitions(E.cuts(), () => (type === 'none' ? null : { type, duration }));
          return text({ transitions: n });
        }
        case 'marker': E.toggleMarker(time !== undefined ? +time : M.time); break;
        case 'add_line': E.addTrack(); break;
        case 'audio': {
          needSel();
          const c = m.model.clipById([...M.sel][0]);
          const A = m.audio;
          if (key === 'normalize') await A.normalize(c);
          else if (key === 'denoise') await A.denoise(c);
          else if (key === 'beats') { await A.detectBeats(c); return text({ marqueurs: M.project.markers?.length || 0 }); }
          else if (key === 'vocals' || key === 'karaoke') await A.splitVocals(c, key === 'vocals' ? 'voix' : 'karaoke');
          else { need(A.VOICES[key], 'key : normalize, denoise, beats, vocals, karaoke ou une voix : ' + Object.keys(A.VOICES).join(', ')); await A.changeVoice(c, key); }
          break;
        }
        default: need(false, "action : split, delete, duplicate, extract_audio, freeze_frame, transitions_all, marker, add_line ou audio.");
      }
      m.model.commit();
      return text({ fait: action, clips: [...M.project.clips].sort((a, b) => a.start - b.start).map((c) => clipInfo(m, c)) });
    },

    async montage_camera({ clip, etapes, marqueurs, police, trajets }) {
      const m = await requireMontage();
      need(clip, 'clip : id du clip image (voir montage_state).');
      const c = clipArg(m, clip);
      need(c.type === 'image', `L’effet Caméra s’applique seulement à un clip image (« ${c.name || clip} » est de type ${c.type}).`);
      const im = m.model.mediaById(c.media);
      need(im?.width && m.model.M.media.get(im.id)?.img, 'L’image de ce clip est introuvable : réimporte-la avec montage_import.');
      need(etapes || marqueurs || trajets || police || !c.camera, 'Donne etapes, marqueurs, trajets et/ou police.');
      need(etapes || c.camera, 'etapes : liste des étapes [{ t, x, y, largeur }] (obligatoire pour ajouter l’effet).');
      const { cles: anciennes, marqueurs: anciens = [] } = c.camera || {};
      // sans police : un nouvel effet prend la police pixel, un effet existant garde la sienne
      const choix = police === undefined ? (c.camera ? c.camera.police : 'pixel') : Object.keys(m.camera.POLICES).find((p) => p.toLowerCase() === String(police).trim().toLowerCase()) ?? String(police);
      // icône : le nom ou l'id d'une image du montage, sinon un emoji
      const images = m.model.M.project.media.filter((x) => x.kind === 'image');
      const icone = (v, i) => {
        const s = String(v).trim(), x = images.find((q) => q.id === s) || images.find((q) => q.name.toLowerCase() === s.toLowerCase());
        if (x) return { media: x.id };
        need(/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s) && s.length <= 16, `Marqueur ${i + 1} : icône « ${s} » inconnue. Donne un emoji, ou le nom d’une image importée dans le montage${images.length ? ' (' + images.slice(0, 8).map((q) => q.name).join(', ') + ')' : ''}.`);
        return { emoji: s };
      };
      if (marqueurs !== undefined) need(Array.isArray(marqueurs), 'marqueurs doit être une liste (vide pour tous les enlever).');
      // trajets : personnage donné par le nom ou l'id d'une image ou d'un GIF du montage
      const persos = m.model.M.project.media.filter((x) => x.kind === 'image' || x.kind === 'gif');
      const perso = (v, i, quoi) => {
        const s = String(v ?? '').trim(), x = persos.find((q) => q.id === s) || persos.find((q) => q.name.toLowerCase() === s.toLowerCase());
        need(s, `Trajet ${i + 1} : il manque ${quoi} (nom d’une image ou d’un GIF importé dans le montage).`);
        need(x, `Trajet ${i + 1} : ${quoi} « ${s} » introuvable. Importe-la avec montage_import. Images et GIF du montage : ${persos.slice(0, 12).map((q) => q.name).join(', ')}.`);
        return x.id;
      };
      let chemins = c.camera?.trajets;
      if (trajets !== undefined) {
        need(Array.isArray(trajets), 'trajets doit être une liste (vide pour tous les enlever).');
        chemins = trajets.map((k, i) => {
          need(k && typeof k === 'object' && !Array.isArray(k), `Trajet ${i + 1} doit être un objet.`);
          const media = perso(k.image, i, 'image'), g = k.image_gauche === undefined || k.image_gauche === null || k.image_gauche === '' ? undefined : /^aucune?$/i.test(String(k.image_gauche).trim()) ? media : perso(k.image_gauche, i, 'image_gauche');
          return { media, gauche: g, pointilles: k.pointilles, etapes: k.etapes, hauteur: k.hauteur ?? null };
        });
      }
      let scene;
      try {
        // hauteur absente : bien visible avec le zoom du départ (une fois les étapes de la caméra vérifiées)
        const cles = m.camera.verifieScene({ cles: etapes ?? anciennes }).cles;
        if (trajets) for (const j of chemins) j.hauteur ??= m.camera.hauteurParDefaut(cles, +j.etapes?.[0]?.t || 0);
        scene = m.camera.verifieScene({
          cles: etapes ?? anciennes,
          marqueurs: marqueurs ? marqueurs.map((k, i) => (k && typeof k === 'object' && k.icone ? { ...k, icone: icone(k.icone, i) } : k && typeof k === 'object' ? { ...k, icone: undefined } : k)) : anciens,
          police: choix,
          trajets: chemins,
        });
      } catch (e) {
        need(false, e.message);
      }
      m.camera.poseCamera(c, scene);
      m.model.commit();
      const [debut, fin] = m.camera.plage(c), avis = [];
      const pas = (scene.trajets || []).flatMap((j, i) => j.etapes.map((k, n) => [k, `trajet ${i + 1} étape ${n + 1}`]));
      const hors = [...scene.cles.map((k, i) => [k.t, `étape ${i + 1}`]), ...scene.marqueurs.map((k, i) => [k.t, `marqueur ${i + 1}`]), ...pas.map(([k, n]) => [k.t, n])].filter(([t]) => t < debut || t > fin).map(([, n]) => n);
      if (hors.length) avis.push(`Pas visible (le clip montre de ${r2(debut)} à ${r2(fin)} s) : ${hors.join(', ')}. Change la durée du clip avec montage_update (duration).`);
      const dehors = [...scene.cles.map((k, i) => [k, `étape ${i + 1}`]), ...scene.marqueurs.map((k, i) => [k, `marqueur ${i + 1}`]), ...pas].filter(([k]) => k.x < 0 || k.y < 0 || k.x > im.width || k.y > im.height).map(([, n]) => n);
      if (dehors.length) avis.push(`En dehors de l’image (${im.width} × ${im.height}) : ${dehors.join(', ')}.`);
      return text({ clip: clipInfo(m, c), ...(avis.length ? { attention: avis } : {}), conseil: 'Vérifie le rendu avec montage_frame_image à plusieurs instants.' });
    },

    async montage_camera_remove({ clip }) {
      const m = await requireMontage();
      need(clip, 'clip : id du clip (voir montage_state).');
      const c = clipArg(m, clip);
      need(c.camera, `Le clip « ${c.name || clip} » n’a pas d’effet Caméra.`);
      delete c.camera;
      m.model.commit();
      return text({ retire: clipInfo(m, c) });
    },

    async montage_list({ what }) {
      const m = await mods();
      const E = m.engine, list = {
        effects: m.fx.EFFECT_LIST.map((e) => ({ id: e.id, nom: e.label, categorie: e.cat })),
        transitions: m.fx.TRANSITION_LIST.map((t) => ({ id: t.id, nom: t.label, categorie: t.cat })),
        filters: Object.entries(E.FILTERS).map(([id, f]) => ({ id, nom: f.label })),
        animations: Object.entries(E.ANIMS).map(([id, n]) => ({ id, nom: n })),
        loops: Object.entries(E.LOOPS).map(([id, n]) => ({ id, nom: n })),
        text_presets: Object.entries(m.edit.TEXT_PRESETS).map(([id, p]) => ({ id, nom: p.label })),
        stickers: m.edit.ANIMATED_STICKERS.map((s, i) => ({ index: i, nom: s[2], forme: s[0] })),
        sfx: m.audio.SFX.map((s) => ({ id: s[0], nom: s[2], duree_s: s[3] })),
        voices: Object.entries(m.audio.VOICES).map(([id, v]) => ({ id, nom: v[0] })),
        shapes: ['rect', 'round', 'circle', 'ring', 'triangle', 'star', 'heart', 'arrow', 'curve-arrow', 'check', 'cross', 'burst', 'bubble'],
      };
      if (what) { need(list[what], 'what : ' + Object.keys(list).join(', ')); return text(list[what]); }
      return text(Object.fromEntries(Object.entries(list).map(([k, v]) => [k, v.length])));
    },

    async montage_frame_image({ time, scale }) {
      const m = await requireMontage();
      const { M } = m.model, P = M.project;
      const t = time !== undefined ? Math.max(0, +time) : M.time;
      m.player.seek(t);
      await m.player.settle(t);
      const s = scale > 0 ? Math.min(1, scale) : Math.min(1, 960 / Math.max(P.width, P.height));
      const c = document.createElement('canvas');
      c.width = Math.max(2, Math.round(P.width * s)); c.height = Math.max(2, Math.round(P.height * s));
      m.engine.renderFrame(c.getContext('2d'), t, c.width, c.height);
      return { content: [{ type: 'image', data: c.toDataURL('image/png').split(',')[1], mimeType: 'image/png' }, { type: 'text', text: `Montage à ${t.toFixed(2)} s (${P.width}×${P.height}, affiché ×${s.toFixed(2)}).` }] };
    },

    async montage_play({ playing, time }) {
      const m = await requireMontage();
      if (time !== undefined) m.player.seek(Math.max(0, +time));
      if (playing === true) m.player.play();
      else if (playing === false) m.player.pause();
      return text({ lecture: m.model.M.playing, tete_de_lecture_s: r2(m.model.M.time) });
    },

    async montage_undo({ steps = 1, redo = false }) {
      const m = await requireMontage();
      for (let i = 0; i < Math.max(1, steps); i++) (redo ? m.model.redo : m.model.undo)();
      m.model.emitChange('all');
      return text({ fait: redo ? 'rétabli' : 'annulé', etapes: steps });
    },

    async montage_save({ path, name }) {
      const m = await requireMontage();
      const M = m.model.M;
      if (name) M.name = String(name);
      const target = path || M.path || (await documentsPath((M.name || 'montage').replace(/[\\/:*?"<>|]/g, '_') + '.animo'));
      M.path = target;
      const ok = await m.index.saveMontage(false);
      need(ok, 'L’enregistrement a échoué.');
      return text({ enregistre_dans: M.path });
    },

    async montage_export({ format = 'mp4', path, from, to, fps, quality = 'normale', scale = 1, sound = true, gif_width = 480, gif_fps = 15, time }) {
      const m = await requireMontage();
      const { M, projectDuration } = m.model, X = m.exporter;
      const ext = { mp4: 'mp4', webm: 'webm', gif: 'gif', png: 'png' }[format];
      need(ext, 'format : mp4, webm, gif ou png (image de la tête de lecture).');
      const QUAL = { basse: 4e6, normale: 10e6, haute: 20e6, max: 40e6 };
      need(QUAL[quality], 'quality : basse, normale, haute ou max.');
      const dur = projectDuration();
      need(format === 'png' || dur > 0, 'Le montage est vide.');
      const o = { kind: ext, scale: Math.max(0.1, Math.min(2, +scale || 1)), fps: fps || M.project.fps, quality, bitrate: QUAL[quality], sound: !!sound, gifWidth: gif_width, gifFps: gif_fps, loop: true, from: Math.max(0, from ?? 0), to: Math.min(dur, to ?? dur) };
      if (format === 'png' && time !== undefined) { m.player.seek(+time); }
      const target = path || (await documentsPath((M.name || 'montage').replace(/[\\/:*?"<>|]/g, '_') + '.' + ext));
      const fn = format === 'gif' ? () => X.exportGif(o) : format === 'png' ? () => X.exportImage(o) : () => X.exportVideo(o);
      const written = await X.exportToPath(target, fn);
      need(written, 'Export impossible.');
      return text({ fichier: written });
    },
  };
}

/** Résumé du montage pour get_state */
export async function montageSummary() {
  const m = await mods();
  return m.index.isMontageOpen() ? m : null;
}
export { app };
