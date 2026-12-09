import { randomInt } from 'node:crypto';
import { formatMoney } from '../items.js';
import { claimGame } from '../games.js';
import { findTarget } from '../members.js';
import { byline } from '../byline.js';
import { pickButtons, askPick, picked } from '../picks.js';
import { green, red, gained, lost } from '../colors.js';
import { drawCharm, kickedIn, BET_CHARM_CAP } from '../charms.js';
import { WHEELS } from '../wheel.js';
import { spinGif, BUSY } from '../wheel-gif.js';
import { show, GENERATING } from './wheel.js';

export const MIN = 10_000; // $100; there's no maximum
const TIME = 10_000;
const TIMEOUT_PENALTY = 0.05;
const TIMEOUT_COOLDOWN = 30_000;

// Every game is fair: a win pays back exactly 1 ÷ the chance of winning
// (rock paper scissors refunds ties, which is what keeps 2× fair there).
// Havoc's side is drawn with crypto.randomInt before the player answers.
const GAMES = {
  coin: {
    chance: 1 / 2,
    odds: '1 in 2 to win · pays 2×',
    title: 'Coin Flip',
    ask: 'Heads or tails?',
    choices: [{ value: 'heads', label: 'Heads', emoji: '🪙' }, { value: 'tails', label: 'Tails', emoji: '🪙' }],
    draw: () => ['heads', 'tails'][randomInt(2)],
    // [result, line]: result is 'win', 'lose' or 'tie'
    judge: (pick, mine) => [pick === mine ? 'win' : 'lose', `🪙 It's **${mine}**! You picked ${pick}.`],
    pays: 2,
    cooldown: { win: 10_000, lose: 10_000 },
  },
  rps: {
    chance: 1 / 3,
    odds: '1 in 3 to win, 1 in 3 tie (wager back) · pays 2×',
    title: 'Rock, Paper, Scissors',
    ask: 'Rock, paper, scissors and shoot.....',
    choices: [{ value: 'rock', label: 'Rock', emoji: '✊' }, { value: 'paper', label: 'Paper', emoji: '📄' }, { value: 'scissors', label: 'Scissors', emoji: '✂️' }],
    draw: () => ['rock', 'paper', 'scissors'][randomInt(3)],
    judge: (pick, mine) => {
      const icon = { rock: '✊', paper: '📄', scissors: '✂️' };
      const beats = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
      const result = pick === mine ? 'tie' : beats[pick] === mine ? 'win' : 'lose';
      return [result, `You picked ${icon[pick]} **${pick}**, I picked ${icon[mine]} **${mine}**.`];
    },
    pays: 2,
    cooldown: { win: 10_000, lose: 10_000, tie: 5_000 },
  },
  dice: {
    chance: 1 / 6,
    odds: '1 in 6 to win · pays 6×',
    title: 'Dice',
    ask: 'Pick a number from 1 to 6!',
    choices: ['1', '2', '3', '4', '5', '6'].map((n) => ({ value: n, label: n })),
    perRow: 3,
    draw: () => String(randomInt(1, 7)),
    judge: (pick, mine) => [pick === mine ? 'win' : 'lose', `🎲 You picked **${pick}**, I rolled **${mine}**.`],
    pays: 6,
    cooldown: { win: 30_000, lose: 30_000 },
  },
  // No answer: the wheel spins (?bet wheel) and the wager is multiplied by
  // where it lands. Fair: the multipliers average exactly 1×.
  wheel: {
    chance: WHEELS.bet.filter((s) => s.times > 1).length / WHEELS.bet.length,
    odds: '1 in 2 to win · pays 1.5× to 4×',
    spins: true,
    cooldown: { win: 15_000, lose: 15_000 },
  },
};
const ALIASES = { coin: 'coin', flip: 'coin', coinflip: 'coin', rps: 'rps', dice: 'dice', roll: 'dice', wheel: 'wheel', spin: 'wheel' };
// ?bet on its own (or a mistake) and ?bet record each have a short cooldown
// of their own, so looking things up never holds up a bet (or the other way).
const LOOKUP = (name) => ({ name, cooldown: 5_000, cooldownText: (wait) => `One sec! Try again in ${wait}.` });
const INFO = LOOKUP('bet info');
const RECORD = LOOKUP('bet record');
const LUCK_AFTER = 10; // answered bets before luck means anything
// The pick's button once the game is over: green for a win, red for a loss, blue for a tie.
const RESULT_STYLE = { win: 3, lose: 4, tie: 1 };

