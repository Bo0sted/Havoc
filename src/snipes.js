// ?snipe and ?esnipe: on a server where an admin turned sniping on (?snipe
// settings), every message is saved to disk as it arrives, with its edits
// as versions for ?esnipe and when it was deleted. Haven hides a deleted
// message's files before it says the message is gone, so pictures and
// videos are downloaded to disk as they're posted and uploaded again when
// sniped. Nothing is kept in memory, and nothing about a message (text,
// names, file paths) is printed.
// Everything lives in out/snipes (its own SQLite file and a folder of files
// per server, never havoc.db, so backups hold no chat) and is removed:
//   - when it's shown: a sniped message with its files and edits, an
//     esnipe'd edit history (the message stays, so it can still be sniped)
//   - 24 hours after it was posted (KEEP)
//   - on every launch (`open` wipes the folder first)
//   - for a whole server when sniping is turned off there (`clear`), which
//     also stops its downloads still running and deletes what they wrote
// Where sniping is off nothing reaches this file (src/index.js checks first).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, rmSync, renameSync, createWriteStream, openAsBlob } from 'node:fs';
import { unlink, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { partsOf } from './attachments.js';
import { IDLE } from './embeds.js';

const ROOT = new URL('../out/snipes/', import.meta.url).pathname;
const KEEP = 24 * 3_600_000; // everything goes this long after it was posted
const COPY_MAX = 50 * 1024 * 1024; // a bigger picture or video keeps just its name
const SHRINK_OVER = 10 * 1024 * 1024; // pictures past this are shrunk, GIFs never
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i; // the ones Haven plays
const TOO_BIG = Symbol('too big');

// The thread a message is in, or null in the channel itself. A forum
// topic's first message is its own thread, but it belongs to the forum.
export const threadOf = (threadId, messageId) => (threadId && threadId !== messageId ? threadId : null);
const folderOf = (server) => `${ROOT}files/${encodeURIComponent(server)}/`;
const quietly = (path) => path && unlink(path).catch(() => {});

let db;
let s;
// Downloads still running: file row id → { server, controller }.
const running = new Map();

// Wipes everything from before this launch, then starts empty. Called once
// at start-up, before any server connects.
export function open() {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });
  db = new DatabaseSync(`${ROOT}snipes.db`);
  db.exec(`
    CREATE TABLE messages (
      server TEXT NOT NULL, id INTEGER NOT NULL, code TEXT NOT NULL, thread TEXT NOT NULL,
      user_id INTEGER, name TEXT, avatar TEXT, lines TEXT NOT NULL, at INTEGER NOT NULL, posted INTEGER NOT NULL,
      edits INTEGER NOT NULL DEFAULT 0, edited_at INTEGER, deleted_at INTEGER,
      PRIMARY KEY (server, id)
    );
    CREATE INDEX messages_place ON messages (server, code, thread);
    CREATE INDEX messages_posted ON messages (posted);
    CREATE TABLE versions (server TEXT NOT NULL, message_id INTEGER NOT NULL, n INTEGER NOT NULL, lines TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (server, message_id, n));
    CREATE TABLE files (
      id INTEGER PRIMARY KEY, server TEXT NOT NULL, message_id INTEGER NOT NULL, path TEXT NOT NULL, name TEXT,
      mime TEXT, sealed INTEGER NOT NULL, meta TEXT, video INTEGER NOT NULL, stored TEXT, filename TEXT, size INTEGER
    );
    CREATE INDEX files_message ON files (server, message_id);
    CREATE TABLE pages (server TEXT NOT NULL, message_id INTEGER NOT NULL, shown TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (server, message_id));
  `);
  const q = (sql) => db.prepare(sql);
  s = {
    keep: q('INSERT OR IGNORE INTO messages (server, id, code, thread, user_id, name, avatar, lines, at, posted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    addFile: q('INSERT INTO files (server, message_id, path, name, mime, sealed, meta, video) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    stored: q('UPDATE files SET stored = ?, filename = ?, mime = ?, size = ? WHERE id = ?'),
    live: q('SELECT * FROM messages WHERE server = ? AND id = ? AND deleted_at IS NULL'),
    versionCount: q('SELECT COUNT(*) AS n FROM versions WHERE server = ? AND message_id = ?'),
    addVersion: q('INSERT OR REPLACE INTO versions (server, message_id, n, lines, at) VALUES (?, ?, ?, ?, ?)'),
    edited: q('UPDATE messages SET lines = ?, at = ?, edits = ?, edited_at = ? WHERE server = ? AND id = ?'),
    deleted: q('UPDATE messages SET deleted_at = ? WHERE server = ? AND id = ? AND deleted_at IS NULL'),
    newestDeleted: q('SELECT * FROM messages WHERE server = ? AND code = ? AND thread = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC'),
    newestEdited: q('SELECT * FROM messages WHERE server = ? AND code = ? AND thread = ? AND edited_at IS NOT NULL ORDER BY edited_at DESC'),
    versions: q('SELECT n, lines, at FROM versions WHERE server = ? AND message_id = ? ORDER BY n'),
    files: q('SELECT * FROM files WHERE server = ? AND message_id = ? ORDER BY id'),
    dropMessage: q('DELETE FROM messages WHERE server = ? AND id = ?'),
    dropVersions: q('DELETE FROM versions WHERE server = ? AND message_id = ?'),
    unedit: q('UPDATE messages SET edited_at = NULL WHERE server = ? AND id = ?'),
    dropFiles: q('DELETE FROM files WHERE server = ? AND message_id = ?'),
    expired: q('SELECT server, id FROM messages WHERE posted < ?'),
    keepPages: q('INSERT OR REPLACE INTO pages (server, message_id, shown, until) VALUES (?, ?, ?, ?)'),
    pages: q('SELECT shown FROM pages WHERE server = ? AND message_id = ? AND until > ?'),
    expirePages: q('DELETE FROM pages WHERE until <= ?'),
  };
  setInterval(sweep, 60_000).unref();
}

