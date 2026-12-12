# Havoc

A fun and economy bot for Haven servers. It signs in as a bot account on
any number of servers at once and answers messages that start with a prefix
(`?` in the examples).

| Command | What it does | Default cooldown |
|---|---|---|
| `?help` | lists the commands (admins also see the admin ones) | 5sec |
| `?cat` | a random cat picture | 5sec |
| `?fish` / `?mine` | go fishing or mining; catches (trash included) go in your Backpack, with a small risk of a hospital bill | 5sec |
| `?hunt small` / `?hunt big` | go hunting with a Hunting License, a gun and ammo; the biggest risk of a hospital bill | 5sec |
| `?crew` | crew who catch alongside you and share your hospital risk: `?crew hire` picks a job and a name, `?crew manage` lists everyone by job to rename or fire; paid every 6 hours, or early with `?crew payroll` (or `salary`), though overtime keeps counting until payday; `?crew overtime [on|off]` shows how close each is to overtime and can sit out anyone who reaches it | 5sec |
| `?money` / `?stats [@user]` | money, energy, licenses, crew, tools, Backpack and safe, yours or someone else's | 5sec |
| `?safe` | move things between your Backpack and your safe, or sell from the safe | 5sec |
| `?give <user> <amount>` / `?give <user> <item> [amount\|all]` (also `?zelle`) | give someone cash, or items from your Backpack; they get a ping | 5sec |
| `?wtp` | Who's That Pokémon? Pick Easy, Medium or Hard, then name the Pokémon from its silhouette for $500, $1,000 or $2,500 (needs [pictures](#pictures)) | 5min after a miss, 10sec after a win |
| `?blowup [@user]` | "explodes" a picture: the first attached image, else the named user's, else yours | 15sec |
| `?snipe [user]` | the last deleted message where it's typed (a channel or a thread), or that person's, with its pictures and videos (up to 50 MB); whoever was sniped can reply `?snipe delete` to take it down. Only where an admin turned sniping on | 5sec |
| `?esnipe [user]` | every version of the last edited message where it's typed, or that person's, as posted and after each edit; `?esnipe delete` like `?snipe delete`. Only where sniping is on | 5sec |
| `?snipe settings` | **admin**: turns `?snipe` and `?esnipe` on or off for this server (the other one, while remote). Off by default, and while off Havoc keeps nothing for that server, no messages, no edits and no files, and the two commands don't exist there. Where it's on, messages, edits and attachments are saved to disk (`out/snipes`, never `havoc.db`) and removed once shown, 24 hours after they were posted, on every launch, and for the whole server the moment it's turned off | none |
| `?ai [on\|off]` | AI mode for you on this server (see [AI mode](#ai-mode)) | 5sec |
| `?id [@user]` | a Haven user id | 1hr |
| `?cooldown` | **admin**: list cooldowns, `?cooldown <command> <X><sec\|min\|hr>` to override one on this server, `?cooldown reset <command>` to remove it | none |
| `?remote [server]` | **admin**: run your commands as if on another server (replies still come here); alone, turns it off | none |
| `?link <server>:<id> <server>:<id>` | **admin**: the first profile is linked to the second, its source, and uses the source's money, stuff and progress everywhere, `?gdp` and `?top` included (its own is kept for when the link goes; a source can have many linked profiles, but a linked profile has one source and can't be a source); `?link list`, `?link remove <server>:<id>` | none |
| `?database` | **admin**: look through any server's data a table, a row and a value at a time, only visible to you. A short list of values (money, item counts, streaks, crew names and jobs and the like, in `src/database.js`) can be changed, each held to a strict rule; everything else is read-only, secrets and what people typed are hidden, and rows are never added or removed. A change only lands if the value is still what you were shown, after a backup of the whole database (`out/database-backups`, newest 5 kept), and is logged in the `database_edits` table | none |

How it behaves:
- Answers only in server channels (never DMs), in forum topics and threads
  where the command was typed. Every message is silent and a reply to the command,
  except pings (a milestone, a gift received), which notify.
- Cooldowns are per person, per command, per server. Admins skip them.
  Non-admins get no response at all to admin commands.
- `?fish` and `?money` are economy commands. A guest account gets
  "Guest accounts are unable to use economy commands" once, then is ignored
  by them for 12 hours.
- Errors never reach chat: details go to the console, chat gets a short
  friendly line.
- Everything is stored per server and per Haven user id (never display
  names) in a SQLite file, `havoc.db`.

## Setup

1. On each Haven server, make a bot account (Settings > Admin > Bots & data >
   Bots, which needs the admin or the Bot Manager permission) and copy its token.
2. Copy `.env.example` to `.env` and fill in `SERVERS` (see the comments in it).
3. Install and start (Node 22.13+):

```bash
npm install
npm start
```

A server that is down is retried every 10 seconds. A server entry with a
missing or duplicate name is skipped with the reason logged; if none are
usable, Havoc stops.

`npm run preview-blowup -- some-picture.png` writes `out/boom.gif` without
needing a server.

## Code layout

| File | Job |
|---|---|
| `src/index.js` | start-up: config, database, one connection per server |
| `src/config.js` | reads and validates `SERVERS` |
| `src/haven.js` | Haven client: login, messages, member lookups, sending |
| `src/router.js` | AI mode, admin check, `?remote`, guest check, cooldowns, payday, error handling |
| `src/ai.js` | AI mode: when the AI answers, what it's told, and switching it off when the PC stops answering |
| `src/db.js` | SQLite storage; `db.linked` follows `?link` and only economy commands get it |
| `src/cooldowns.js`, `src/duration.js` | cooldown checks and `30sec`/`5min`/`1hr` text |
| `src/items.js` | everything that can be in a Backpack or safe, with sell prices |
| `src/storage.js` | Backpack and safe space, choosing items by name, amount or tier |
| `src/hospital.js`, `src/milestones.js` | hospital bills; economy command milestones |
| `src/crew.js` | crew: catching alongside you, sharing the risk, wages and payday |
| `src/database.js` | `?database`: which tables are hidden, which values can be changed and each one's rule |
| `src/pokedex.js`, `src/wtp-art.js`, `src/font.js`, `src/images.js` | `?wtp`: PokeAPI data kept on disk, its pictures (drawn with the font in `assets/wtp`), and the server for their links |
| `src/members.js` | `@user` lookup shared by commands |
| `src/commands/` | one file per command; `index.js` lists them |

## Pictures

`?wtp`'s pictures are served by Havoc itself, so nothing is uploaded to
Haven. Havoc listens on `127.0.0.1` at `IMAGES_PORT` (default 8787) and only
answers `/wtp/<name>.jpg`. Put a reverse proxy in front of it with an https
address the Haven servers can reach (Haven only shows https pictures and
won't fetch from private addresses), and set that address as `IMAGES_URL`
in `.env`. Without `IMAGES_URL`, `?wtp` says it isn't set up.

Each game's silhouette gets a new random link that stops working when the
game ends, and its file differs by a few random bytes, so neither the link
nor the file says which Pokémon it is. A Pokémon's reveal has one link,
named by a keyed hash (the key is made once, in `out/images.key`). Haven
keeps its own copy of each picture it shows for up to 30 days.

PokeAPI data and artwork are kept in `out/pokedex` for good. The drawn
pictures are kept in `out/wtp/<look>`, where the look is a fingerprint of
`assets/wtp` and the layout in `src/wtp-art.js`: change either and the old
pictures are deleted at the next start and drawn again as Pokémon come up.


`?ai on` puts someone in AI mode on that server. Havoc then answers them
with an AI model running on the owner's PC whenever they @mention Havoc,
reply to one of its messages or say "havoc", and any other command they
type goes to the AI too, to be roasted for it. `?ai off` brings their
commands back. It works in server channels only, and bot channels still
apply to non-admins. Asked to buy something from the shop, the AI offers it
with its shop price; once they say yes, Havoc buys it through `?shop` as if
they'd typed it, with all its usual checks. It knows the Haven server's roles
and their permissions (asked for again every 5 minutes), what the people in
the conversation can and can't do, and can look up anyone else's roles. It
tells Havoc admins (`admins` in `.env`) apart from Haven roles. For anything
recent or that it doesn't know, it searches the web first, through SearXNG,
and it reads times from Havoc's own clock. For game questions it's given how
energy and recovery items work (from the game's own numbers) and the
person's cash, energy and gear.

Setting it up:

1. On the PC: a model server with `/api/chat` and `/api/version`, and
   SearXNG (with JSON results on) for `/search`, behind a gatekeeper that
   only lets those three through, reachable from Havoc's server over a
   private network.
2. Set `AI_URL` in `.env` to the gatekeeper's address and restart Havoc.
3. Switch the AI on from the server Havoc runs on with
   `npm run ai -- on <model>`. `npm run ai` alone opens a prompt that takes
   `on [model]`, `off` and `status`. From another machine:
   `ssh -t <server> 'cd havoc && npm run --silent ai'`.

The switch is in the database, so it counts at once. When a reply fails and
the PC doesn't answer a 3 second check, or doesn't answer when Havoc starts,
the AI switches off for everyone until it's switched on again; everyone's
`?ai on` is kept. Replies are capped at 350 tokens. The last 12 messages of
each channel are kept in memory (never on disk) so the model can follow the
conversation.

## Running it 24/7 on a free VPS

Oracle Cloud's Always Free tier works well: make an Ubuntu VM, then:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
git clone https://github.com/Bo0sted/Havoc.git havoc && cd havoc && npm ci --omit=dev
cp .env.example .env && chmod 600 .env && nano .env
sudo cp havoc.service /etc/systemd/system/ && sudo systemctl enable --now havoc
```

`havoc.service` assumes the code is in `/home/ubuntu/havoc`; edit the paths if not.
Logs: `journalctl -u havoc -f`. Update: `git pull && sudo systemctl restart havoc`.

Oracle may reclaim Always Free VMs that sit mostly idle for a week; upgrading
the account to Pay As You Go (still free within the limits) stops that.

## Daily backups to Backblaze

Run `backups/manager.sh` as the user Havoc runs as (not root). The first time,
it walks you through connecting a Backblaze B2 bucket, the encryption password,
and the backup time and retention. After that it shows how backups are going
and lets you run one now, enable or disable the daily backup, look at and
download backups, and change the time or retention.

It backs up `.env` and `havoc.db` with restic, encrypted. A report for each day
goes in `backups/backups/` as `SUCCESS__<date>.txt` or `FAILED__<date>.txt`.
