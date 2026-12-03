// ?snipe: every message is kept in memory until it's deleted, then among
// the last few deleted where it was: a channel, a thread, or a DM or group
// DM. Haven hides a deleted message's files before it says the message is
// gone, so pictures and videos are downloaded as they're posted and
// uploaded again when sniped. A sniped message is forgotten at once, files
// and all, and a restart forgets everything.
import sharp from 'sharp';
import { partsOf } from './attachments.js';

const KEPT = 2_000; // messages per place, the oldest forgotten first
const DELETED = 50; // deleted messages per place
const POSTS = 500; // snipes that can still be deleted, the oldest forgotten first
const COPY_MAX = 50 * 1024 * 1024; // a bigger picture or video keeps just its name
const SHRINK_OVER = 10 * 1024 * 1024; // pictures past this are shrunk, GIFs never
// Every copy together: past this the oldest are dropped. Raise it on a
// server with memory to spare.
const BUDGET = 256 * 1024 * 1024;
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i; // the ones Haven plays

// The thread a message is in, or null in the channel itself. A forum
// topic's first message is its own thread, but it belongs to the forum.
export const threadOf = (threadId, messageId) => (threadId && threadId !== messageId ? threadId : null);
const placeOf = (server, code, thread) => `${server}\n${code}\n${thread ?? ''}`;
// Place → { live: Map(id → message), deleted: [oldest first] }.
const places = new Map();
// Server and message id → its place, while it isn't deleted.
const where = new Map();
// Files holding a copy, oldest first, and their size together.
const copies = new Set();
let bytes = 0;
// Havoc's snipe messages (embed or text, and videos), id → { server, code, userId, name, ids }.
const posts = new Map();

function release(file) {
  if (copies.delete(file)) bytes -= file.copy.buffer.length;
  file.copy = null;
  file.gone = true;
}
export const forget = (message) => message.files.forEach(release);

// Downloads a picture or video while its link still works. Pictures stay
// as they are unless huge; anything over COPY_MAX, or that can't be
// fetched, keeps just its name.
async function download(client, file) {
  try {
    const res = await fetch(client.absoluteUrl(file.path));
    if (!res.ok || Number(res.headers.get('content-length')) > COPY_MAX) return;
    let buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > COPY_MAX || file.gone) return;
    let mime = res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
    let filename = file.name ?? file.path.split('/').pop();
    if (!file.name && mime !== 'image/gif' && buffer.length > SHRINK_OVER) {
      buffer = await sharp(buffer, { animated: true }).rotate()
        .resize(4096, 4096, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
      mime = 'image/webp';
      filename = filename.replace(/\.[^.]*$/, '.webp');
    }
    if (file.gone) return;
    file.copy = { buffer, mime, filename };
    file.size = buffer.length;
    copies.add(file);
    bytes += buffer.length;
    while (bytes > BUDGET) release(copies.values().next().value);
  } catch (err) {
    console.warn(`[snipe] Couldn't keep ${file.path}: ${err.message}`);
  }
}

// A new message anywhere Havoc can read (DMs arrive already opened).
export function keep(server, { channelCode, message, threadId }) {
  const { files, lines } = partsOf(message.content);
  const kept = {
    id: message.id, userId: message.user_id, name: message.username, avatar: message.avatar, lines,
    files: files.map((f) => ({ ...f, video: !!f.name && VIDEO.test(f.name), copy: null })),
  };
  const place = placeOf(server.key, channelCode, threadOf(threadId, message.id));
  if (!places.has(place)) places.set(place, { live: new Map(), deleted: [] });
  const { live } = places.get(place);
  live.set(message.id, kept);
  where.set(`${server.key}\n${message.id}`, place);
  if (live.size > KEPT) {
    const [id, oldest] = live.entries().next().value;
    live.delete(id);
    where.delete(`${server.key}\n${id}`);
    forget(oldest);
  }
  for (const file of kept.files) if (!file.name || file.video) download(server.client, file);
}

export function edited(server, { messageId, content }) {
  const message = places.get(where.get(`${server.key}\n${messageId}`))?.live.get(messageId);
  if (message) message.lines = partsOf(content).lines;
}

export function deleted(server, { messageId }) {
  const id = `${server.key}\n${messageId}`;
  const place = places.get(where.get(id));
  const message = place?.live.get(messageId);
  if (!message) return;
  where.delete(id);
  place.live.delete(messageId);
  message.deletedAt = Date.now();
  place.deleted.push(message);
  if (place.deleted.length > DELETED) forget(place.deleted.shift());
}

// Takes the newest deleted message here that `matches` (any, without one),
// or null. It leaves memory on the spot so it's only sniped once; its
// copies stay until `forget`, so they can be uploaded again first.
export function take(server, code, thread, matches = () => true) {
  const deleted = places.get(placeOf(server, code, thread))?.deleted ?? [];
  const i = deleted.findLastIndex(matches);
  return i < 0 ? null : deleted.splice(i, 1)[0];
}

// A kept file's link for posting it again, or null without a copy.
export async function linkOf(client, file) {
  const copy = file.copy;
  if (!copy) return null;
  try {
    return await client.upload(copy.buffer, copy.filename, copy.mime, { file: !!file.name });
  } catch (err) {
    console.warn(`[snipe] Couldn't upload ${copy.filename} again: ${err.message}`);
    return null;
  }
}

// Remembers the messages a snipe was posted as, so whoever was sniped can
// delete them.
export function posted(server, code, sniped, ids) {
  const post = { server, code, userId: sniped.userId, name: sniped.name, ids };
  for (const id of ids) if (id) posts.set(id, post);
  while (posts.size > POSTS) posts.delete(posts.keys().next().value);
}

// The snipe a message id belongs to (any of its messages), or null.
export const postOf = (server, id) => (posts.get(id)?.server === server ? posts.get(id) : null);

export const unpost = (post) => post.ids.forEach((id) => posts.delete(id));
