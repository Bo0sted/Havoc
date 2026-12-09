// Pokémon from PokeAPI, kept on disk for good (out/pokedex), so each one is
// fetched once, ever (PokeAPI's fair-use policy asks for caching): the list
// of every species (looked up again once a day, so new Pokémon join in),
// English names as they're needed, and for each Pokémon that comes up its
// types, weight and official artwork.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { fetchOk, getJson } from './web.js';

const API = 'https://pokeapi.co/api/v2';
const DIR = new URL('../out/pokedex/', import.meta.url);
const LIST_AGE = 24 * 3_600_000;

const file = (name) => new URL(name, DIR);
const read = (name) => (existsSync(file(name)) ? JSON.parse(readFileSync(file(name), 'utf8')) : null);
// Written to a temp file and renamed, so a restart mid-write never leaves half a file.
function save(name, data) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(file(`${name}.tmp`), data);
  renameSync(file(`${name}.tmp`), file(name));
}

const title = (slug) => slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const english = (species) => species.names.find((n) => n.language.name === 'en')?.name ?? title(species.name);

// Lookups already on their way, so two games asking at once share one.
const pending = new Map();
const once = (key, job) => {
  if (!pending.has(key)) pending.set(key, job().finally(() => pending.delete(key)));
  return pending.get(key);
};

// Every species as [{ id, slug }] by number (slugs like "mr-mime").
let list = read('species.json');
export function species() {
  if (list && Date.now() - list.at < LIST_AGE) return Promise.resolve(list.all);
  return once('species', async () => {
    try {
      const { results } = await getJson(`${API}/pokemon-species?limit=100000`);
      const all = results.map((r) => ({ id: Number(/\/(\d+)\/?$/.exec(r.url)[1]), slug: r.name })).sort((a, b) => a.id - b.id);
      list = { at: Date.now(), all };
      save('species.json', JSON.stringify(list));
    } catch (err) {
      if (!list) throw err;
      console.error('[pokedex] Couldn\'t refresh the species list, using the saved one:', err.message);
    }
    return list.all;
  });
}

// English names by number ("Mr. Mime", "Nidoran♀"), as they're looked up.
const names = read('names.json') ?? {};
export function nameOf(id) {
  if (names[id]) return Promise.resolve(names[id]);
  return once(`name ${id}`, async () => {
    names[id] = english(await getJson(`${API}/pokemon-species/${id}`));
    save('names.json', JSON.stringify(names));
    return names[id];
  });
}

// A name without waiting: the saved English one, or the slug made readable.
export const nameNow = ({ id, slug }) => names[id] ?? title(slug);

// One Pokémon (its default form): { id, slug, name, types: ['Fire', 'Flying'],
// weight (kg), art (the artwork's file) }.
export function pokemon(id) {
  const kept = read(`${id}.json`);
  if (kept) return Promise.resolve({ ...kept, art: file(`${id}.png`) });
  return once(`pokemon ${id}`, async () => {
    const [name, p] = await Promise.all([nameOf(id), getJson(`${API}/pokemon/${id}`)]);
    const url = p.sprites.other?.['official-artwork']?.front_default ?? p.sprites.front_default;
    if (!url) throw new Error(`PokeAPI has no picture of Pokémon #${id}`);
    save(`${id}.png`, Buffer.from(await (await fetchOk(url)).arrayBuffer()));
    const data = { id, slug: p.species.name, name, types: p.types.map((t) => title(t.type.name)), weight: p.weight / 10 };
    save(`${id}.json`, JSON.stringify(data)); // last, so a saved Pokémon always has its picture
    return { ...data, art: file(`${id}.png`) };
  });
}
