// First, so ?console sees everything printed from here on.
import './console.js';
import { HavenClient } from './haven.js';
import { loadServers } from './config.js';
import { openDb } from './db.js';
import { valueOf } from './items.js';
import { createCooldowns } from './cooldowns.js';
import { createRouter } from './router.js';
import commands from './commands/index.js';
import { warmUp } from './wheel-gif.js';
import { serveImages } from './images.js';
import { sweep as sweepWtp } from './wtp-art.js';
import { createReminders } from './reminders.js';
import { createEmbeds } from './embeds.js';
import { createAi } from './ai.js';
import * as snipes from './snipes.js';

const PREFIX = process.env.PREFIX || 'h!';
const DB_PATH = process.env.DB_PATH || new URL('../havoc.db', import.meta.url).pathname;
if (process.env.HAVEN_INSECURE_TLS === '1') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

// Nothing that goes wrong is allowed to take the bot down or reach chat.
process.on('unhandledRejection', (err) => console.error('Unhandled error:', err));
process.on('uncaughtException', (err) => console.error('Uncaught error:', err));

let servers;
try {
  servers = loadServers();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
if (!servers.length) {
  console.error('No usable servers in SERVERS, so there is nothing to connect to. Stopping.');
  process.exit(1);
}

const db = openDb(DB_PATH);
// ?snipe's saved messages and files from before this launch are wiped first.
snipes.open();
// Once: everyone already here starts their earnings at their net worth.
db.seedEarnings(valueOf);
const cooldowns = createCooldowns(db);
const reminders = createReminders({ db, servers, prefix: PREFIX });
const embeds = createEmbeds({ db, servers });
const ai = createAi({ db, prefix: PREFIX, commands, url: process.env.AI_URL });
const router = createRouter({ prefix: PREFIX, commands, servers, db, cooldowns, reminders, embeds, ai });
// AI mode that was on when Havoc stopped stays on only if the PC answers.
ai.check().catch((err) => console.error('[ai] Start-up check failed:', err));
// Idle embeds are greyed out within half a minute of ending.
setInterval(() => embeds.sweep().catch((err) => console.error('[embeds] Sweep failed:', err)), 30_000).unref();

// Draws any wheel GIFs that aren't drawn yet, in the background (once; they're kept).
warmUp(db).catch((err) => console.error('[wheel] Warm-up failed:', err));

// ?wtp's pictures: served from here for the reverse proxy to make public
// (src/images.js), and an older look's pictures deleted (src/wtp-art.js).
serveImages({ url: process.env.IMAGES_URL, port: Number(process.env.IMAGES_PORT) || 8787 });
try {
  sweepWtp();
} catch (err) {
  console.error('[wtp] Clearing out old pictures failed:', err);
}

// Expired guest blocks, stale cooldowns and reminders too old to snooze
// (their buttons greyed out first) are cleared out hourly.
setInterval(() => {
  db.purgeGuestBlocks();
  reminders.expire().catch((err) => console.error('[reminders] Expiring failed:', err));
  cooldowns.prune();
}, 3_600_000).unref();

for (const server of servers) {
  const log = (fn) => (msg) => fn(`[${server.name}] ${msg}`);
  server.client = new HavenClient(server, db.keyStore(server.key), db.uploadStore(server.key));
  server.client.on('ready', (user) => console.log(`[${server.name}] online as ${user.displayName} (prefix ${PREFIX})`));
  server.client.on('warn', log(console.warn));
  server.client.on('error', (err) => console.error(`[${server.name}] ${err.message}`));
  // Server channel chat is kept for AI mode first, so it's there when the
  // router asks. Not Havoc's ephemeral messages: only one person sees each.
  for (const [name, own] of [['message', false], ['own-message', true]]) {
    server.client.on(name, (event) => { if (!event.dm && !event.message.ephemeral) ai.heard(server, { ...event, own }); });
  }
  server.client.on('message', (event) => router.handle(server, event));
  // Messages, their edits and their files are saved to disk for ?snipe and
  // ?esnipe (src/snipes.js), but only where an admin turned sniping on:
  // elsewhere nothing is saved or downloaded at all.
  const sniping = () => db.sniping(server.key);
  server.client.on('message', (event) => { if (sniping()) snipes.keep(server, event); });
  server.client.on('text-edited', (event) => { if (sniping()) snipes.edited(server, event); });
  server.client.on('deleted', (event) => { if (sniping()) snipes.deleted(server, event); });
  server.client.on('interaction', (event) => router.interact(server, event));
  server.client.on('interaction', (event) => reminders.clicked(server, event).catch((err) => console.error(`[${server.name}] Snoozing by button failed:`, err)));
  // Reminders that came due while this server was out of reach go off once
  // its channels are known again, and embeds that ended meanwhile (or with
  // a restart) are greyed out.
  server.client.on('channels', () => {
    reminders.run();
    embeds.sweep().catch((err) => console.error('[embeds] Sweep failed:', err));
  });
  server.client.on('reactions', (event) => reminders.reacted(server, event).catch((err) => console.error(`[${server.name}] Snoozing by reaction failed:`, err)));
  // Each server keeps trying on its own until it's up (src/haven.js).
  server.client.connect();
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    db.close();
    process.exit(0);
  });
}
