// A minimal Haven client that signs in as a bot account: its token opens the
// same Socket.IO connection the web app uses, which joins every channel the
// account can read.
import { EventEmitter } from 'node:events';
import { io } from 'socket.io-client';
import { Encryption } from './encryption.js';
import { DMS_ON } from './dms.js';

// Haven drops an ordinary account's messages past 10 per 10 seconds, so
// posts wait their turn instead: at most SEND_MAX per SEND_WINDOW, with a
// little slack for messages that reach the server late.
const SEND_MAX = 9;
const SEND_WINDOW = 10_250;

// A failure whose reason is fine to show in chat.
const refusal = (reason) => Object.assign(new Error(reason), { reason });

// A message's text without zero-width spaces. Haven puts one after the @ of
// @everyone, @here and any @Role (role names match whatever the case, so
// "@admin" counts when there's an Admin role) from senders who may not ping
// everyone, so its echo of Havoc's own message can differ from what was sent.
const unzw = (text) => String(text ?? '').replace(/\u200B/g, '');

// A "#rrggbb" colour as a number, or null.
const colorOf = (hex) => {
  const rgb = /^#?([0-9a-f]{6})$/i.exec(hex ?? '')?.[1];
  return rgb ? parseInt(rgb, 16) : null;
};

// The colours someone's name shows in, as numbers: their member list role's
// (Haven puts the role they picked for their name there), with color2 the
// end of a gradient. Both null without a coloured role, color2 without a
// gradient.
const roleColors = (role) => {
  const color = colorOf(role?.color);
  return { color, color2: color === null ? null : colorOf(role?.color2) };
};

export class HavenClient extends EventEmitter {
  // `keyStore` is this server's encryption storage (db.keyStore), `uploads`
  // its saved upload links (db.uploadStore).
  constructor({ url, token }, keyStore, uploads) {
    super();
    this.url = url.replace(/\/+$/, '');
    this.token = token;
    this.user = null;
    this.socket = null;
    this.retryTimer = null;
    // Display name (lowercased) and id → { id, name, avatar, isGuest, color,
    // color2 }, filled from messages and member lists. isGuest and the colours
    // (their name's, see roleColors) are only known once the person has been
    // seen in a member list (messages don't carry them).
    this.members = new Map();
    // Server channels, code → { code, id, name }, and which of them are
    // forums; true once the list has arrived since connecting.
    this.serverChannels = new Map();
    this.forumChannels = new Set();
    this.channelsLoaded = false;
    // DMs and group DMs (not the DM with itself), code → { code, id, group,
    // partner }, where partner is the other person's id in a 1:1 DM.
    this.dmChannels = new Map();
    this.encryption = new Encryption(this, keyStore);
    // DM text is encrypted one message at a time, so it goes out in order.
    this.sealing = Promise.resolve();
    // Every message waiting for its echo listens for it (sendForEdit), and a
    // burst of reminders can be many at once; each stops listening when done.
    this.setMaxListeners(0);
    this.uploads = uploads;
    // Posts waiting to go out, and when the recent ones went.
    this.outbox = [];
    this.sentAt = [];
    this.outboxTimer = null;
  }

