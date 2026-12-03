# ?snipe (removed)

`?snipe` showed the last deleted message where it was typed. It shipped in
three commits on `main` (`52b242b`, `f808eed`, `d6e6397`, 2 Dec 2026) and
was taken out afterwards. This file is everything needed to bring it back
exactly: what it did and why, what Haven does that shaped it, and the full
patch at the end.

## Bringing it back

The quickest way, while the history is there:

```bash
git diff 777133d d6e6397 > snipe.patch
git apply --3way snipe.patch
```

`777133d` is the commit just before it, so that diff is the feature and
nothing else. Otherwise apply the patch at the end of this file (same
diff). If the code has moved on since, use the behaviour below as the spec
and the patch as the reference. One piece of it stayed in the code when
the rest was removed: `replyTo` in a command's context (src/router.js),
the id of the message a command replies to, kept for future commands.

## What it did

### Commands

- `?snipe`: the newest deleted message where it's typed.
- `?snipe <user>`: that person's newest deleted message there. Found with
  `findTarget` and the place's member list; someone the member list can't
  find (in a DM, or gone since) is matched by the display name they had
  when they posted. Replies: `There's nothing to snipe here.`,
  `**<name>** has nothing to snipe here.`, or
  `I can't find anyone called **<query>** here.`
- `?snipe delete`, as a reply to a snipe: deletes it, only for the person
  who was sniped (see Deleting a snipe).
- Category `fun`, usage `['', '<user>', 'delete']`, 5sec cooldown,
  `dm: true` (works in DMs and group DMs). Description: "the last deleted
  message here, or someone's; reply `delete` to a snipe of yours to take
  it down". Listed in commands/index.js right after `blowup`.
- README row (after `?blowup`): "the last deleted message where it's
  typed (a channel, a thread, or a DM or group DM), or that person's, with
  its pictures and videos (up to 50 MB); whoever was sniped can reply
  `?snipe delete` to take it down. Kept in memory only and forgotten once
  sniped, and a restart forgets them all | 5sec".

### Where messages are kept (src/snipes.js)