// A message row as the commands see it.
const asMessage = (row) => ({
  id: row.id, userId: row.user_id, name: row.name, avatar: row.avatar, lines: JSON.parse(row.lines),
  edits: row.edits, deletedAt: row.deleted_at,
});

// Removes a file from disk, stopping its download if it's still running.
function dropFile(file) {
  running.get(file.id)?.controller.abort();
  quietly(file.stored);
}

// Removes a message's files from disk and their rows.
function dropFilesOf(server, messageId) {
  for (const file of s.files.all(server, messageId)) dropFile(file);
  s.dropFiles.run(server, messageId);
}

// Removes a message from disk entirely: text, edits and files.
function drop(server, messageId) {
  dropFilesOf(server, messageId);
  s.dropVersions.run(server, messageId);
  s.dropMessage.run(server, messageId);
}

// Everything posted over KEEP ago, and esnipe pages nobody looked at for IDLE.
function sweep() {
  try {
    for (const { server, id } of s.expired.all(Date.now() - KEEP)) drop(server, id);
    s.expirePages.run(Date.now());
  } catch (err) {
    console.error('[snipe] Clearing out old messages failed:', err.message);
  }
}

// Downloads a picture or video to disk while its link still works.
// Pictures stay as they are unless huge (an encrypted one always does);
// anything over COPY_MAX, or that can't be fetched, keeps just its name. A
// file removed meanwhile stops at once and leaves nothing behind.
async function download(server, client, id, file) {
  const controller = new AbortController();
  running.set(id, { server, controller });
  const folder = folderOf(server);
  const part = `${folder}${randomUUID()}.part`;
  let done = null;
  try {
    mkdirSync(folder, { recursive: true });
    const res = await fetch(client.absoluteUrl(file.path), { signal: controller.signal });
    if (!res.ok || Number(res.headers.get('content-length')) > COPY_MAX) return void res.body?.cancel().catch(() => {});
    let size = 0;
    await pipeline(Readable.fromWeb(res.body), async function* (chunks) {
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > COPY_MAX) throw TOO_BIG;
        yield chunk;
      }
    }, createWriteStream(part), { signal: controller.signal });
    let mime = res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
    let filename = file.name ?? file.path.split('/').pop();
    done = part.replace(/\.part$/, '');
    if (!file.name && !file.sealed && mime !== 'image/gif' && size > SHRINK_OVER) {
      await sharp(part, { animated: true }).rotate()
        .resize(4096, 4096, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toFile(done);
      await unlink(part);
      size = (await stat(done)).size;
      mime = 'image/webp';
      filename = filename.replace(/\.[^.]*$/, '.webp');
    } else {
      renameSync(part, done);
    }
    // Removed while it was downloading (shown, expired or switched off): nothing stays.
    if (controller.signal.aborted || s.stored.run(done, filename, mime, size, id).changes === 0) quietly(done);
  } catch (err) {
    quietly(part);
    quietly(done);
    if (err !== TOO_BIG && !controller.signal.aborted) console.warn(`[snipe] Couldn't keep a file: ${err.message}`);
  } finally {
    running.delete(id);
  }
}