// "$250", "250", "250.50", or all/max (their whole balance).
export function parseAmount(text, balance) {
  if (/^(all|max)$/i.test(text)) return balance;
  const m = /^\$?(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}

export default {
  name: 'bet',
  category: 'economy',
  usage: ['', '<coin|rps|dice|wheel> <amount|all>', 'record [@user]'],
  description: `bet $100 or more on a fair game; \`bet\` alone lists the games and their odds, \`bet record\` shows your stats`,
  cooldown: 10_000,
  cooldownText: (wait) => `Catch your breath! Your next bet is ready in ${wait}.`,
  economy: true,
  cooldownFor: (args) => (args[0]?.toLowerCase() === 'record' ? RECORD : ALIASES[args[0]?.toLowerCase()] && args.length === 2 ? null : INFO),
  async run({ cmd, prefix, args, user, server, channel, db, cooldowns, track, embeds, findMember, replyParts, replyImageOnce, reply, notHere }) {
    if (args[0]?.toLowerCase() === 'record') return showRecord({ args: args.slice(1), user, server, db, findMember, reply, notHere });
    const name = ALIASES[args[0]?.toLowerCase()];
    if (!name || args.length !== 2) {
      const lines = Object.entries(GAMES).map(([n, g]) => `\`${prefix}bet ${n} <amount>\` ${g.odds}`);
      return reply(`**Games** (bet ${formatMoney(MIN)} or more, answer within 10 seconds)\n${lines.join('\n')}`);
    }
    if (!user) return notHere();
    const game = GAMES[name];
    const release = claimGame(server.key, user.id);
    if (!release) return;
    try {
      return await play({ game, name, cmd, prefix, args, user, server, channel, db, cooldowns, track, embeds, replyParts, replyImageOnce, reply });
    } finally {
      release();
    }
  },
  interact: picked,
};

async function play({ game, name, cmd, prefix, args, user, server, channel, db, cooldowns, track, embeds, replyParts, replyImageOnce, reply }) {
  const balance = db.cents(server.key, user.id);
  const wager = parseAmount(args[1], balance);
  if (wager === null) return reply(`Usage: \`${prefix}bet ${name} <amount|all>\``);
  if (wager < MIN) return reply(balance < MIN ? `You need at least ${formatMoney(MIN)} to bet. You have ${formatMoney(balance)}.` : `The least you can bet is ${formatMoney(MIN)}.`);
  // The wager is held (and recorded) for the whole game, so it can't be
  // spent twice, and a restart mid-game hands it back.
  if (!db.holdBet(server.key, user.id, wager)) return reply(`You only have ${formatMoney(balance)}.`);

  // A bet charm is picked now and used up when the bet is settled.
  const drawn = drawCharm(db, server.key, user.id, { use: 'bet', wager, chance: game.chance });
  let settled = false;
  // `back` is what the game itself pays back; a charm may change it (the
  // difference counts under 'charms', the game's own result under 'betting').
  const settle = (back, result) => {
    const charm = charmed(drawn?.charm, wager, back);
    db.settleBet(server.key, user.id, charm.back, result && { game: name, result, wager });
    settled = true;
    if (!result) return '';
    drawn?.use();
    track.earned('betting', back - wager);
    track.lost('betting', wager - back);
    track.earned('charms', charm.back - back);
    track.lost('charms', back - charm.back);
    // Gambler's Curse takes the loss again, down to $0 at most.
    const taken = charm.extra ? db.takeUpTo(server.key, user.id, charm.extra) : 0;
    track.lost('charms', taken);
    return typeof charm.line === 'function' ? charm.line(taken) : charm.line;
  };
  // An admin's ?cooldown override replaces the per-game cooldowns.
  const wait = (ms) => cooldowns.setRemaining(server.key, cmd, user.id, db.overrides(server.key).get(cmd.name) ?? ms);
  try {
    if (game.spins) return await spin({ wager, settle, wait, cmd, cooldowns, user, server, db, replyImageOnce, reply });
    const mine = game.draw();
    // An embed under the player's picture and name with the choices as
    // buttons and a countdown (src/picks.js). Only the game while it's on: odds live in ?bet.
    const top = { ...(await byline(server.client, user, channel?.code)), title: game.title };
    const values = game.choices.map((c) => c.value);
    const buttons = (style) => pickButtons('bet', game.choices, { perRow: game.perRow, style });
    const description = [
      `## ${game.ask}`,
      `Wager: ${formatMoney(wager)} · Pays ${game.pays}×`,
      '⏳ {{timer}}',
    ].join('\n');
    const widgets = [{ type: 'countdown', custom_id: 'timer', ends_at: new Date(Date.now() + TIME).toISOString() }];
    const asked = await askPick({ server, embeds, replyParts }, { embeds: [{ ...top, description, widgets }], components: buttons() }, values, TIME);
    // Never posted: nothing to play, so the wager goes back, and the cooldown too.
    if (!asked) {
      settle(wager);
      return cooldowns.setRemaining(server.key, cmd, user.id, 0);
    }
    const close = (text, result) => asked.close({
      embeds: [{ ...top, description: text }],
      components: buttons((value) => (value === asked.pick ? RESULT_STYLE[result] : 2)),
    });

    if (asked.pick === null) {
      const penalty = Math.max(1, Math.round(wager * TIMEOUT_PENALTY));
      const charmLine = settle(wager - penalty, 'timeout');
      wait(TIMEOUT_COOLDOWN);
      return close(`⌛ Timed out, bet cancelled. 5% penalty: ${red(`-${formatMoney(penalty)}`)}.${charmLine} You now have ${formatMoney(db.cents(server.key, user.id))}.`);
    }

    const [result, line] = game.judge(asked.pick, mine);
    const back = result === 'win' ? wager * game.pays : result === 'tie' ? wager : 0;
    const charmLine = settle(back, result);
    wait(game.cooldown[result]);
    const outcome = {
      win: `Congrats! ${green(`+${formatMoney(back - wager)}`)}.`,
      tie: `It's a tie, your ${formatMoney(wager)} is back.`,
      lose: `Sorry, you lost ${lost(wager)}.`,
    }[result];
    return close(`${line} ${outcome}${charmLine} You now have ${formatMoney(db.cents(server.key, user.id))}.`, result);
  } catch (err) {
    // Something broke before the bet was settled: give the wager back.
    if (!settled) settle(wager);
    throw err;
  }
}

// ?bet wheel: the wager is already held. The wheel spins (only the GIF
// while it does), then the result says what it landed on.
async function spin({ wager, settle, wait, cmd, cooldowns, user, server, db, replyImageOnce, reply }) {
  const index = randomInt(WHEELS.bet.length);
  const { times, emoji } = WHEELS.bet[index];
  const back = Math.round(wager * times);
  const result = back > wager ? 'win' : 'lose';
  const gif = await spinGif('bet', index, () => reply(GENERATING));
  if (!gif) {
    // Too many spins being drawn right now: the wager goes back, and the cooldown too.
    settle(wager);
    cooldowns.setRemaining(server.key, cmd, user.id, 0);
    return reply(BUSY);
  }
  await show(gif, replyImageOnce);
  const charmLine = settle(back, result);
  wait(GAMES.wheel.cooldown[result]);
  const outcome = {
    win: `Congrats! You get your wager of ${formatMoney(wager)} back plus ${gained(back - wager)}.`,
    lose: `Sorry, you lost ${lost(wager)}.`,
  }[result];
  return reply(`${emoji ?? '🎡'} The wheel landed on **${times}×**! ${outcome}${charmLine} You now have ${formatMoney(db.cents(server.key, user.id))}.`);
}

// What a bet charm does once the game says what it pays back (`back` of
// `wager`): { back, extra, line }. `extra` is more to take from their cash
// (never below $0), and then `line` is given what was taken. A charm is used
// up even when it changes nothing.
function charmed(charm, wager, back) {
  if (!charm) return { back, extra: 0, line: '' };
  const said = (text) => ` ${kickedIn(charm)} ${text}`;
  const won = back > wager;
  const loss = wager - back;
  switch (charm.id) {
    case 'loaded_dice': {
      if (!won) break;
      const more = Math.min(back, BET_CHARM_CAP);
      return { back: back + more, extra: 0, line: said(`Payout doubled: ${gained(more)} more.`) };
    }
    case 'guardian_angel': {
      if (loss <= 0) break;
      const refund = Math.min(loss, BET_CHARM_CAP);
      return { back: back + refund, extra: 0, line: said(`${gained(refund)} refunded.`) };
    }
    case 'spilled_salt':
      if (!won) break;
      return { back: wager, extra: 0, line: said(`You only get your ${formatMoney(wager)} back (${lost(back - wager)} gone).`) };
    case 'indoor_umbrella': {
      if (!won) break;
      const cut = Math.ceil((back - wager) / 2);
      return { back: back - cut, extra: 0, line: said(`Half the winnings are gone (${lost(cut)}).`) };
    }
    case 'gamblers_curse':
      if (loss <= 0) break;
      return { back, extra: loss, line: (taken) => said(taken ? `Your loss is doubled: ${lost(taken)} more.` : 'Your loss is doubled.') };
    default:
  }
  return { back, extra: 0, line: said("It didn't change anything this time.") };
}

const pct = (n, of) => (!n || !of ? '0%' : n / of < 0.01 ? '<1%' : `${Math.round((n / of) * 100)}%`);
const signedPct = (x) => `${x >= 0 ? '+' : ''}${Math.round(x * 100)}%`;
const signed = (cents) => (cents ? (cents < 0 ? red : green)(`${cents < 0 ? '-' : '+'}${formatMoney(Math.abs(cents))}`) : formatMoney(0));

async function showRecord({ args, user, server, db, findMember, reply, notHere }) {
  let who = user;
  if (args.length) {
    const found = await findTarget(findMember, args);
    if (!found.member) return reply(`I can't find anyone called **${found.query}** here.`);
    who = found.member;
  }
  if (!who) return notHere();

  const rows = db.betStats(server.key, who.id);
  const sum = (field) => rows.reduce((n, r) => n + r[field], 0);
  const bets = sum('bets');
  const whose = who === user ? 'You have' : `**${who.name}** has`;
  if (!bets) return reply(`${whose} never placed a bet. \`?bet\` shows the games.`);

  const [wins, losses, ties, timeouts] = ['wins', 'losses', 'ties', 'timeouts'].map(sum);
  const [wagered, won, lostTotal] = ['wagered', 'won', 'lost'].map(sum);
  const biggest = Math.max(...rows.map((r) => r.biggest_win));

  // Luck: real wins against what the odds expected, once there's enough to go on.
  const answered = bets - timeouts;
  const expected = rows.reduce((n, r) => n + (r.bets - r.timeouts) * (GAMES[r.game]?.chance ?? 0), 0);
  const luck = answered >= LUCK_AFTER && expected ? ` · Luck ${signedPct(wins / expected - 1)}` : '';

  const results = [['Won', wins], ['Lost', losses], ['Tied', ties], ['Timed out', timeouts]]
    .filter(([label, n]) => n || label === 'Won' || label === 'Lost')
    .map(([label, n]) => `${label} ${n} (${pct(n, bets)})`);
  const lines = [
    `**${who.name}'s betting record**`,
    `${bets} bet${bets === 1 ? '' : 's'} · ${formatMoney(wagered)} wagered`,
    results.join(' · '),
    `${gained(won)} won · ${lost(lostTotal)} lost · Net **${signed(won - lostTotal)}**`,
    `Biggest win ${gained(biggest)}${luck}`,
  ];
  return reply(lines.join('\n'));
}
