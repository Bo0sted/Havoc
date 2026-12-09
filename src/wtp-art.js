// The pictures for ?wtp: a Pokémon's official artwork on the "Who's that
// Pokémon?" background (assets/wtp), once as a black silhouette and once in
// colour with its name under it in the Pokémon font. Each pair is drawn the
// first time someone gets that Pokémon and kept in out/wtp/<look>/, where
// <look> is a fingerprint of the background, the font, LAYOUT and the ♀/♂
// shapes: change any of them and the start-up sweep deletes the old
// pictures, which are drawn again (from the saved artwork, src/pokedex.js)
// as Pokémon come up.
import { readFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { loadFont } from './font.js';
import { imagesOn, keptLink } from './images.js';

const ASSETS = new URL('../assets/wtp/', import.meta.url);
const OUT = new URL('../out/wtp/', import.meta.url);
const BACKGROUND = new URL('background.webp', ASSETS);
const FONT = new URL('pokemon-solid.ttf', ASSETS);

const LAYOUT = {
  width: 960, height: 540, // half the background's size
  art: 300, // the artwork's longest side
  centre: [270, 205], // the middle of the white burst
  nameGap: 18, // between the artwork's box and the name
  nameSize: 40, nameMax: 420, spacing: 4, edge: 3, // the name shrinks (spacing and edge too) to fit nameMax
  fill: '#ffffff', edgeColour: '#2a4ea6',
  quality: 80,
};

let font = null;
let background = null;

// The font lacks ♀ and ♂ (Nidoran♀, Nidoran♂), so they're drawn here as
// shapes in ems on the baseline (y up): a ring with a cross under it, and a
// ring with an arrow out of its top right. Every part winds the same way
// (only the ring's hole the other), so overlapping parts join up.
const SYMBOLS = {
  '♀': { advance: 0.64, parts: [ring(0.31, 0.72, 0.27, 0.13), shape([[0.245, -0.02], [0.375, -0.02], [0.375, 0.5], [0.245, 0.5]]),
    shape([[0.11, 0.14], [0.51, 0.14], [0.51, 0.27], [0.11, 0.27]])] },
  '♂': { advance: 0.88, parts: [ring(0.3, 0.3, 0.27, 0.13), shape([[0.486, 0.394], [0.746, 0.654], [0.654, 0.746], [0.394, 0.486]]),
    shape([[0.82, 0.82], [0.5, 0.82], [0.82, 0.5]])] },
};
// A polygon, turned to wind the positive way if it doesn't.
function shape(points) {
  const area = points.reduce((sum, [x, y], i) => { const [nx, ny] = points[(i + 1) % points.length]; return sum + x * ny - nx * y; }, 0);
  const pts = area < 0 ? [...points].reverse() : points;
  return (u) => `M${pts.map(([x, y]) => `${x * u} ${y * u}`).join('L')}Z`;
}
// A ring around (cx, cy): the outside winds the positive way, the hole the other.
function ring(cx, cy, outer, inner) {
  const circle = (r, sweep) => (u) => `M${(cx - r) * u} ${cy * u}a${r * u} ${r * u} 0 1 ${sweep} ${2 * r * u} 0a${r * u} ${r * u} 0 1 ${sweep} ${-2 * r * u} 0Z`;
  return (u) => circle(outer, 1)(u) + circle(inner, 0)(u);
}
const symbol = (c, u) => SYMBOLS[c] && { d: SYMBOLS[c].parts.map((part) => part(u)).join(''), advance: SYMBOLS[c].advance * u };

export const LOOK = createHash('sha256').update(readFileSync(BACKGROUND)).update(readFileSync(FONT))
  .update(JSON.stringify([LAYOUT, Object.keys(SYMBOLS).map((c) => symbol(c, 1000))])).digest('hex').slice(0, 8);
const DIR = new URL(`${LOOK}/`, OUT);
export const pictureFile = (id, kind) => new URL(`${id}-${kind}.jpg`, DIR);

// The name in the Pokémon font: white letters with a thin edge, shrunk to fit.
async function nameLabel(name) {
  font ??= loadFont(FONT);
  const u = font.units;
  const glyphs = [...name].map((c) => font.glyph(c) ?? symbol(c, u) ?? font.glyph(c.normalize('NFD')[0]) ?? font.glyph(' ')).filter(Boolean);
  const fullWidth = glyphs.reduce((w, g) => w + (g.advance / u) * LAYOUT.nameSize, 0) + LAYOUT.spacing * (glyphs.length - 1);
  const k = Math.min(1, LAYOUT.nameMax / fullWidth);
  const size = LAYOUT.nameSize * k, spacing = LAYOUT.spacing * k, edge = Math.max(2, LAYOUT.edge * k);
  const s = size / u;
  const pad = Math.ceil(edge) + 2;
  const top = pad + font.ascent * s;
  let x = pad;
  const paths = glyphs.map((g) => {
    const path = g.d && `<path transform="translate(${x.toFixed(1)} ${top.toFixed(1)}) scale(${s} ${-s})" d="${g.d}"/>`;
    x += g.advance * s + spacing;
    return path;
  }).filter(Boolean).join('');
  const width = Math.ceil(x - spacing + pad), height = Math.ceil(top - font.descent * s + pad);
  // Every letter's edge first, then every letter, so no edge covers a neighbour.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
    + `<g fill="none" stroke="${LAYOUT.edgeColour}" stroke-width="${(edge * 2) / s}" stroke-linejoin="round">${paths}</g>`
    + `<g fill="${LAYOUT.fill}">${paths}</g></svg>`;
  return sharp(Buffer.from(svg)).trim().png().toBuffer({ resolveWithObject: true });
}

// Both pictures of one Pokémon ({ id, name, art }), drawn into DIR.
async function draw({ id, name, art }) {
  const { width, height, art: side, centre: [cx, cy], nameGap, quality } = LAYOUT;
  background ??= await sharp(readFileSync(BACKGROUND)).resize(width, height).toBuffer();
  let picture = sharp(readFileSync(art)).ensureAlpha();
  try {
    picture = sharp(await picture.clone().trim().toBuffer());
  } catch { /* nothing to trim */ }
  const { data, info } = await picture.resize(side, side, { fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
  const at = { left: Math.round(cx - info.width / 2), top: Math.round(cy - info.height / 2) };
  const black = await sharp(data).linear([0, 0, 0, 1], [0, 0, 0, 0]).png().toBuffer();
  const label = await nameLabel(name);
  const nameAt = { left: Math.round(cx - label.info.width / 2), top: cy + side / 2 + nameGap };

  mkdirSync(DIR, { recursive: true });
  const write = async (kind, layers) => {
    const temp = new URL(`${id}-${kind}.jpg.tmp`, DIR);
    await sharp(background).composite(layers).jpeg({ quality, mozjpeg: true }).toFile(temp.pathname);
    renameSync(temp, pictureFile(id, kind));
  };
  await write('hidden', [{ input: black, ...at }]);
  await write('shown', [{ input: data, ...at }, { input: label.data, ...nameAt }]);
}

// A Pokémon's two picture files, { hidden, shown }, drawn if they aren't yet
// (two games asking at once share the drawing).
const drawing = new Map();
export async function pictures(pokemon) {
  const files = { hidden: pictureFile(pokemon.id, 'hidden'), shown: pictureFile(pokemon.id, 'shown') };
  if (existsSync(files.shown)) return files;
  if (!drawing.has(pokemon.id)) drawing.set(pokemon.id, draw(pokemon).finally(() => drawing.delete(pokemon.id)));
  await drawing.get(pokemon.id);
  return files;
}

// A Pokémon's reveal link (src/images.js): one per Pokémon and look, so a
// changed look never shows Haven's copy of an old one.
export const revealLink = (id) => keptLink(`${LOOK}:${id}`, pictureFile(id, 'shown'));

// At start-up: deletes every older look's pictures and anything half-written,
// and serves the reveals already drawn again, so earlier games' links work.
export function sweep() {
  mkdirSync(DIR, { recursive: true });
  const old = readdirSync(OUT).filter((name) => name !== LOOK);
  for (const name of old) rmSync(new URL(name, OUT), { recursive: true, force: true });
  if (old.length) console.log(`[wtp] Deleted the pictures of ${old.length} older look${old.length === 1 ? '' : 's'}.`);
  for (const name of readdirSync(DIR).filter((n) => n.endsWith('.tmp'))) rmSync(new URL(name, DIR));
  if (!imagesOn()) return;
  for (const name of readdirSync(DIR)) {
    const id = /^(\d+)-shown\.jpg$/.exec(name)?.[1];
    if (id) revealLink(Number(id));
  }
}