// A new message anywhere Havoc can read (DMs arrive already opened).
export function keep(server, { channelCode, message, threadId }) {
  const { files, lines } = partsOf(message.content);
  const now = Date.now();
  const thread = String(threadOf(threadId, message.id) ?? '');
  const added = s.keep.run(server.key, message.id, channelCode, thread, message.user_id, message.username ?? '', message.avatar ?? null, JSON.stringify(lines), now, now);
  if (!added.changes) return;
  for (const f of files) {
    const video = !!f.name && VIDEO.test(f.name);
    const id = Number(s.addFile.run(server.key, message.id, f.path, f.name ?? null, f.mime ?? null, f.sealed ? 1 : 0, f.meta ? JSON.stringify(f.meta) : null, video ? 1 : 0).lastInsertRowid);
    if (!f.name || video) download(server.key, server.client, id, f);
  }
}

// A new version of a kept message's text (files stay as first posted). An
// edit that only touched its files changes nothing.
export function edited(server, { messageId, content }) {
  const row = s.live.get(server.key, messageId);
  if (!row) return;
  const lines = JSON.stringify(partsOf(content).lines);
  if (lines === row.lines) return;
  const now = Date.now();
  if (!s.versionCount.get(server.key, messageId).n) s.addVersion.run(server.key, messageId, row.edits, row.lines, row.at);
  s.addVersion.run(server.key, messageId, row.edits + 1, lines, now);
  s.edited.run(lines, now, row.edits + 1, now, server.key, messageId);
}

export function deleted(server, { messageId }) {
  s.deleted.run(Date.now(), server.key, messageId);
}

// The first row from `rows` (newest first) that `matches`, or null.
function first(rows, matches) {
  for (const row of rows) {
    const message = asMessage(row);
    if (matches(message)) return message;
  }
  return null;
}

// Takes the newest deleted message here that `matches` (any, without one),
// or null. Its text and edits leave disk on the spot, so it's only sniped
// once; its files stay until `forget`, so they can be uploaded again first.
export function take(server, code, thread, matches = () => true) {
  const message = first(s.newestDeleted.iterate(server, code, String(thread ?? '')), matches);
  if (!message) return null;
  message.files = s.files.all(server, message.id).map((f) => ({
    ...f, sealed: !!f.sealed, video: !!f.video, meta: f.meta ? JSON.parse(f.meta) : null,
  }));
  s.dropVersions.run(server, message.id);
  s.dropMessage.run(server, message.id);
  return message;
}

// Removes a sniped message's files once they've been uploaded again.
export const forget = (server, message) => dropFilesOf(server, message.id);

// Takes the most recently edited message here that `matches`, with its
// versions, or null. Its history leaves disk; the message stays with its
// text now, so it can still be sniped, and its next edit starts a new history.
export function takeEdits(server, code, thread, matches = () => true) {
  const message = first(s.newestEdited.iterate(server, code, String(thread ?? '')), matches);
  if (!message) return null;
  message.versions = s.versions.all(server, message.id).map((v) => ({ n: v.n, lines: JSON.parse(v.lines), at: v.at }));
  s.dropVersions.run(server, message.id);
  s.unedit.run(server, message.id);
  return message;
}

// A kept file's link for posting it again, or null without a copy. It's
// read from disk as it's sent. An encrypted picture goes up as a file, as
// Haven's app sends it.
export async function linkOf(client, file) {
  if (!file.stored) return null;
  try {
    const blob = await openAsBlob(file.stored, { type: file.mime });
    return await client.upload(blob, file.filename, file.mime, { file: !!file.name || file.sealed });
  } catch (err) {
    console.warn(`[snipe] Couldn't upload a file again: ${err.message}`);
    return null;
  }
}

// A paged esnipe's pages, kept until IDLE passes without a look (its embed
// has ended by then), sniping is turned off, or Havoc restarts.
export function keepPages(server, messageId, shown) {
  s.keepPages.run(server, messageId, JSON.stringify(shown), Date.now() + IDLE);
}
export function pagesOf(server, messageId) {
  const row = s.pages.get(server, messageId, Date.now());
  if (!row) return null;
  const shown = JSON.parse(row.shown);
  keepPages(server, messageId, shown);
  return shown;
}

// Removes everything kept for a server at once: messages, edits, shown
// pages and files, stopping its downloads still running.
export function clear(server) {
  for (const entry of running.values()) if (entry.server === server) entry.controller.abort();
  for (const table of ['messages', 'versions', 'files', 'pages']) db.prepare(`DELETE FROM ${table} WHERE server = ?`).run(server);
  rmSync(folderOf(server), { recursive: true, force: true });
}
