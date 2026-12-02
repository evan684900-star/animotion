// Exemples pour « Animer avec du code » : de vraies petites animations à modifier
export const EXAMPLES = [
  ['Balle qui rebondit', `// Une balle qui rebondit, s'écrase en touchant le sol et laisse une ombre
frames(16)
fps(16)

fond('#1d2b53')
rect(0, H - 6, W, 6, '#5f574f')          // le sol

const h = abs(sin(t * PI))               // hauteur de 0 à 1
const y = H - 10 - h * (H - 22)
const ecrase = h < 0.15 ? 1.5 : 1        // aplatie au contact du sol

ellipse(W / 2, H - 6, 6 - h * 3, 1.5, '#00000088')        // ombre
ellipse(W / 2, y, 5 * ecrase, 5 / ecrase, '#ff004d')      // balle
px(W / 2 - 2, y - 2, '#ffccdd')                            // reflet
`],
  ['Feu de camp', `// Un feu fait de bruit qui monte, avec tramage pour les bords
frames(12)
fps(10)

const cx = W / 2, base = H - 6
rect(cx - 8, base, 16, 3, '#5f3a1e')     // bûches
rect(cx - 6, base - 1, 12, 2, '#7a4a28')

for (let y = 0; y < 22; y++) {
  for (let x = -9; x <= 9; x++) {
    // le bruit défile vers le haut avec le temps : le feu « monte »
    const b = bruit((cx + x) * 0.35, (y - f * 1.5) * 0.35)
    const forme = 1 - abs(x) / (9 - y * 0.32) - y / 26
    const v = forme + b * 0.55 - 0.45
    if (v <= 0) continue
    const c = v > 0.45 ? '#fff1a8' : v > 0.3 ? '#ffec27' : v > 0.15 ? '#ffa300' : '#ff004d'
    if (v < 0.08 && !trame(cx + x, base - y, 0.5)) continue
    px(cx + x, base - 1 - y, c)
  }
}
`],
  ['Pluie', `// De la pluie qui tombe en boucle, avec des éclaboussures au sol
frames(12)
fps(12)

fond('#0b1a2e')
rect(0, H - 4, W, 4, '#1d2b53')

graine(7)
for (let i = 0; i < 40; i++) {
  // chaque goutte a sa colonne et son décalage ; t les fait tomber en boucle parfaite
  const x = hasardEntier(0, W - 1)
  const d = hasard()
  const y = ((d + t) % 1) * (H + 6) - 6
  ligne(x, y, x, y + 3, '#7ec8ff')
  if (y > H - 8) { px(x - 1, H - 5, '#c2e4ff'); px(x + 1, H - 5, '#c2e4ff') }
}
`],
  ['Slime qui saute', `// Un slime dessiné en texte (sprite), qui se tasse puis saute
frames(12)
fps(12)

fond('#29366f')
rect(0, H - 5, W, 5, '#3b5dc9')

const slime = [
  '...#####...',
  '..#ooooo#..',
  '.#oowoooo#.',
  '#ooooooooo#',
  '#oo#oo#ooo#',
  '#ooooooooo#',
  '.#########.',
]
const couleurs = { '#': '#1a1c2c', o: '#38b764', w: '#ffffff' }
const saut = max(0, sin(t * TAU))                 // en l'air la moitié du temps
const y = H - 5 - slime.length - round(saut * 12)
ellipse(W / 2, H - 5, 6 - saut * 3, 1.5, '#00000066')
sprite(slime, W / 2 - 5, y, couleurs)
`],
  ['Vagues', `// Une mer animée faite de bandes ondulantes
frames(16)
fps(12)

fond('#ffcd75')                                   // ciel de fin de journée
disque(W * 0.7, H * 0.35, 6, '#fff1e8')           // soleil

const bleus = ['#41a6f6', '#3b5dc9', '#29366f', '#1a1c2c']
for (let x = 0; x < W; x++) {
  for (let k = 0; k < bleus.length; k++) {
    const y = H * 0.5 + k * 5 + round(sin(x * 0.3 + t * TAU + k) * 1.5)
    rect(x, y, 1, H, bleus[k])
  }
  if (sin(x * 0.3 + t * TAU) > 0.9) px(x, H * 0.5 - 1, '#ffffff')   // écume
}
`],
  ['Texte qui défile', `// Un bandeau lumineux qui fait défiler un message
frames(48)
fps(15)

const msg = 'BONJOUR ANIMOTION ♥'
fond('#111111')
cadre(0, H / 2 - 6, W, 13, '#333333')
const l = largeurTexte(msg) + W
const x = W - round(t * l)
// une couleur par lettre, comme un arc-en-ciel
for (let i = 0; i < msg.length; i++) texte(msg[i], x + i * 4, H / 2 - 2, hsl(i * 25 + f * 8, 90, 60))
`],
  ['Étoile qui tourne', `// Une étoile à 5 branches qui tourne et scintille, sur un ciel étoilé
frames(20)
fps(15)

fond('#0d0221')
graine(3)
for (let i = 0; i < 30; i++) {
  const x = hasardEntier(0, W), y = hasardEntier(0, H)
  if (hasard() < 0.5 + 0.5 * sin(t * TAU + i)) px(x, y, '#b6b6ff')
}

const cx = W / 2, cy = H / 2, R = min(W, H) * 0.3
const pts = []
for (let k = 0; k < 10; k++) {
  const a = -PI / 2 + k * PI / 5 + t * TAU / 5   // un cinquième de tour : boucle parfaite
  const r = k % 2 ? R * 0.45 : R
  pts.push([cx + cos(a) * r, cy + sin(a) * r])
}
for (let k = 0; k < 10; k++) ligne(...pts[k], ...pts[(k + 1) % 10], '#ffec27')
remplir(cx, cy, '#ffa300')
`],
  ['Explosion (particules)', `// Des particules qui partent du centre, ralentissent et s'éteignent.
// mem garde les particules d'une frame à l'autre
frames(20)
fps(15)

fond('#1a1c2c')
if (f === 0) {
  mem.p = []
  for (let i = 0; i < 70; i++) {
    const a = hasard(0, TAU), v = hasard(0.5, 2.5)
    mem.p.push({ x: W / 2, y: H / 2, vx: cos(a) * v, vy: sin(a) * v, vie: hasard(0.5, 1) })
  }
}
for (const p of mem.p) {
  p.x += p.vx; p.y += p.vy
  p.vx *= 0.9; p.vy = p.vy * 0.9 + 0.08     // freinage et gravité
  const age = f / n / p.vie
  if (age > 1) continue
  px(p.x, p.y, age < 0.3 ? '#fff1e8' : age < 0.6 ? '#ffec27' : age < 0.85 ? '#ffa300' : '#ab5236')
}
if (f < 3) disque(W / 2, H / 2, 6 - f * 2, '#ffffff')    // éclair du début
`],
  ['Plasma', `// Un plasma coloré psychédélique, calculé pixel par pixel
frames(24)
fps(15)

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const v = sin(x * 0.2 + t * TAU) + sin((y * 0.25 + t * TAU)) + sin((x + y) * 0.15) + sin(sqrt(x * x + y * y) * 0.2 - t * TAU)
    px(x, y, hsl(v * 45 + t * 360, 80, 50))
  }
}
`],
  ['Perso qui marche (2 calques)', `// Un personnage qui marche sur place, sur son propre calque, devant un décor qui défile
frames(8)
fps(10)

calque('Décor')
fond('#8fd3ff')
for (let i = 0; i < 4; i++) {           // collines qui défilent
  const x = ((i * 24 - f * 2) % (W + 24) + W + 24) % (W + 24) - 12
  disque(x, H - 6, 10, '#38b764')
}
rect(0, H - 6, W, 6, '#257179')

calque('Perso')
const pas = f % 4 < 2 ? 0 : 1           // les jambes changent toutes les 2 frames
const y = H - 22 + (f % 2)              // le corps rebondit à chaque pas
sprite(['.###.', '#ooo#', '#o#o#', '#ooo#', '.###.'], W / 2 - 2, y, { '#': '#1a1c2c', o: '#ffcd75' })   // tête
rect(W / 2 - 2, y + 5, 5, 6, '#b13e53')                                                         // corps
rect(W / 2 - 2 + (pas ? 0 : 1), y + 11, 1, 5, '#333c57')                                        // jambes
rect(W / 2 + 2 - (pas ? 0 : 1), y + 11, 1, 5, '#333c57')
`],
];
