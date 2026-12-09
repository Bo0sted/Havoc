// Havoc's own picture links (?wtp), served from this machine so nothing is
// uploaded to Haven: a small web server on 127.0.0.1:IMAGES_PORT, which the
// owner's reverse proxy makes public as IMAGES_URL. Haven fetches a picture
// through its media proxy when someone first sees it and keeps its own copy
// for up to 30 days, then drops it. Two kinds of link, which look alike:
//   kept   one per picture, named by a keyed hash, so a name can't be worked
//          out from what's in it (a Pokémon's reveal)
//   once   a new random link for one use (a game's silhouette), gone when
//          it's dropped, its file with a few random bytes added, so neither
//          the link nor the file matches an earlier one
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { randomBytes, createHmac } from 'node:crypto';

const KEY_FILE = new URL('../out/images.key', import.meta.url);
const ONCE_LIMIT = 10 * 60_000; // a once link nobody dropped goes by itself
const NAME = /^\/wtp\/([0-9a-f]{32})\.jpg$/;

let base = null;
let key = null;
const kept = new Map(); // name → file
const onces = new Map(); // name → { file, salt }

// Starts the server when IMAGES_URL is set (an https address: Haven only
// shows https pictures). Without it, imagesOn() is false.
export function serveImages({ url, port }) {
  if (!url) return;
  if (!/^https:\/\//.test(url)) {
    console.error('[images] IMAGES_URL must start with https:// (Haven only shows https pictures), so pictures are off.');
    return;
  }
  if (!existsSync(KEY_FILE)) {
    mkdirSync(new URL('.', KEY_FILE), { recursive: true });
    writeFileSync(KEY_FILE, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  key = readFileSync(KEY_FILE, 'utf8').trim();
  base = url.replace(/\/+$/, '');
  createServer(answer)
    .on('error', (err) => console.error(`[images] Can't serve pictures on 127.0.0.1:${port}:`, err.message))
    .listen(port, '127.0.0.1', () => console.log(`[images] Serving pictures on 127.0.0.1:${port} as ${base}`));
}

export const imagesOn = () => base !== null;

// The kept link for `file`, named from `id` (which should change whenever the
// picture does, so Haven never shows its old copy).
export function keptLink(id, file) {
  const name = createHmac('sha256', key).update(id).digest('hex').slice(0, 32);
  kept.set(name, file);
  return `${base}/wtp/${name}.jpg`;
}

// A new link to `file` (a JPEG): { url, drop() }.
export function onceLink(file) {
  const name = randomBytes(16).toString('hex');
  onces.set(name, { file, salt: randomBytes(16) });
  const timer = setTimeout(() => onces.delete(name), ONCE_LIMIT).unref();
  return { url: `${base}/wtp/${name}.jpg`, drop: () => { clearTimeout(timer); onces.delete(name); } };
}

async function answer(req, res) {
  const name = NAME.exec(req.url.split('?')[0])?.[1];
  const once = name && onces.get(name);
  const file = once?.file ?? (name && kept.get(name));
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !file) {
    res.writeHead(404).end();
    return;
  }
  try {
    let body = await readFile(file);
    // A JPEG comment right after the start marker: ignored when it's shown.
    if (once) body = Buffer.concat([body.subarray(0, 2), Buffer.from([0xff, 0xfe, 0, 18]), once.salt, body.subarray(2)]);
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': body.length,
      'Cache-Control': once ? 'no-store' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    console.error(`[images] Couldn't serve ${req.url}:`, err.message);
    res.writeHead(404).end();
  }
}
