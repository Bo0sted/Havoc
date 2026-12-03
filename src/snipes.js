// ?snipe: every message in a server channel is kept in memory until it's
// deleted, then among the last few deleted there. Haven hides a deleted
// message's files before it says the message is gone, so pictures and
// videos are downloaded as they're posted and uploaded again when sniped.
// Nothing is saved: a restart forgets it all.
import sharp from 'sharp';
import { partsOf } from './attachments.js';

const KEPT = 2_000; // messages per channel, the oldest forgotten first
const DELETED = 50; // deleted messages per channel
const POSTS = 500; // snipes that can still be deleted, the oldest forgotten first
const COPY_MAX = 50 * 1024 * 1024; // a bigger picture or video keeps just its name
const SHRINK_OVER = 10 * 1024 * 1024; // pictures past this are shrunk, GIFs never
// Every copy together: past this the oldest are dropped. Raise it on a
// server with memory to spare.
const BUDGET = 256 * 1024 * 1024;
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i; // the ones Haven plays

// Server key and channel code → { live: Map(id → message), deleted: [oldest first] }.
const channels = new Map();
// Files holding a copy, oldest first, and their size together.
const copies = new Set();
let bytes = 0;
// Havoc's snipe messages (embed and videos), id → { server, code, message }.
const posts = new Map();

const channelOf = (server, code) => {
  const key = `${server}\n${code}`;
  if (!channels.has(key)) channels.set(key, { live: new Map(), deleted: [] });
  return channels.get(key);
};

function release(file) {
  if (copies.delete(file)) bytes -= file.copy.buffer.length;
  file.copy = null;
  file.gone = true;
}
const forget = (message) => message.files.forEach(release);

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
    file.copy = { buffer, mime, filename };
    file.size = buffer.length;
    copies.add(file);
    bytes += buffer.length;
    while (bytes > BUDGET) release(copies.values().next().value);
  } catch (err) {
    console.warn(`[snipe] Couldn't keep ${file.path}: ${err.message}`);
  }
}

// A new message in a server channel (DMs are left alone).
export function keep(server, { channelCode, message, dm }) {
  if (dm) return;
  const { files, lines } = partsOf(message.content);
  const kept = {
    id: message.id, userId: message.user_id, name: message.username, avatar: message.avatar, lines,
    files: files.map((f) => ({ ...f, video: !!f.name && VIDEO.test(f.name), copy: null })),
  };
  const { live } = channelOf(server.key, channelCode);
  live.set(message.id, kept);
  if (live.size > KEPT) {
    const oldest = live.keys().next().value;
    forget(live.get(oldest));
    live.delete(oldest);
  }
  for (const file of kept.files) if (!file.name || file.video) download(server.client, file);
}

export function edited(server, { channelCode, messageId, content } = {}) {
  const message = channels.get(`${server.key}\n${channelCode}`)?.live.get(messageId);
  if (message && typeof content === 'string') message.lines = partsOf(content).lines;
}

export function deleted(server, { channelCode, messageId }) {
  const channel = channels.get(`${server.key}\n${channelCode}`);
  const message = channel?.live.get(messageId);
  if (!message) return;
  channel.live.delete(messageId);
  message.deletedAt = Date.now();
  channel.deleted.push(message);
  if (channel.deleted.length > DELETED) forget(channel.deleted.shift());
}

// The newest deleted message in a channel, or someone's, or null.
export function lastDeleted(server, code, userId) {
  const list = channels.get(`${server}\n${code}`)?.deleted ?? [];
  return list.findLast((m) => !userId || m.userId === userId) ?? null;
}

// A kept file's link for posting it again: uploaded the first time it's
// sniped, and again only if that upload has gone since. Null without a copy.
export async function linkOf(client, file) {
  const copy = file.copy;
  if (!copy) return null;
  if (file.uploaded && (await client.stillUploaded(file.uploaded))) return file.uploaded;
  try {
    file.uploaded = await client.upload(copy.buffer, copy.filename, copy.mime, { file: !!file.name });
    return file.uploaded;
  } catch (err) {
    console.warn(`[snipe] Couldn't upload ${copy.filename} again: ${err.message}`);
    return null;
  }
}

// Remembers the messages a snipe was posted as, so its author can delete it.
export function posted(server, code, message, ids) {
  for (const id of ids) if (id) posts.set(id, { server, code, message, ids });
  while (posts.size > POSTS) posts.delete(posts.keys().next().value);
}

// The snipe a message id belongs to (any of its messages), or null.
export const postOf = (server, id) => (posts.get(id)?.server === server ? posts.get(id) : null);

// A snipe deleted by its author: its messages are forgotten, and so is the
// deleted message, so it can't be sniped again.
export function unpost(post) {
  for (const id of post.ids) posts.delete(id);
  const channel = channels.get(`${post.server}\n${post.code}`);
  if (channel) channel.deleted = channel.deleted.filter((m) => m !== post.message);
  forget(post.message);
}
