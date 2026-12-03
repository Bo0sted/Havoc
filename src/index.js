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
import { createReminders } from './reminders.js';
import { createEmbeds } from './embeds.js';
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
// Once: everyone already here starts their earnings at their net worth.
db.seedEarnings(valueOf);
const cooldowns = createCooldowns(db);
const reminders = createReminders({ db, servers, prefix: PREFIX });
const embeds = createEmbeds({ db, servers });
const router = createRouter({ prefix: PREFIX, commands, servers, db, cooldowns, reminders, embeds });
// Idle embeds are greyed out within half a minute of ending.
setInterval(() => embeds.sweep().catch((err) => console.error('[embeds] Sweep failed:', err)), 30_000).unref();

// Draws any wheel GIFs that aren't drawn yet, in the background (once; they're kept).
warmUp(db).catch((err) => console.error('[wheel] Warm-up failed:', err));

// Expired guest blocks, jail terms, stale cooldowns and reminders too old to
// snooze (their buttons greyed out first) are cleared out hourly.
setInterval(() => {
  db.purgeGuestBlocks();
  db.purgeJail();
  reminders.expire().catch((err) => console.error('[reminders] Expiring failed:', err));
  cooldowns.prune();
}, 3_600_000).unref();

for (const server of servers) {
  const log = (fn) => (msg) => fn(`[${server.name}] ${msg}`);
  server.client = new HavenClient(server, db.keyStore(server.key), db.uploadStore(server.key));
  server.client.on('ready', (user) => console.log(`[${server.name}] online as ${user.displayName} (prefix ${PREFIX})`));
  server.client.on('warn', log(console.warn));
  server.client.on('error', (err) => console.error(`[${server.name}] ${err.message}`));
  server.client.on('message', (event) => router.handle(server, event));
  // Every message is kept in memory for ?snipe until it's deleted (src/snipes.js).
  server.client.on('message', (event) => snipes.keep(server, event));
  server.client.on('text-edited', (event) => snipes.edited(server, event));
  server.client.on('deleted', (event) => snipes.deleted(server, event));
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