  // Socket.IO stops for good when Haven refuses the token or signs the bot
  // out (a new token was made or the bot was disabled), so this tries again
  // in a minute: enabling the bot again brings the same token back.
  retryLater() {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.socket.connect(), 60_000);
  }

  connect() {
    this.socket = io(this.url, {
      auth: { token: this.token },
      // Default transports (long-polling, then a websocket upgrade if the
      // server allows it), same as Haven's web app. Some servers sit behind a
      // proxy that doesn't pass websockets through, and polling still works there.
      reconnectionDelayMax: 30_000,
    });

    // Haven says who the token signs in as on every connect, before anything
    // else arrives.
    this.socket.on('session-info', (me) => {
      this.user = me;
      // Listing channels also joins their live rooms, so new messages
      // from all of them arrive on this socket.
      this.socket.emit('get-channels');
      this.encryption.start().catch((err) => this.emit('warn', `encryption: ${err.message}`));
      this.emit('ready', this.user);
    });
    this.encryption.listen(this.socket);

    this.socket.on('connect_error', (err) => {
      // Not active means Haven refused the token, rather than being out of reach.
      if (this.socket.active) return this.emit('warn', `connect error: ${err.message}`);
      this.emit('error', new Error(`Haven refused the bot token (${err.message}). Check the token in .env and that the bot is enabled. Trying again in a minute.`));
      this.retryLater();
    });

    this.socket.on('disconnect', (reason) => {
      this.channelsLoaded = false;
      this.emit('warn', `disconnected: ${reason}`);
      if (reason === 'io server disconnect') this.retryLater();
    });
    this.socket.on('error-msg', (msg) => this.emit('warn', `server: ${msg}`));

    // A channel created or joined later shows up as a fresh list; asking
    // again joins its room too.
    this.socket.on('channels-list', (channels) => {
      const server = (channels || []).filter((c) => !c.is_dm && !c.is_group && !c.is_self_dm);
      this.serverChannels = new Map(server.map((c) => [c.code, { code: c.code, id: c.id, name: c.name }]));
      this.forumChannels = new Set(server.filter((c) => c.is_forum).map((c) => c.code));
      this.dmChannels = new Map();
      for (const c of channels || []) if (c.is_dm) this.addDm(c);
      this.channelsLoaded = true;
      this.emit('channels', channels);
    });
    // A DM someone just started with Havoc (or Havoc with them), and a
    // group it just joined. Their first message can follow at once.
    this.socket.on('dm-opened', (c) => this.addDm(c));
    this.socket.on('group-dm-opened', (c) => {
      this.addDm({ ...c, is_group: 1 });
      this.socket.emit('get-channels');
    });
    this.socket.on('reactions-updated', (e) => {
      if (DMS_ON || !this.dmChannels.has(e?.channelCode)) this.emit('reactions', e);
    });

    // Who is online in a channel. Haven leaves isGuest out when it is false.
    this.socket.on('online-users', ({ channelCode, users }) => {
      for (const u of users || []) this.remember(u.id, u.username, u.avatar, !!u.isGuest, roleColors(u.role));
      this.emit('members', channelCode);
    });
    // After a full list, changes come as just the people who changed.
    this.socket.on('online-users-delta', ({ upsert }) => {
      for (const u of upsert || []) this.remember(u.id, u.username, u.avatar, !!u.isGuest, roleColors(u.role));
    });

    // Everyone in a channel, offline too (what @mention autocomplete uses),
    // findable by display name or login name. No avatars in this list.
    this.socket.on('channel-members', ({ channelCode, members }) => {
      for (const m of members || []) {
        this.remember(m.id, m.username);
        const entry = this.members.get(m.id);
        if (m.loginName && entry) {
          entry.login = m.loginName;
          this.members.set(m.loginName.toLowerCase(), entry);
        }
      }
      this.emit('channel-members', channelCode);
    });

    this.socket.on('user-profile', (p) => {
      if (p?.id == null) return;
      this.remember(p.id, p.displayName, p.avatar ?? null);
      this.emit('profile', p.id);
    });

    // In a forum every top-level message starts a topic, so a command posted
    // as a new topic is answered inside that topic, not with topics of its own.
    this.socket.on('new-message', ({ channelCode, message }) => {
      if (!message) return;
      const threadId = this.forumChannels.has(channelCode) ? message.id : null;
      this.incoming(channelCode, message, threadId);
    });

    this.socket.on('message-edited', async (e) => {
      this.emit('edited', e?.messageId);
      // The new text for ?esnipe, opened first in a DM like a new message
      // (and dropped unopened while DMs are off).
      const dm = this.dmChannels.get(e?.channelCode);
      if (dm && !DMS_ON) return;
      const content = dm ? await this.encryption.open(dm, { id: e.messageId, user_id: e.userId, content: e.content }).catch(() => null) : e?.content;
      if (typeof content === 'string') this.emit('text-edited', { ...e, content });
    });
    this.socket.on('message-deleted', (e) => { if (e?.messageId) this.emit('deleted', e); });
    this.socket.on('status-updated', (s) => this.emit('status', s));
    // A click on one of Havoc's buttons or a pick from its dropdowns, or a
    // form it opened sent back (type modal_submit, the form's custom_id).
    this.socket.on('bot-interaction', (e) => { if (e?.interaction?.custom_id) this.emit('interaction', e); });

    // Replies inside a forum topic, or in a thread on an ordinary message.
    this.socket.on('new-thread-message', ({ channelCode, parentId, message }) => {
      if (!message || !parentId) return;
      this.incoming(channelCode, message, parentId);
    });
  }

  seal(dm, text) {
    const sealed = this.sealing.then(() => this.encryption.seal(dm, text));
    this.sealing = sealed.catch(() => {});
    return sealed;
  }

  addDm(c) {
    if (!c?.code || c.is_self_dm) return;
    const partner = c.is_group ? null : c.dm_target?.id;
    if (!c.is_group && !partner) return;
    this.dmChannels.set(c.code, { code: c.code, id: c.id, group: !!c.is_group, partner });
  }

  // DM messages arrive encrypted and are opened first; one that can't be
  // read (or, in a group, isn't properly signed) is dropped, and so is every
  // one while DMs are off (src/dms.js). `dm` is the DM it came from, or
  // undefined in a server channel.
  async incoming(channelCode, message, threadId) {
    this.remember(message.user_id, message.username, message.avatar);
    const dm = this.dmChannels.get(channelCode);
    if (dm && !DMS_ON) return;
    if (dm) {
      const content = await this.encryption.open(dm, message).catch((err) => {
        this.emit('warn', `couldn't open a message in DM ${channelCode}: ${err.message}`);
        return null;
      });
      if (content === null) return;
      message = { ...message, content };
    }
    // Havoc's own messages are only watched for their ids (see sendForEdit)
    // and kept as recent chat for AI mode.
    if (message.user_id === this.user.id) return this.emit('own-message', { channelCode, message, threadId, dm });
    if (message.is_webhook) return;
    // A channel not in the list yet is skipped and the list refreshed
    // rather than guessed at.
    if (!dm && !this.serverChannels.has(channelCode)) {
      this.socket.emit('get-channels');
      return;
    }
    this.emit('message', { channelCode, message, threadId, dm });
  }

  // Posts in the channel, or inside a topic/thread when threadId is set.
  // Silent unless `silent: false` (a ping that should notify). In a DM the
  // text is encrypted first; if it can't be (or DMs are off), it isn't sent.
  // Resolves true once it has gone out (it may wait its turn, see
  // SEND_MAX), or false when it wasn't sent.
  async post(channelCode, fields, { replyTo, threadId, silent = true } = {}) {
    const dm = this.dmChannels.get(channelCode);
    if (dm && !DMS_ON) return false;
    if (dm) {
      try {
        fields = { ...fields, ...(await this.seal(dm, fields.content)) };
      } catch (err) {
        this.emit('warn', `couldn't encrypt a message for DM ${channelCode}, so it wasn't sent: ${err.message}`);
        return false;
      }
    }
    return new Promise((resolve) => {
      this.outbox.push(() => {
        if (threadId) {
          this.socket.emit('send-thread-message', { parentId: threadId, silent, ...fields, ...(replyTo && { replyTo }) });
        } else {
          this.socket.emit('send-message', { code: channelCode, silent, ...fields, ...(replyTo && { replyTo }) });
        }
        resolve(true);
      });
      this.flush();
    });
  }

  // Sends queued posts in order while the window has room, then waits for
  // the oldest one to leave it.
  flush() {
    if (this.outboxTimer) return;
    while (this.outbox.length) {
      const now = Date.now();
      this.sentAt = this.sentAt.filter((t) => now - t < SEND_WINDOW);
      if (this.sentAt.length >= SEND_MAX) {
        this.outboxTimer = setTimeout(() => { this.outboxTimer = null; this.flush(); }, this.sentAt[0] + SEND_WINDOW - now);
        return;
      }
      this.sentAt.push(now);
      this.outbox.shift()();
    }
  }

  // Sends a message and resolves with its id once Haven echoes it back
  // (null if it doesn't within a few seconds), so it can be edited later.
  // False when it wasn't sent at all (a DM that couldn't be encrypted).
  sendForEdit(channelCode, content, opts) {
    return this.postForEdit(channelCode, { content }, opts);
  }

  // sendForEdit for any fields post takes, such as embeds with no text.
  postForEdit(channelCode, fields, opts) {
    const content = unzw(fields.content);
    return new Promise((resolve) => {
      let timer;
      const done = (id) => { clearTimeout(timer); this.off('own-message', onOwn); resolve(id); };
      // Matched by what it replies to as well, so two identical messages
      // (two people playing at once) never get mixed up. Zero-width spaces
      // don't count (see unzw).
      const onOwn = ({ channelCode: code, message: m }) => {
        if (code === channelCode && unzw(m.content) === content && (!opts?.replyTo || m.reply_to === opts.replyTo)) done(m.id);
      };
      this.on('own-message', onOwn);
      // The wait starts once it has actually gone out, not while it's queued.
      this.post(channelCode, fields, opts).then((sent) => {
        if (!sent) return done(false);
        timer = setTimeout(() => done(null), 5000);
      });
    });
  }

  // Edits one of Havoc's messages. Resolves true once Haven confirms it,
  // false if it doesn't (e.g. the server took away editing own messages).
  async edit(channelCode, messageId, content) {
    const dm = this.dmChannels.get(channelCode);
    if (dm && !DMS_ON) return false;
    if (dm) {
      try {
        ({ content } = await this.seal(dm, content));
      } catch (err) {
        this.emit('warn', `couldn't encrypt an edit for DM ${channelCode}: ${err.message}`);
        return false;
      }
    }
    return new Promise((resolve) => {
      const done = (ok) => { clearTimeout(timer); this.off('edited', onEdited); resolve(ok); };
      const onEdited = (id) => { if (id === messageId) done(true); };
      const timer = setTimeout(() => done(false), 3000);
      this.on('edited', onEdited);
      this.socket.emit('edit-message', { channelCode, messageId, content });
    });
  }

  // Replaces the embeds and components ({ embeds, components }) on one of
  // Havoc's messages, leaving its text. Resolves true once Haven confirms it.
  editParts(messageId, parts) {
    if (!this.socket?.connected) return Promise.resolve(false);
    return new Promise((resolve) => {
      this.socket.timeout(5000).emit('edit-bot-parts', { messageId, ...parts }, (err, res) => {
        if (!err && res?.error) this.emit('warn', `couldn't change message ${messageId}: ${res.error}`);
        resolve(!err && !!res?.success);
      });
    });
  }

  // Answers a click (`interactionId`, within Haven's 5 seconds) with a form
  // of text boxes for whoever clicked ({ custom_id, title, components }, as
  // Discord's modal). What they send back arrives as an interaction of type
  // modal_submit. Resolves true once Haven shows it.
  openModal(interactionId, form) {
    if (!this.socket?.connected) return Promise.resolve(false);
    return new Promise((resolve) => {
      this.socket.timeout(5000).emit('open-bot-modal', { interactionId, ...form }, (err, res) => {
        if (!err && res?.error) this.emit('warn', `couldn't open a form: ${res.error}`);
        resolve(!err && !!res?.success);
      });
    });
  }

  // One message by id, in a channel or inside a thread/topic of it, as
  // Haven's history sends it ({ id, user_id, content, ... }), or null when it
  // isn't there (or Havoc can't see it).
  messageById(channelCode, messageId) {
    if (!this.socket?.connected) return Promise.resolve(null);
    return new Promise((resolve) => {
      const done = (message) => { clearTimeout(timer); this.socket.off('message-history', onHistory); resolve(message); };
      const onHistory = (h) => {
        if (h?.channelCode === channelCode && h.around === messageId) done(h.messages?.find((m) => m.id === messageId) ?? null);
      };
      const timer = setTimeout(() => done(null), 3000);
      this.socket.on('message-history', onHistory);
      this.socket.emit('get-messages', { code: channelCode, around: messageId, limit: 1 });
    });
  }

  // Deletes a message. Resolves true once Haven confirms it, false if it
  // doesn't (Haven only lets an ordinary account delete its own).
  deleteMessage(channelCode, messageId) {
    if (!this.socket?.connected) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (ok) => { clearTimeout(timer); this.socket.off('message-deleted', onDeleted); resolve(ok); };
      const onDeleted = (e) => { if (e?.messageId === messageId) done(true); };
      const timer = setTimeout(() => done(false), 3000);
      this.socket.on('message-deleted', onDeleted);
      this.socket.emit('delete-message', { channelCode, messageId });
    });
  }

  react(messageId, emoji) {
    this.socket?.emit('add-reaction', { messageId, emoji });
  }

  // The 1:1 DM with someone, started if there isn't one yet: its code, or
  // null if Haven won't open it.
  async openDm(userId) {
    const r = await this.request('start-dm', { targetUserId: userId }, { 'dm-opened': (c) => c?.dm_target?.id === userId });
    return r && this.dmChannels.has(r.data.code) ? r.data.code : null;
  }

  // avatar: undefined = not known yet, null = has none. colors
  // (roleColors) likewise: left out, the ones already known stay.
  remember(id, name, avatar, isGuest, colors) {
    if (id == null || !name) return;
    const prev = this.members.get(id);
    const entry = {
      id, name, login: prev?.login, avatar: avatar !== undefined ? avatar : prev?.avatar,
      isGuest: isGuest ?? prev?.isGuest, color: colors ? colors.color : prev?.color, color2: colors ? colors.color2 : prev?.color2,
    };
    this.members.set(id, entry);
    this.members.set(name.toLowerCase(), entry);
  }

  // Sends a request and waits briefly for its answer (Haven's replies carry
  // no request id, so `matches` picks the right one).
  ask(event, data, replyEvent, matches) {
    if (!this.socket?.connected) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); this.off(replyEvent, onReply); resolve(); };
      const onReply = (value) => { if (matches(value)) done(); };
      const timer = setTimeout(done, 2000);
      this.on(replyEvent, onReply);
      this.socket.emit(event, data);
    });
  }

  // Emits `event` and resolves with the first answer among `replies` (event
  // name → check, or null to take any) as { event, data }, or null if none
  // comes within `ms`.
  request(event, data, replies, ms = 5000) {
    if (!this.socket?.connected) return Promise.resolve(null);
    return new Promise((resolve) => {
      const handlers = Object.entries(replies).map(([name, check]) => [name, (d) => { if (!check || check(d)) done({ event: name, data: d }); }]);
      const done = (r) => {
        clearTimeout(timer);
        for (const [name, handler] of handlers) this.socket.off(name, handler);
        resolve(r);
      };
      const timer = setTimeout(() => done(null), ms);
      for (const [name, handler] of handlers) this.socket.on(name, handler);
      if (data === undefined) this.socket.emit(event);
      else this.socket.emit(event, data);
    });
  }

  anyChannel() {
    return this.serverChannels.keys().next().value;
  }

  // A server channel by code, id, or name as typed in chat ("#bot_test"
  // also finds "bot test"). Null when Havoc isn't in it.
  channel(code) {
    return this.serverChannels.get(code) ?? null;
  }

  channelById(id) {
    for (const c of this.serverChannels.values()) if (c.id === id) return c;
    return null;
  }

  dmById(id) {
    for (const dm of this.dmChannels.values()) if (dm.id === id) return dm;
    return null;
  }

  channelByName(name) {
    const want = name.replace(/^#/, '').toLowerCase();
    for (const c of this.serverChannels.values()) {
      const have = c.name.toLowerCase();
      if (have === want || have === want.replace(/_/g, ' ')) return c;
    }
    return null;
  }

  // The online list (with guest flags) for a channel.
  loadOnline(code = this.anyChannel()) {
    return code ? this.ask('enter-channel', { code }, 'members', (c) => c === code) : Promise.resolve();
  }

  // Finds a member by display or login name, offline people included, with
  // their avatar. Known people answer from memory; otherwise the channel's
  // full member list (and then their profile, for the avatar) is fetched.
  async findMember(name, channelCode = this.anyChannel()) {
    const key = name.toLowerCase();
    if (!this.members.has(key) && channelCode) {
      await this.ask('get-channel-members', { code: channelCode }, 'channel-members', (c) => c === channelCode);
    }
    const member = this.members.get(key);
    if (member) await this.loadProfile(member.id);
    return this.members.get(key) ?? null;
  }

  // Someone's profile (name and avatar), unless their avatar is known already.
  async loadProfile(id) {
    if (this.members.get(id)?.avatar === undefined) await this.ask('get-user-profile', { userId: id }, 'profile', (p) => p === id);
  }

  // Someone's login name (what an @mention has to use to ping them), from
  // the channel's member list; null if they can't be found.
  async loginName(id, channelCode = this.anyChannel()) {
    if (!this.members.get(id)?.login && channelCode) {
      await this.ask('get-channel-members', { code: channelCode }, 'channel-members', (c) => c === channelCode);
    }
    return this.members.get(id)?.login ?? null;
  }

  // Display names for user ids, fetching member lists channel by channel
  // until everyone is known. Ids nobody can find map to null.
  async namesOf(ids) {
    for (const code of this.serverChannels.keys()) {
      if (ids.every((id) => this.members.has(id))) break;
      await this.ask('get-channel-members', { code }, 'channel-members', (c) => c === code);
    }
    return new Map(ids.map((id) => [id, this.members.get(id)?.name ?? null]));
  }

  // Every role on the server, highest level first, each with its
  // permissions ({ name, level, permissions, ... }), or null if Haven
  // doesn't answer. Haven doesn't tell bots when roles change, so callers
  // ask again now and then.
  roles() {
    if (!this.socket?.connected) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.socket.timeout(5000).emit('get-roles', {}, (err, res) => resolve(err ? null : res?.roles ?? null));
    });
  }

  // Someone's roles, as { roles, highestRole } (each role { name, level,
  // channel_id, ... }), or null if Haven doesn't answer.
  userRoles(userId) {
    if (!this.socket?.connected) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.socket.timeout(5000).emit('get-user-roles', { userId }, (err, res) => resolve(err || res?.error ? null : res));
    });
  }

  // Whether an account is a guest. Ids are never reused, so once known the
  // answer never changes; unknown after a fresh online list counts as not.
  async isGuest(id, channelCode) {
    if (this.members.get(id)?.isGuest === undefined) await this.loadOnline(channelCode);
    return this.members.get(id)?.isGuest === true;
  }

  absoluteUrl(path) {
    return /^https?:\/\//i.test(path) ? path : `${this.url}${path.startsWith('/') ? '' : '/'}${path}`;
  }

  send(channelCode, content, opts) {
    return this.post(channelCode, { content }, opts);
  }

  // Sets Havoc's profile picture here. Haven saves it on upload; set-avatar
  // then shows it to everyone online without a reconnect. Failures carry a
  // `reason` fit for chat.
  async setAvatar(buffer, filename, mime) {
    if (!this.socket?.connected) throw refusal('not connected');
    const upload = async () => {
      const form = new FormData();
      form.append('avatar', new Blob([buffer], { type: mime }), filename);
      try {
        return await fetch(`${this.url}/api/upload-avatar`, { method: 'POST', headers: { Authorization: `Bearer ${this.token}` }, body: form });
      } catch (err) {
        throw Object.assign(refusal("couldn't reach the server"), { cause: err });
      }
    };
    const res = await upload();
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.url) throw Object.assign(refusal(body.error || 'the server refused it'), { cause: `HTTP ${res.status}` });
    this.socket.emit('set-avatar', { url: body.url });
  }

  // Sets the status line under Havoc's name (empty clears it), staying
  // online. Haven answers with status-updated, or not at all when it refuses
  // the text (automod), so no answer within a few seconds is a failure.
  setStatus(statusText) {
    if (!this.socket?.connected) return Promise.reject(refusal('not connected'));
    return new Promise((resolve, reject) => {
      const done = (ok) => {
        clearTimeout(timer);
        this.off('status', onStatus);
        ok ? resolve() : reject(refusal("Haven didn't accept it (its automod may have blocked the text)"));
      };
      const onStatus = (s) => { if (s?.statusText === statusText) done(true); };
      const timer = setTimeout(() => done(false), 5000);
      this.on('status', onStatus);
      this.socket.emit('set-status', { status: 'online', statusText });
    });
  }

  // Uploads an image through the same endpoint the web app uses and
  // returns its /uploads/ path. With `file`, any file (a video) instead.
  async upload(buffer, filename, mime, { file = false } = {}) {
    const form = new FormData();
    form.append(file ? 'file' : 'image', new Blob([buffer], { type: mime }), filename);
    const res = await fetch(`${this.url}/api/upload${file ? '-file' : ''}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      body: form,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.url) throw new Error(`Upload failed (${res.status}): ${body.error || 'no details'}`);
    return body.url;
  }

  // Posts an image the way the app does: the /uploads/ path as the message.
  async sendImage(channelCode, buffer, filename, mime, opts) {
    await this.post(channelCode, { content: await this.upload(buffer, filename, mime), isImage: true }, opts);
  }

  // The /uploads/ path of an image that's the same every time (`key` names
  // it): uploaded here once and its link saved, then the same file is used
  // again, so repeats cost no uploads or disk. The file is checked first and
  // uploaded afresh if it's gone (a cleanup removed it). `buffer()` makes it
  // when it's needed.
  async uploadOnce(key, buffer, filename, mime) {
    let url = this.uploads.get(key);
    if (!url || !(await this.stillUploaded(url))) {
      url = await this.upload(await buffer(), filename, mime);
      this.uploads.set(key, url);
    }
    return url;
  }

  // Posts an image that's the same every time (see uploadOnce).
  async sendImageOnce(channelCode, key, buffer, filename, mime, opts) {
    await this.post(channelCode, { content: await this.uploadOnce(key, buffer, filename, mime), isImage: true }, opts);
  }

  // Whether an /uploads/ path still serves its file (false if it doesn't answer).
  async stillUploaded(path) {
    try {
      const res = await fetch(`${this.url}${path}`, {
        method: 'HEAD',
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(5_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