- Everything is in memory only. Nothing goes in `havoc.db` or on disk, and
  a restart forgets it all (owner's call).
- Every message Havoc can read is kept until it's deleted: server
  channels, threads, DMs and group DMs (DMs arrive already decrypted).
  Havoc's own messages and webhooks aren't (haven.js never emits them as
  `message`).
- A "place" is server + channel or DM code + thread. A thread message's
  thread is its `threadId`; a message whose `threadId` is its own id (a
  forum topic's first message) belongs to the forum itself
  (`threadOf(threadId, messageId)`). `?snipe` looks only in the place it's
  typed: a snipe in a thread shows that thread's deletions, in the channel
  only the channel's.
- An index (server + message id → place) finds a message from Haven's
  `message-deleted` and `message-edited` events, which carry only its id
  (plus the channel code).
- Limits: the last **2,000** messages per place (oldest forgotten first),
  the last **50** deleted per place.
- Edits update the kept text (files stay as first posted). In a DM the
  edit's content is encrypted, so haven.js opens it first with
  `encryption.open(dm, { id, user_id, content })` and emits `text-edited`.
- **Sniping takes the message out of memory on the spot** (owner's
  request), so it's only ever sniped once and the next `?snipe` shows the
  one before it. Its file copies are released right after they're
  uploaded again.

### Pictures and videos

- **Haven hides a deleted message's files before it announces the
  delete**: since Haven commit `6ec4c74d` (March 2026) `delete-message`
  moves the author's attachments to `uploads/deleted-attachments`, which
  is never served, and only then broadcasts `message-deleted`. So a
  snipe can't use the original link: Havoc downloads each picture and
  video **as it's posted** and uploads it again when sniped.
- Copies are kept in RAM as Buffers. Pictures stay as they are; one over
  **10 MB** is shrunk (sharp, `animated: true`, `.rotate()`, inside
  4096×4096, WebP quality 85), but **GIFs are never converted** (owner's
  rule). Videos (`.mp4 .webm .mov .m4v .ogv`, what Haven plays) up to
  **50 MB** are kept; bigger ones, and every other file, keep just their
  name. All copies share a **256 MB** budget, oldest dropped first. The
  VM has 1 GB of RAM, so this is the number to lower if memory is tight.
- A picture deleted before its download finished, or dropped by the
  budget, shows `🖼️ A picture that couldn't be kept`; a video or file
  without a copy shows `🎬 name.mp4` / `📎 name.zip`.
- A picture that was **linked** rather than uploaded (a GIF from Haven's
  picker posts its https link) stays up after the delete, so in a channel
  it's shown as the embed picture as it is (a line matching
  `https://….(gif|png|jpe?g|webp)` that byline's `picture()` accepts).
- **In a DM, Haven encrypts the file itself** with the conversation's key
  and writes `e2e-img:<mime>:/uploads/x` (pictures, optionally after
  `spoiler-img:`) or `e2e-file:{"mime","size","url","name"}` (other files)
  instead of the plain lines. Those are kept **still encrypted**, never
  shrunk, uploaded again through `/api/upload-file`, and posted back as the
  same kind of line with the new link. The snipe goes back into the same
  DM, so everyone there opens it with the same key. (Before this, a DM
  snipe showed "[Encrypted image: unable to decrypt]".)
- Uploading again: pictures through `/api/upload` (field `image`, which
  only takes real jpeg/png/gif/webp), videos and encrypted files through
  `/api/upload-file` (field `file`), which returns `{ url, originalName,
  fileSize, isImage, mimetype }`. haven.js's `upload()` took a
  `{ file: true }` option for the second.

### What a snipe looks like

**In a channel or thread**: one message, an embed, as a reply to the command.

- Top-left: the person's picture and `Name (id)`, e.g. `Sam (123456)`,
  with the stripe in their name's role colour (`byline` in
  src/byline.js). The id is what `?snipe delete` reads back.
- Description: the text (attachment lines and linked pictures taken out,
  cut at 3,500 characters), then any `🎬` / `📎` / `🖼️` notes, a blank
  line, and `Deleted <t:…:R>` (Haven's relative timestamp; it renders in
  descriptions, not in footers).
- The first picture is the embed's `image`; each further one gets an
  image-only embed of its own in the same colour (10 embeds at most).
- Footer on the last embed (footers are plain text):
  `Tip: The author of this message may reply with ?snipe delete and this message will get deleted.`
- Videos go in the **same message as its text** (`[file:name](/uploads/x|12.3 MB)`
  lines), so one delete removes everything. Haven draws a message's text
  above its embeds, so the video sits above the embed (owner's pick, over
  a separate message after it that a restart would orphan). Haven embeds
  only take `image` and `thumbnail`, never video.

**In a DM or group DM**: plain text only (owner's rule). Haven only
encrypts a message's text; an embed would go to the server in plain and
leave the deleted DM's text readable there. One message, never split
(text cut at 1,000 characters):

```
**Sam** (123456) · Deleted <t:…:R>
their text
🎬 notes, if any
e2e-img:image/png:/uploads/new.png      (or /uploads/new.png)
e2e-file:{…"url":"/uploads/new.mp4"…}   (or [file:…](…|…))
-# Tip: The author of this message may reply with ?snipe delete and this message will get deleted.
-# 🔒 Message was sent as plain text so it's encrypted
```

Haven shows each picture or file line inside longer text as the picture
or a video player. `-# ` makes a line small grey text.

### Deleting a snipe

Restart-proof with nothing stored (owner's idea): the snipe carries the
sniped person's id.

1. `?snipe delete` without replying: `Reply to the snipe of your message with \`?snipe delete\` to delete it.`
2. Havoc fetches the replied-to message (`client.messageById(code, id)`;
   Haven's history includes a bot message's embeds), opening it first in
   a DM (`client.encryption.open(dm, message)`).
3. It must be Havoc's own message and a snipe: the last embed's footer
   starts with `Tip: The author of this message may reply with`, or in a
   DM the text holds `-# Tip: The author…`. The id comes from
   `/^(.*) \((\d+)\)$/` on the embed author's name, or
   `/^\*\*(.*)\*\* \((\d+)\) · /` on the DM text. Otherwise:
   `That isn't a snipe. Reply to the snipe of your message instead.`
4. The id must be the replier's. Anyone else gets one of these at random
   (owner picked two), then `(only **<name>** can delete that snipe)`:
   - `🚫 Nice try, but you can't cover up someone else's crimes.`
   - `🙅 That's not your mess to clean up.`
5. Havoc deletes the snipe (`client.deleteMessage(code, id)`); if Haven
   refuses: `I couldn't delete that snipe.` Command names and `delete` are
   case-insensitive (`?Snipe DELETE` works).

### Haven events and fields it used

- `new-message` / `new-thread-message`: the message has `id`, `user_id`,
  `username`, `avatar`, `content`, `reply_to`.
- `message-deleted`: `{ channelCode, messageId }`. haven.js emitted it as
  `deleted`.
- `message-edited`: `{ channelCode, messageId, userId, content, editedAt }`.
  haven.js kept emitting `edited` (id only, which `edit()` waits on) and
  added `text-edited` with the opened content.
- Attachment lines in a message's text (src/attachments.js): `/uploads/x`,
  `spoiler-img:/uploads/x`, `[file:name](/uploads/x|size)`, and in DMs the
  `e2e-img:` / `e2e-file:` forms. `partsOf(content)` returned
  `{ files: [{ path, name, mime?, sealed?, meta? }], lines }`;
  `attachmentsOf` (used by ?blowup and ?pfp) was rebuilt on it and left
  encrypted files out.
- byline.js exported its `picture()` check for the linked pictures.

### Tested

Against a fake client: pictures, a GIF, a 14.5 MB picture (shrunk to
2.8 MB WebP), 3 MB and 60 MB videos, a GIF picker link, a zip, edits, DMs,
threads, a forum topic, sniping twice, every `?snipe delete` case, and
encrypted DM pictures and videos (a 20 MB one kept byte for byte). Live on
the demo Haven (code at `f808eed`): `?snipe` and `?snipe delete` worked in
a channel (embed, role colour, timestamp, footer) and in a group DM
(encrypted text with both footers). The id check and the encrypted DM
pictures (`d6e6397`) weren't tried live before the feature was removed.

## Its commits

The three commits on `main` that made it, oldest first, with their full
messages. `git show <hash>` shows each one's changes.

### `52b242b` ?snipe shows the last deleted message in a channel, or someone's

2026-12-02, full hash `52b242baf208072d9d4c05ee433521197719e204`

```text
?snipe shows the last deleted message in a channel, or someone's

Every message in a server channel is kept in memory until it's
deleted, then among the last 50 deleted there; a restart forgets them
all. ?snipe posts the newest in an embed with the author's picture and
name in the corner and the stripe in their name colour, then the text,
"Deleted <t:...:R>" and a footer tip. ?snipe <user> picks theirs.

Haven moves a deleted message's files out of reach before it announces
the delete, so pictures and videos are downloaded as they're posted
and uploaded again when sniped: pictures as they are (shrunk to WebP
past 10 MB, GIFs never), and videos up to 50 MB as their own message
right after the embed, where Haven plays them. Bigger videos and other
files show their name. Copies share a 256 MB budget, oldest dropped
first, and each channel keeps its last 2,000 messages. GIF picker
links stay up, so they're shown as they are.

Commands now get replyTo, the id of the message they reply to. Whoever
was sniped can reply ?snipe delete to the snipe to delete it, which
also forgets the message so it can't be sniped again. Anyone else gets
a joke, and someone who didn't reply is told how.
```

### `f808eed` ?snipe works in threads and DMs, and forgets a message once sniped

2026-12-02, full hash `f808eed6b9c07cc78c733f00e584cf827fe41f6a`

```text
?snipe works in threads and DMs, and forgets a message once sniped

A sniped message leaves memory on the spot, and its copies go as soon
as they're uploaded again, so the next ?snipe shows the one before it.

Messages are kept per place: a channel, each thread in it, and each DM
or group DM, which ?snipe now runs in. A forum topic's first message
counts as the forum's. In a DM the snipe is text, since only a
message's text is end-to-end encrypted and an embed would reach the
server unencrypted, ending with the delete tip and a note that it was
sent encrypted. Edits in DMs are opened like new messages. ?snipe
<name> also matches the name someone had, for people the member list
can't find.
```

### `d6e6397` ?snipe delete works after a restart, and DM pictures come back encrypted

2026-12-02, full hash `d6e63979ef492484961193a61eedd0046299f282`

```text
?snipe delete works after a restart, and DM pictures come back encrypted

Every snipe shows the sniped person's id beside their name ("Sam (123)"
in the embed's corner, "**Sam** (123)" in a DM). ?snipe delete fetches
the message it replies to from Haven, opened first in a DM, checks it's
one of Havoc's snipes and reads the id off it, so it works after a
restart with nothing remembered. A snipe's videos are now in the same
message, above the embed in a channel, so one delete removes it all.

In a DM Haven encrypts the picture or file itself with the
conversation's key and writes it as an e2e-img: or e2e-file: line,
which Havoc didn't recognise, so a sniped DM picture couldn't be
decrypted. Those files are now kept as they are, still encrypted, and
posted back the same way with a new link, which everyone in that DM
can open. Encrypted pictures are never shrunk.
```

## The patch

`git diff 777133d d6e6397`: applies to the code as it was at `777133d`.

````diff
diff --git a/README.md b/README.md
index 49819e8..e6bbfd9 100644
--- a/README.md
+++ b/README.md
@@ -15,6 +15,7 @@ any number of servers at once and answers messages that start with a prefix
 | `?safe` | move things between your Backpack and your safe, or sell from the safe | 5sec |
 | `?give <user> <amount>` / `?give <user> <item> [amount\|all]` (also `?zelle`) | give someone cash, or items from your Backpack; they get a ping | 5sec |
 | `?blowup [@user]` | "explodes" a picture: the first attached image, else the named user's, else yours | 15sec |
+| `?snipe [user]` | the last deleted message where it's typed (a channel, a thread, or a DM or group DM), or that person's, with its pictures and videos (up to 50 MB); whoever was sniped can reply `?snipe delete` to take it down. Kept in memory only and forgotten once sniped, and a restart forgets them all | 5sec |
 | `?id [@user]` | a Haven user id | 1hr |
 | `?cooldown` | **admin**: list cooldowns, `?cooldown <command> <X><sec\|min\|hr>` to override one on this server, `?cooldown reset <command>` to remove it | none |
 | `?remote [server]` | **admin**: run your commands as if on another server (replies still come here); alone, turns it off | none |
diff --git a/src/attachments.js b/src/attachments.js
index ee6f843..c26e5b0 100644
--- a/src/attachments.js
+++ b/src/attachments.js
@@ -2,16 +2,43 @@
 //   /uploads/abc.png                        a picture
 //   spoiler-img:/uploads/abc.png            a spoilered picture
 //   [file:name.zip](/uploads/abc.zip|2 MB)  any other file
-const ATTACHMENT_RE = /^(?:spoiler-img:)?(\/uploads\/\S+)$|^\[file:[^\]]*\]\((\/uploads\/[^|)]+)(?:\|[^)]*)?\)$/;
+// In a DM the file itself is encrypted with the conversation's key:
+//   e2e-img:image/png:/uploads/abc.png      a picture
+//   e2e-file:{"mime","size","url","name"}  any other file
+const ATTACHMENT_RE = /^(?:spoiler-img:)?(\/uploads\/\S+)$|^\[file:([^\]]*)\]\((\/uploads\/[^|)]+)(?:\|[^)]*)?\)$/;
+const SEALED_PICTURE_RE = /^(?:spoiler-img:)?e2e-img:(image\/[\w.+-]+):(\/uploads\/[\w\-.]+)$/i;
 
