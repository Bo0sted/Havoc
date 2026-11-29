import { formatMoney } from '../items.js';
import { claimGame } from '../games.js';
import { findTarget } from '../members.js';
import { green, gained, lost } from '../colors.js';
import { tracker } from '../earnings.js';
import { countCommand } from '../milestones.js';
import { MANUAL_TEMPORARY, greyed } from '../embeds.js';
import { parseAmount, MIN } from './bet.js';

// ?mp: games between two people. `rps` is a rock paper scissors duel for a
// wager each player puts in, and the first to WINS round wins takes both. A
// tie is a round of its own that nobody wins. The challenger has ACCEPT_TIME
// to accept, then every round has VOTE_TIME; a pick locks in and stays hidden
// until both have picked, then the round's result shows for REVEAL_TIME.
// Each wager is held from the moment its player is in (a restart hands it
// back), and the duel is a manual-temporary embed, so neither player can
// run another command until it's over.
//
// Not voting ends the duel: whoever did vote gets NO_VOTE (by round) of the
// other's wager, and the rest goes back to whoever didn't. Walking away never
// beats playing on: trailing 0-1 in round 2, playing on loses half the wager
// on average, the same as not voting. If neither votes, both get their wager
// back less NEITHER, which goes to nobody.

const ACCEPT_TIME = 15_000;
const VOTE_TIME = 10_000;
const REVEAL_TIME = 5_000;
const COOLDOWN = 10_000; // after a duel
const WINS = 2;
const NO_VOTE = [0.25, 0.5, 0.75]; // rounds 1, 2, and 3 onwards
const NEITHER = 0.1;

const PICKS = { rock: '✊', paper: '📄', scissors: '✂️' };
const BEATS = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
const title = (pick) => pick[0].toUpperCase() + pick.slice(1);
const shown = (pick) => `${PICKS[pick]} ${title(pick)}`;

const INVITE = [{ type: 1, components: [
  { type: 2, style: 3, label: 'Accept', custom_id: 'mp:accept' },
  { type: 2, style: 4, label: 'Decline', custom_id: 'mp:decline' },
] }];
const VOTE = [{ type: 1, components: Object.entries(PICKS).map(([pick, emoji]) => (
  { type: 2, style: 1, label: title(pick), emoji: { name: emoji }, custom_id: `mp:${pick}` })) }];

// Duels waiting on a click, by server and message id → their click handler.
const duels = new Map();

export default {
  name: 'mp',
  category: 'economy',
  usage: 'rps <wager> <user>',
  description: `multiplayer: \`rps\` challenges someone to rock paper scissors, first to ${WINS} round wins, for a wager you both put in (${formatMoney(MIN)} or more); the winner takes both`,
  cooldown: COOLDOWN,
  economy: true,
  async run(ctx) {
    const { cmd, prefix, args, message, user, server, db, cooldowns, embeds, findMember, isGuest, reply, notHere } = ctx;
    // Only a duel costs the cooldown (set when it ends), not a mistake or a refusal.
    const refuse = (text) => {
      cooldowns.setRemaining(server.key, cmd, message.user_id, 0);
      return text && reply(text);
    };
    const usage = `Usage: \`${prefix}mp rps <wager> <user>\``;
    if (args[0]?.toLowerCase() !== 'rps' || args.length < 3) return refuse(usage);
    if (!user) return notHere();
    const balance = db.cents(server.key, user.id);
    const wager = parseAmount(args[1], balance);
    if (wager === null) return refuse(usage);
    if (wager < MIN) return refuse(balance < MIN ? `You need at least ${formatMoney(MIN)} to duel. You have ${formatMoney(balance)}.` : `The least you can wager is ${formatMoney(MIN)}.`);
    if (wager > balance) return refuse(`You only have ${formatMoney(balance)}.`);

    const { member, query } = await findTarget(findMember, args.slice(2));
    if (!member) return refuse(`I can't find anyone called **${query}** here.`);
    if (member.id === user.id) return refuse("You can't duel yourself.");
    if (member.id === server.client.user?.id) return refuse("I'd rather referee.");
    if (await isGuest(member.id)) return refuse("Guest accounts can't duel.");
    if (db.jailedUntil(server.key, member.id) > Date.now()) return refuse(`**${member.name}** is in jail.`);
    if (db.cents(server.key, member.id) < wager) return refuse(`**${member.name}** can't cover a ${formatMoney(wager)} wager.`);

    const mine = claimGame(server.key, user.id);
    if (!mine) return refuse();
    const theirs = !embeds.busy(server, member.id) && claimGame(server.key, member.id);
    if (!theirs) {
      mine();
      return refuse(`**${member.name}** is in the middle of a game.`);
    }
    try {
      if (!db.holdBet(server.key, user.id, wager)) return refuse(`You only have ${formatMoney(db.cents(server.key, user.id))}.`);
      await duel({ ...ctx, member, wager });
    } finally {
      mine();
      theirs();
    }
  },
  interact({ home, interaction }) {
    duels.get(`${home.key}\n${interaction.message_id}`)?.(interaction);
  },
};