-// A message's attachment paths, and the rest of its text on one line.
-export function attachmentsOf(content) {
-  const paths = [];
-  const text = [];
+// One line's attachment, or null.
+function attachmentOf(line) {
+  const m = ATTACHMENT_RE.exec(line);
+  if (m) return m[1] ? { path: m[1], name: null } : { path: m[3], name: m[2] };
+  const p = SEALED_PICTURE_RE.exec(line);
+  if (p) return { path: p[2], name: null, mime: p[1], sealed: true };
+  if (!line.startsWith('e2e-file:')) return null;
+  try {
+    const meta = JSON.parse(line.slice('e2e-file:'.length));
+    return typeof meta?.url === 'string' && meta.url.startsWith('/uploads/') ? { path: meta.url, name: String(meta.name ?? 'file'), mime: meta.mime, sealed: true, meta } : null;
+  } catch {
+    return null;
+  }
+}
+
+// A message's attachments as { path, name } (a picture has no name; an
+// encrypted one is `sealed`, with its `mime`) and the rest of its lines.
+export function partsOf(content) {
+  const files = [];
+  const lines = [];
   for (const line of String(content || '').split('\n')) {
-    const m = ATTACHMENT_RE.exec(line.trim());
-    if (m) paths.push(m[1] || m[2]);
-    else text.push(line);
+    const file = attachmentOf(line.trim());
+    if (file) files.push(file);
+    else lines.push(line);
   }
-  return { paths, text: text.join(' ') };
+  return { files, lines };
+}
+
+// A message's attachment paths (encrypted ones left out), and the rest of
+// its text on one line.
+export function attachmentsOf(content) {
+  const { files, lines } = partsOf(content);
+  return { paths: files.filter((f) => !f.sealed).map((f) => f.path), text: lines.join(' ') };
 }
diff --git a/src/byline.js b/src/byline.js
index e1b5a25..9f199fb 100644
--- a/src/byline.js
+++ b/src/byline.js
@@ -22,7 +22,7 @@ export async function ownerByline(client, embed) {
 // A picture Haven takes in an embed, or null: one of its /uploads/ files or
 // an https link, as its own check has it. Haven refuses the whole message
 // over a picture it doesn't take, so anything else is left out.
-function picture(url) {
+export function picture(url) {
   if (typeof url !== 'string' || !url || url.length > 512) return null;
   if (url.startsWith('/uploads/')) {
     const parts = url.slice('/uploads/'.length).split('/');
diff --git a/src/commands/index.js b/src/commands/index.js
index c50f73d..0f7da36 100644
--- a/src/commands/index.js
+++ b/src/commands/index.js
@@ -27,6 +27,7 @@ import top from './top.js';
 import bet from './bet.js';
 import mp from './mp.js';
 import blowup from './blowup.js';
+import snipe from './snipe.js';
 import id from './id.js';
 import cooldown from './cooldown.js';
 import botchannel from './botchannel.js';
@@ -47,4 +48,4 @@ import logs from './logs.js';
 import link from './link.js';
 import embeds from './embeds.js';
 
-export default [help, cat, dog, fox, duck, funfact, reddit, dadjoke, advice, pokemon, fish, mine, hunt, crew, daily, wheel, lottery, hangman, money, charm, value, transactions, sell, safe, give, shop, top, gdp, bet, mp, blowup, id, remind, snooze, cooldown, botchannel, nsfw, energy, remote, pfp, status, consoleCommand, deleteCommand, keys, logs, embeds, link];
+export default [help, cat, dog, fox, duck, funfact, reddit, dadjoke, advice, pokemon, fish, mine, hunt, crew, daily, wheel, lottery, hangman, money, charm, value, transactions, sell, safe, give, shop, top, gdp, bet, mp, blowup, snipe, id, remind, snooze, cooldown, botchannel, nsfw, energy, remote, pfp, status, consoleCommand, deleteCommand, keys, logs, embeds, link];
diff --git a/src/commands/snipe.js b/src/commands/snipe.js
new file mode 100644
index 0000000..227e070
--- /dev/null
+++ b/src/commands/snipe.js
@@ -0,0 +1,116 @@
+// ?snipe: the newest deleted message where it's typed (a channel, a thread,
+// or a DM or group DM), or someone's (src/snipes.js), with its pictures and
+// videos, all in one message. In a channel it's an embed with their name,
+// picture and colour; DM replies stay text, since only a message's text is
+// end-to-end encrypted. Their id is shown beside their name, so whoever was
+// sniped can reply `?snipe delete` to it to take it down, restarts or not.
+import { findTarget } from '../members.js';
+import { byline, picture } from '../byline.js';
+import { threadOf, take, forget, linkOf } from '../snipes.js';
+import { pick } from '../gather.js';
+
+// Someone trying to delete a snipe of someone else's message.
+const NOT_YOURS = [
+  "🚫 Nice try, but you can't cover up someone else's crimes.",
+  "🙅 That's not your mess to clean up.",
+];
+// A picture that was linked rather than uploaded (a GIF from the picker),
+// which stays up when the message goes.
+const LINKED = /^https:\/\/\S+\.(gif|png|jpe?g|webp)(\?\S*)?$/i;
+const size = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
+const stamp = (ms) => Math.ceil(ms / 1000);
+const TIP = 'Tip: The author of this message may reply with';
+
+// Whose snipe one of Havoc's messages is, as { id, name } from the
+// "Sam (123)" at its top, or null when it isn't a snipe. `text` is its
+// text, opened first in a DM.
+function ownerOf(snipe, text) {
+  const embed = snipe.embeds?.[0];
+  const isSnipe = embed ? snipe.embeds.at(-1).footer?.text?.startsWith(TIP) : text.includes(`-# ${TIP}`);
+  const top = embed ? /^(.*) \((\d+)\)$/.exec(embed.author?.name ?? '') : /^\*\*(.*)\*\* \((\d+)\) · /.exec(text);
+  return isSnipe && top ? { id: Number(top[2]), name: top[1] } : null;
+}
+
+export default {
+  name: 'snipe',
+  category: 'fun',
+  usage: ['', '<user>', 'delete'],
+  description: "the last deleted message here, or someone's; reply `delete` to a snipe of yours to take it down",
+  cooldown: 5_000,
+  dm: true,
+  async run({ prefix, args, message, channel, threadId, dm, home, replyTo, reply, replyParts }) {
+    const code = dm?.code ?? channel.code;
+    if (args.length === 1 && args[0].toLowerCase() === 'delete') {
+      if (!replyTo) return reply(`Reply to the snipe of your message with \`${prefix}snipe delete\` to delete it.`);
+      const snipe = await home.client.messageById(code, replyTo);
+      const text = snipe && dm ? await home.client.encryption.open(dm, snipe).catch(() => null) : snipe?.content;
+      const owner = snipe?.user_id === home.client.user.id ? ownerOf(snipe, text ?? '') : null;
+      if (!owner) return reply("That isn't a snipe. Reply to the snipe of your message instead.");
+      if (owner.id !== message.user_id) return reply(`${pick(NOT_YOURS)} (only **${owner.name}** can delete that snipe)`);
+      if (!(await home.client.deleteMessage(code, replyTo))) return reply("I couldn't delete that snipe.");
+      return;
+    }
+
+    // Someone the member list doesn't have (in a DM, or gone since) is
+    // matched by the name they had.
+    let found = null;
+    let matches;
+    if (args.length) {
+      found = await findTarget((name) => home.client.findMember(name, code), args);
+      const name = found.query.toLowerCase();
+      matches = found.member ? (m) => m.userId === found.member.id : (m) => m.name.toLowerCase() === name;
+    }
+    const sniped = take(home.key, code, threadOf(threadId, message.id), matches);
+    if (!sniped) {
+      if (!found) return reply("There's nothing to snipe here.");
+      return reply(found.member ? `**${found.member.name}** has nothing to snipe here.` : `I can't find anyone called **${found.query}** here.`);
+    }
+
+    const pictures = [];
+    const videos = [];
+    const notes = [];
+    for (const file of sniped.files) {
+      const link = await linkOf(home.client, file);
+      if (!link) {
+        notes.push(file.name ? `${file.video ? '🎬' : '📎'} ${file.name}` : "🖼️ A picture that couldn't be kept");
+      } else if (file.sealed) {
+        // Still encrypted with this DM's key, so it goes back the way Haven's app sent it.
+        if (file.name) videos.push(`e2e-file:${JSON.stringify({ ...file.meta, url: link })}`);
+        else pictures.push(`e2e-img:${file.mime}:${link}`);
+      } else if (file.name) {
+        videos.push(`[file:${file.name.replace(/[\]\n]/g, '')}](${link}|${size(file.size)})`);
+      } else {
+        pictures.push(link);
+      }
+    }
+    forget(sniped);
+
+    const deleted = `Deleted <t:${stamp(sniped.deletedAt)}:R>`;
+    const tip = `${TIP} ${prefix}snipe delete and this message will get deleted.`;
+    if (dm) {
+      // One message under Haven's 2,000 characters, so it's never split.
+      // Pictures and videos go on lines of their own, which Haven shows as
+      // the picture or a video player.
+      const text = sniped.lines.join('\n').trim().slice(0, 1_000);
+      const lines = [`**${sniped.name}** (${sniped.userId}) · ${deleted}`, text, ...notes, ...pictures, ...videos, `-# ${tip}`, "-# 🔒 Message was sent as plain text so it's encrypted"];
+      return home.client.send(code, lines.filter(Boolean).join('\n'), { replyTo: message.id, threadId });
+    }
+
+    const text = sniped.lines.filter((line) => {
+      const url = line.trim();
+      if (!LINKED.test(url) || !picture(url)) return true;
+      pictures.push(url);
+      return false;
+    }).join('\n').trim();
+    const body = [text.slice(0, 3_500), ...notes].filter(Boolean).join('\n');
+    const top = await byline(home.client, { id: sniped.userId, name: `${sniped.name} (${sniped.userId})`, avatar: sniped.avatar }, code);
+    // Past the first picture, each gets an embed of its own (10 at most).
+    const embeds = [
+      { ...top, description: body ? `${body}\n\n${deleted}` : deleted, ...(pictures[0] && { image: { url: pictures[0] } }) },
+      ...pictures.slice(1, 10).map((url) => ({ ...(top.color !== undefined && { color: top.color }), image: { url } })),
+    ];
+    embeds.at(-1).footer = { text: tip };
+    // Videos are the message's text, which Haven shows above its embeds.
+    return replyParts({ content: videos.join('\n'), embeds });
+  },
+};
diff --git a/src/haven.js b/src/haven.js
index ef09b6f..48b535a 100644
--- a/src/haven.js
+++ b/src/haven.js
@@ -159,7 +159,14 @@ export class HavenClient extends EventEmitter {
       this.incoming(channelCode, message, threadId);
     });
 
-    this.socket.on('message-edited', (e) => this.emit('edited', e?.messageId));
+    this.socket.on('message-edited', async (e) => {
+      this.emit('edited', e?.messageId);
+      // The new text for ?snipe, opened first in a DM like a new message.
+      const dm = this.dmChannels.get(e?.channelCode);
+      const content = dm ? await this.encryption.open(dm, { id: e.messageId, user_id: e.userId, content: e.content }).catch(() => null) : e?.content;
+      if (typeof content === 'string') this.emit('text-edited', { ...e, content });
+    });
+    this.socket.on('message-deleted', (e) => { if (e?.messageId) this.emit('deleted', e); });
     this.socket.on('status-updated', (s) => this.emit('status', s));
     // A click on one of Havoc's buttons or a pick from its dropdowns.
     this.socket.on('bot-interaction', (e) => { if (e?.interaction?.custom_id) this.emit('interaction', e); });
@@ -523,11 +530,11 @@ export class HavenClient extends EventEmitter {
   }
 
   // Uploads an image through the same endpoint the web app uses and
-  // returns its /uploads/ path.
-  async upload(buffer, filename, mime) {
+  // returns its /uploads/ path. With `file`, any file (a video) instead.
+  async upload(buffer, filename, mime, { file = false } = {}) {
     const form = new FormData();
-    form.append('image', new Blob([buffer], { type: mime }), filename);
-    const res = await fetch(`${this.url}/api/upload`, {
+    form.append(file ? 'file' : 'image', new Blob([buffer], { type: mime }), filename);
+    const res = await fetch(`${this.url}/api/upload${file ? '-file' : ''}`, {
       method: 'POST',
       headers: { Authorization: `Bearer ${this.token}` },
       body: form,
diff --git a/src/index.js b/src/index.js
index 2bef437..7c36c54 100644
--- a/src/index.js
+++ b/src/index.js
@@ -10,6 +10,7 @@ import commands from './commands/index.js';
 import { warmUp } from './wheel-gif.js';
 import { createReminders } from './reminders.js';
 import { createEmbeds } from './embeds.js';
+import * as snipes from './snipes.js';
 
 const PREFIX = process.env.PREFIX || 'h!';
 const DB_PATH = process.env.DB_PATH || new URL('../havoc.db', import.meta.url).pathname;
@@ -60,6 +61,10 @@ for (const server of servers) {
   server.client.on('warn', log(console.warn));
   server.client.on('error', (err) => console.error(`[${server.name}] ${err.message}`));
   server.client.on('message', (event) => router.handle(server, event));
+  // Every message is kept in memory for ?snipe until it's deleted (src/snipes.js).
+  server.client.on('message', (event) => snipes.keep(server, event));
+  server.client.on('text-edited', (event) => snipes.edited(server, event));
+  server.client.on('deleted', (event) => snipes.deleted(server, event));
   server.client.on('interaction', (event) => router.interact(server, event));
   server.client.on('interaction', (event) => reminders.clicked(server, event).catch((err) => console.error(`[${server.name}] Snoozing by button failed:`, err)));
   // Reminders that came due while this server was out of reach go off once
diff --git a/src/router.js b/src/router.js
index 602ba7c..fa3c996 100644
--- a/src/router.js
+++ b/src/router.js
@@ -129,6 +129,8 @@ export function createRouter({ prefix, commands, servers, db, cooldowns, reminde
         // The person running it, or null while remote: their id on this
         // server means someone else (or no one) on the other one.
         user: remote ? null : { id: userId, name: message.username, avatar: message.avatar },
+        // The id of the message this one is a reply to, or null.
+        replyTo: message.reply_to ?? null,
         findMember: (name) => server.client.findMember(name, remote ? undefined : channelCode),
         isGuest: (id) => server.client.isGuest(id, remote ? undefined : channelCode),
         // Resolves with this person's next message here that `accepts`
diff --git a/src/snipes.js b/src/snipes.js
new file mode 100644
index 0000000..f8af479
--- /dev/null
+++ b/src/snipes.js
@@ -0,0 +1,124 @@
+// ?snipe: every message is kept in memory until it's deleted, then among
+// the last few deleted where it was: a channel, a thread, or a DM or group
+// DM. Haven hides a deleted message's files before it says the message is
+// gone, so pictures and videos are downloaded as they're posted and
+// uploaded again when sniped. A sniped message is forgotten at once, files
+// and all, and a restart forgets everything.
+import sharp from 'sharp';
+import { partsOf } from './attachments.js';
+
+const KEPT = 2_000; // messages per place, the oldest forgotten first
+const DELETED = 50; // deleted messages per place
+const COPY_MAX = 50 * 1024 * 1024; // a bigger picture or video keeps just its name
+const SHRINK_OVER = 10 * 1024 * 1024; // pictures past this are shrunk, GIFs never
+// Every copy together: past this the oldest are dropped. Raise it on a
+// server with memory to spare.
+const BUDGET = 256 * 1024 * 1024;
+const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i; // the ones Haven plays
+
+// The thread a message is in, or null in the channel itself. A forum
+// topic's first message is its own thread, but it belongs to the forum.
+export const threadOf = (threadId, messageId) => (threadId && threadId !== messageId ? threadId : null);
+const placeOf = (server, code, thread) => `${server}\n${code}\n${thread ?? ''}`;
+// Place → { live: Map(id → message), deleted: [oldest first] }.
+const places = new Map();
+// Server and message id → its place, while it isn't deleted.
+const where = new Map();
+// Files holding a copy, oldest first, and their size together.
+const copies = new Set();
+let bytes = 0;
+
+function release(file) {
+  if (copies.delete(file)) bytes -= file.copy.buffer.length;
+  file.copy = null;
+  file.gone = true;
+}
+export const forget = (message) => message.files.forEach(release);
+
+// Downloads a picture or video while its link still works. Pictures stay
+// as they are unless huge (an encrypted one always does); anything over
+// COPY_MAX, or that can't be fetched, keeps just its name.
+async function download(client, file) {
+  try {
+    const res = await fetch(client.absoluteUrl(file.path));
+    if (!res.ok || Number(res.headers.get('content-length')) > COPY_MAX) return;
+    let buffer = Buffer.from(await res.arrayBuffer());
+    if (buffer.length > COPY_MAX || file.gone) return;
+    let mime = res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
+    let filename = file.name ?? file.path.split('/').pop();
+    if (!file.name && !file.sealed && mime !== 'image/gif' && buffer.length > SHRINK_OVER) {
+      buffer = await sharp(buffer, { animated: true }).rotate()
+        .resize(4096, 4096, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
+      mime = 'image/webp';
+      filename = filename.replace(/\.[^.]*$/, '.webp');
+    }
+    if (file.gone) return;
+    file.copy = { buffer, mime, filename };
+    file.size = buffer.length;
+    copies.add(file);
+    bytes += buffer.length;
+    while (bytes > BUDGET) release(copies.values().next().value);
+  } catch (err) {
+    console.warn(`[snipe] Couldn't keep ${file.path}: ${err.message}`);
+  }
+}
+
+// A new message anywhere Havoc can read (DMs arrive already opened).
+export function keep(server, { channelCode, message, threadId }) {
+  const { files, lines } = partsOf(message.content);
+  const kept = {
+    id: message.id, userId: message.user_id, name: message.username, avatar: message.avatar, lines,
+    files: files.map((f) => ({ ...f, video: !!f.name && VIDEO.test(f.name), copy: null })),
+  };
+  const place = placeOf(server.key, channelCode, threadOf(threadId, message.id));
+  if (!places.has(place)) places.set(place, { live: new Map(), deleted: [] });
+  const { live } = places.get(place);
+  live.set(message.id, kept);
+  where.set(`${server.key}\n${message.id}`, place);
+  if (live.size > KEPT) {
+    const [id, oldest] = live.entries().next().value;
+    live.delete(id);
+    where.delete(`${server.key}\n${id}`);
+    forget(oldest);
+  }
+  for (const file of kept.files) if (!file.name || file.video) download(server.client, file);
+}
+
+export function edited(server, { messageId, content }) {
+  const message = places.get(where.get(`${server.key}\n${messageId}`))?.live.get(messageId);
+  if (message) message.lines = partsOf(content).lines;
+}
+
+export function deleted(server, { messageId }) {
+  const id = `${server.key}\n${messageId}`;
+  const place = places.get(where.get(id));
+  const message = place?.live.get(messageId);
+  if (!message) return;
+  where.delete(id);
+  place.live.delete(messageId);
+  message.deletedAt = Date.now();
+  place.deleted.push(message);
+  if (place.deleted.length > DELETED) forget(place.deleted.shift());
+}
+
+// Takes the newest deleted message here that `matches` (any, without one),
+// or null. It leaves memory on the spot so it's only sniped once; its
+// copies stay until `forget`, so they can be uploaded again first.
+export function take(server, code, thread, matches = () => true) {
+  const deleted = places.get(placeOf(server, code, thread))?.deleted ?? [];
+  const i = deleted.findLastIndex(matches);
+  return i < 0 ? null : deleted.splice(i, 1)[0];
+}
+
+// A kept file's link for posting it again, or null without a copy. An
+// encrypted picture goes up as a file, as Haven's app sends it.
+export async function linkOf(client, file) {
+  const copy = file.copy;
+  if (!copy) return null;
+  try {
+    return await client.upload(copy.buffer, copy.filename, copy.mime, { file: !!file.name || !!file.sealed });
+  } catch (err) {
+    console.warn(`[snipe] Couldn't upload ${copy.filename} again: ${err.message}`);
+    return null;
+  }
+}
````