// One duel from the challenge to the end. The caller's wager is already
// held; resolves once everything is settled.
async function duel({ cmd, user, member, wager, server, db, cooldowns, track, embeds, replyParts, ping }) {
  const players = [user, member];
  const rounds = []; // { picks: [caller's, challenger's], winner: 0, 1 or null for a tie }
  let picks = [null, null];
  let stage = 'invite'; // invite → vote ⇄ reveal → done
  let status = ['Waiting on challenger', `-# ${ACCEPT_TIME / 1000} seconds to accept`];
  let buttons = INVITE;
  let timer = null;
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });

  const wins = (i) => rounds.filter((r) => r.winner === i).length;
  const view = () => {
    const [a, b] = players;
    const lines = [`**${a.name}** vs **${b.name}**`, `Wager: ${green(formatMoney(wager))}`];
    if (rounds.length) {
      lines.push('', ...rounds.map((r, i) => `Round ${i + 1}: ${a.name} ${shown(r.picks[0])} · ${b.name} ${shown(r.picks[1])} · ${r.winner === null ? 'Tie' : `${players[r.winner].name} wins`}`));
      lines.push(`Score: ${a.name} ${wins(0)} · ${b.name} ${wins(1)}`);
    }
    lines.push('', 'Status:', ...status);
    return { embeds: [{ title: 'Rock, Paper, Scissors Duel', description: lines.join('\n') }], components: buttons };
  };

  const messageId = await replyParts(view(), { status: MANUAL_TEMPORARY, players: [member.id] });
  // Never posted: nothing to play, so the wager goes back.
  if (!messageId) return db.settleBets(server.key, [[user.id, wager]]);
  const row = { message_id: messageId };
  const key = `${server.key}\n${messageId}`;
  const show = () => embeds.edit(server, row, view()).catch((err) => console.error(`[${server.name}] ?mp edit failed:`, err));

  // Every way a duel ends: each [player, cents] pays out a held wager, the
  // difference counts under 'duels', and the embed is greyed out.
  async function close(lines, payouts) {
    if (stage === 'done') return;
    stage = 'done';
    clearTimeout(timer);
    duels.delete(key);
    status = lines;
    try {
      db.settleBets(server.key, payouts.map(([i, cents]) => [players[i].id, cents]));
      const theirs = tracker(db, server.key, member.id);
      for (const [i, cents] of payouts) {
        const ledger = i === 0 ? track : theirs;
        ledger.earned('duels', cents - wager);
        ledger.lost('duels', wager - cents);
      }
      cooldowns.setRemaining(server.key, cmd, user.id, db.overrides(server.key).get(cmd.name) ?? COOLDOWN);
      await embeds.end(server, row, view());
      // The router counts the caller's milestone; the challenger's counts here.
      const congrats = theirs.didMove && countCommand(db, server.key, member.id);
      if (congrats) await ping(member, congrats);
    } finally {
      finish();
    }
  }

  const voting = () => [
    'Both players accepted',
    '**Waiting on players to cast their vote**',
    players.map((p, i) => `${p.name}: ${picks[i] ? 'locked in' : 'waiting'}`).join(' · '),
    `-# ${VOTE_TIME / 1000} seconds to vote`,
  ];

  function nextRound() {
    stage = 'vote';
    picks = [null, null];
    buttons = VOTE;
    status = voting();
    show();
    timer = setTimeout(timeUp, VOTE_TIME);
  }

  function accept() {
    clearTimeout(timer);
    if (!db.holdBet(server.key, member.id, wager)) return close([`${member.name} can't cover the wager anymore`], [[0, wager]]);
    nextRound();
  }

  // Both picked: the round is decided, the duel too once someone has WINS.
  function judge() {
    clearTimeout(timer);
    const [a, b] = picks;
    const winner = a === b ? null : BEATS[a] === b ? 0 : 1;
    rounds.push({ picks, winner });
    const result = [`${players[0].name}: ${shown(a)}`, `${players[1].name}: ${shown(b)}`, `Winner: ${winner === null ? 'Tie' : players[winner].name}`];
    if (winner !== null && wins(winner) === WINS) {
      return close([...result, '', `**${players[winner].name}** wins the duel ${wins(winner)}-${wins(1 - winner)} and takes ${gained(2 * wager)}`],
        [[winner, 2 * wager], [1 - winner, 0]]);
    }
    stage = 'reveal';
    buttons = greyed(VOTE);
    status = [...result, '', `Continuing next round in ${REVEAL_TIME / 1000} seconds....`];
    show();
    timer = setTimeout(nextRound, REVEAL_TIME);
  }

  function timeUp() {
    const round = rounds.length + 1;
    const missing = [0, 1].filter((i) => !picks[i]);
    if (missing.length === 2) {
      const fee = Math.round(wager * NEITHER);
      return close([`Neither player voted in round ${round}.`, `Each loses ${lost(fee)} (${NEITHER * 100}%) and gets ${formatMoney(wager - fee)} back.`],
        [[0, wager - fee], [1, wager - fee]]);
    }
    const [idle] = missing;
    const share = NO_VOTE[Math.min(round, NO_VOTE.length) - 1];
    const penalty = Math.round(wager * share);
    const [quiet, voter] = [players[idle], players[1 - idle]];
    return close([`${quiet.name} didn't vote in round ${round}.`,
      `**${voter.name}** takes ${gained(penalty)} of ${quiet.name}'s wager (${share * 100}%), and ${quiet.name} gets ${formatMoney(wager - penalty)} back.`],
    [[1 - idle, wager + penalty], [idle, wager - penalty]]);
  }

  duels.set(key, (interaction) => {
    const who = players.findIndex((p) => p.id === interaction.user?.id);
    const action = interaction.custom_id.split(':')[1];
    if (stage === 'invite' && who === 1) {
      if (action === 'decline') return close(['Challenger did not accept'], [[0, wager]]);
      if (action === 'accept') return accept();
    }
    if (stage === 'vote' && who !== -1 && !picks[who] && PICKS[action]) {
      picks[who] = action;
      if (picks.every(Boolean)) return judge();
      status = voting();
      show();
    }
  });
  timer = setTimeout(() => close(['Challenger did not accept'], [[0, wager]]), ACCEPT_TIME);
  await finished;
}
