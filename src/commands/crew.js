import { randomInt } from 'node:crypto';
import { formatMoney } from '../items.js';
import { KINDS } from '../tools.js';
import { lost } from '../colors.js';
import { byline, ownerByline } from '../byline.js';
import { tracker } from '../earnings.js';
import { JOBS, BOSS, SHIFT, outfitOf, offShift, reliefLine, hirePrice, wageLine, NAMES, NAME_MAX, nameProblem, finalPaycheck, nextPayday } from '../crew.js';
import fish from './fish.js';
import mine from './mine.js';
import hunt from './hunt.js';

const stamp = (ms) => Math.ceil(ms / 1000);
const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const capital = (text) => text[0].toUpperCase() + text.slice(1);
// Crewmates on one page of ?crew manage; a job with more gets more pages.
const PER_PAGE = 15;

export default {
  name: 'crew',
  category: 'economy',
  usage: ['', 'hire', 'manage', 'overtime [on|off]', 'payroll'],
  description: `deckhands, miners and hunting guides who catch alongside you and share your risk of the hospital (with ${BOSS} able to work you're the boss and can't get hurt); they need Workers' Comp from the shop and are paid every 6 hours; \`hire\` picks a job and a name; \`manage\` lists everyone, by job, to rename or fire; \`payroll\` (or \`salary\`) pays them early, though overtime keeps counting until payday; \`overtime\` shows who's near it, and \`overtime on\` sits out anyone who reaches it until payday`,
  cooldown: 5_000,
  economy: true,
  // ?crew hire and ?crew manage are temporary embeds that only answer
  // whoever asked (src/embeds.js); anything typed after either is ignored.
  async run({ prefix, args, user, server, channel, db, track, reply, replyParts, notHere }) {
    if (!user) return notHere();
    const [action, ...rest] = args;
    const ctx = { prefix, user, server, db, track, reply };
    switch (action?.toLowerCase()) {
      case undefined: return reply(overview(ctx));
      case 'hire': {
        if (!db.licenses(server.key, user.id).includes('workers_comp')) return reply(noComp(prefix));
        return replyParts(hireView(prefix, db, server, user.id, await byline(server.client, user, channel?.code), 'fish'));
      }
      case 'manage': return replyParts(listView(prefix, db, server, user.id, await byline(server.client, user, channel?.code), 0));
      case 'overtime': return overtime(rest[0], ctx);
      case 'payroll':
      case 'salary': return payroll(ctx);
      default: return reply(usage(prefix));
    }
  },
  // Clicks, picks and sent forms on ?crew hire and ?crew manage. Each
  // custom_id is crew:<view>:<what>:<action>: the list's page, a crewmate's
  // id or the job being hired for, and what was clicked ("form" for a form
  // sent back). A click that opens a form opens it first, inside Haven's 5
  // seconds.
  async interact({ prefix, home, embed, interaction, db, edit, end, ephemeral, post, modal }) {
    const [, view, what, action] = interaction.custom_id.split(':');
    const sent = interaction.type === 'modal_submit';
    if (sent !== (action === 'form')) return;
    const server = home;
    const userId = embed.user_id;
    const typed = sent ? String(interaction.fields?.[0]?.value ?? '').trim() : '';
    const oops = (text) => ephemeral({ content: text });
    const top = () => ownerByline(home.client, embed);
    const list = async (page) => edit(listView(prefix, db, server, userId, await top(), page));

    if (view === 'list') {
      const page = Number(what) || 0;
      if (action === 'manage') return modal(manageForm(page));
      if (action === 'form') {
        const mate = findMate(roster(db.crew(server.key, userId)), typed);
        if (!mate) return oops(`\`${shown(typed)}\` isn't a valid ID or crewmate name. Press **Manage** to try again.`);
        return edit(mateView(db, server, userId, await top(), mate));
      }
      if (action === 'pick') return list(firstPageOf(db.crew(server.key, userId), interaction.values?.[0]));
      if (action === 'prev') return list(page - 1);
      if (action === 'next') return list(page + 1);
      return;
    }

    if (view === 'mate') {
      const crew = roster(db.crew(server.key, userId));
      const mate = crew.find((c) => c.id === Number(what));
      if (!mate) {
        await list(0);
        return oops("They're not on your crew anymore.");
      }
      if (action === 'rename') return modal(renameForm(mate));
      if (action === 'back') return list(pageOf(crew, mate));
      if (action === 'fire') {
        const paycheck = finalPaycheck(db, server.key, userId, mate);
        const shownTop = await top();
        await post({ embeds: [{ ...shownTop, title: '👋 Fired', description: `You let **${mate.name}** go.${paycheck}` }] });
        return edit(listView(prefix, db, server, userId, shownTop, firstPageOf(db.crew(server.key, userId), mate.job)));
      }
      if (action === 'form') {
        const problem = nameProblem(typed) || (taken(crew, typed, mate) && `You already have someone called **${typed}**.`);
        if (problem) return oops(`${problem} Press **Rename** to try again.`);
        db.renameCrew(mate.id, typed);
        return edit(mateView(db, server, userId, await top(), { ...mate, name: typed }, `✏️ Renamed from **${mate.name}**.`));
      }
      return;
    }

    if (view === 'hire' && Object.hasOwn(JOBS, what)) {
      const job = what;
      if (action === 'job') {
        const picked = interaction.values?.[0];
        if (Object.hasOwn(JOBS, picked)) await edit(hireView(prefix, db, server, userId, await top(), picked));
        return;
      }
      if (action === 'hire') {
        const why = cantHire(prefix, db, server, userId, job);
        if (!why) return modal(hireForm(db, server, userId, job));
        await oops(why);
        return edit(hireView(prefix, db, server, userId, await top(), job));
      }
      if (action === 'form') {
        const problem = nameProblem(typed) || (taken(db.crew(server.key, userId), typed) && `You already have someone called **${typed}**.`)
          || cantHire(prefix, db, server, userId, job);
        if (problem) return oops(`${problem} Press **Hire** to try again.`);
        const before = jobCrew(db, server, userId, job);
        const price = hirePrice(before.mates.length);
        if (!db.hire(server.key, userId, job, typed, price)) return oops(`Hiring another ${JOBS[job].noun} costs ${formatMoney(price)}. You only have ${formatMoney(db.cents(server.key, userId))}.`);
        tracker(db, server.key, userId).lost('crew', price);
        return end({ embeds: [hiredEmbed(await top(), job, typed, price, before)], components: [] });
      }
    }
  },
};

const usage = (prefix) => `Usage: \`${prefix}crew\`, \`${prefix}crew hire\`, \`${prefix}crew manage\`, \`${prefix}crew overtime [on|off]\` or \`${prefix}crew payroll\``;
const noComp = (prefix) => `🦺 You need Workers' Comp Insurance before you can hire anyone. Get it in \`${prefix}shop\`.`;
// Someone's crew numbered 1, 2, 3… the way ?crew manage lists them: by job
// (fish, mine, hunt), oldest hire first within each.
const roster = (crew) => Object.keys(JOBS).flatMap((job) => crew.filter((c) => c.job === job)).map((c, i) => ({ ...c, number: i + 1 }));
// Whoever `text` names in a roster: their number, or their name in any case.
const findMate = (crew, text) => (/^\d+$/.test(text) ? crew.find((c) => c.number === Number(text)) : crew.find((c) => c.name.toLowerCase() === text.toLowerCase()));
// Whether someone other than `except` already goes by `name`.
const taken = (crew, name, except) => crew.some((c) => c !== except && c.id !== except?.id && c.name.toLowerCase() === name.toLowerCase());
// Typed text quoted back in inline code, which can't hold a backtick.
const shown = (text) => text.replace(/`/g, "'").slice(0, 40) || ' ';

// How many more trips a crewmate works at their usual wage, or how long
// they're on overtime (or sitting it out) for.
function untilOvertime(mate, relief, until) {
  if (mate.energy >= SHIFT) return relief ? `off for overtime until ${until}` : `on overtime (1.5×) until ${until}`;
  const left = (energy) => Math.ceil((SHIFT - mate.energy) / energy);
  if (mate.job === 'hunt') {
    const small = left(hunt.energies.small);
    return `${left(hunt.energies.big)} big or ${small} small ${small === 1 ? 'hunt' : 'hunts'} until overtime`;
  }
  return mate.job === 'fish' ? `${plural(left(fish.energy), 'cast')} until overtime` : `${plural(left(mine.energy), 'swing')} until overtime`;
}

const paydayText = (db, server, userId) => {
  const pay = nextPayday(db, server.key, userId);
  return pay ? `payday <t:${stamp(pay.at)}:R>` : 'payday';
};

// ?crew manage's pages: each job's crew, hurt first, PER_PAGE to a page,
// and never two jobs on one page (a job with nobody still has its page).
function pagesOf(crew, now = Date.now()) {
  return Object.keys(JOBS).flatMap((job) => {
    const mates = crew.filter((c) => c.job === job);
    const sorted = [...mates.filter((c) => c.hurt_until > now), ...mates.filter((c) => c.hurt_until <= now)];
    const parts = Math.max(1, Math.ceil(sorted.length / PER_PAGE));
    return Array.from({ length: parts }, (_, part) => ({ job, part, parts, mates: sorted.slice(part * PER_PAGE, (part + 1) * PER_PAGE) }));
  });
}
const firstPageOf = (crew, job) => Math.max(0, pagesOf(crew).findIndex((p) => p.job === job));
const pageOf = (crew, mate) => Math.max(0, pagesOf(crew).findIndex((p) => p.mates.some((c) => c.id === mate.id)));

// One page of ?crew manage under `top` (whoever asked: see src/byline.js):
// a job's crew, one per line with their number and how long until
// overtime, then a dropdown of the jobs and the page buttons, which go
// round from the last page to the first and back, and Manage. A page number
// from before the crew changed is taken round the same way.
function listView(prefix, db, server, userId, top, page) {
  const now = Date.now();
  const crew = roster(db.crew(server.key, userId));
  const pages = pagesOf(crew, now);
  page = ((page % pages.length) + pages.length) % pages.length;
  const { job, part, parts, mates } = pages[page];
  const { label, emoji, noun, start } = JOBS[job];
  const { outfit, room } = outfitOf(db, server.key, userId, job);
  const relief = db.relief(server.key, userId);
  const until = paydayText(db, server, userId);
  const hired = crew.filter((c) => c.job === job).length;
  const lines = mates.map((c) => {
    const hurt = c.hurt_until > now ? `hurt, back <t:${stamp(c.hurt_until)}:R> · ` : '';
    return `${hurt ? '🩹 ' : ''}**#${c.number}** ${c.name} · ${hurt}${untilOvertime(c, relief, until)}`;
  });
  const id = (action) => `crew:list:${page}:${action}`;
  return {
    embeds: [{
      ...top,
      title: '👷 Your crew',
      description: [
        `## ${emoji} ${label}${parts > 1 ? ` (${part + 1}/${parts})` : ''}`,
        `${outfit?.name ?? capital(start)} · ${hired}/${room === Infinity ? '∞' : room} ${noun}s`,
        '',
        ...(lines.length ? lines : [`No ${noun}s yet. Hire one with \`${prefix}crew hire\`.`]),
      ].join('\n'),
      footer: { text: "Press Manage and type a crewmate's number or name" },
    }],
    components: [
      { type: 1, components: [{ type: 3, custom_id: id('pick'), placeholder: 'Jump to a job', options: Object.entries(JOBS).map(([j, c]) => ({ label: c.label, value: j, emoji: { name: c.emoji }, default: j === job })) }] },
      { type: 1, components: [
        { type: 2, style: 1, label: '◀ Previous', custom_id: id('prev') },
        { type: 2, style: 2, label: `Page ${page + 1} of ${pages.length}`, custom_id: id('count'), disabled: true },
        { type: 2, style: 1, label: 'Next ▶', custom_id: id('next') },
        { type: 2, style: 4, label: 'Manage', custom_id: id('manage') },
      ] },
    ],
  };
}

// One crewmate (from roster) under `top`: their name, when they were
// hired, what they've caught and earned, how long until overtime, and Back,
// Rename and Fire. `note` goes first (what just changed). Crew hired before
// hire dates were kept have no date, and only their trips since count.
function mateView(db, server, userId, top, mate, note) {
  const now = Date.now();
  const { label, emoji, noun } = JOBS[mate.job];
  const relief = db.relief(server.key, userId);
  const old = !mate.hired_at;
  const lines = [
    ...(note ? [note, ''] : []),
    `${emoji} ${capital(noun)} · ${label}`,
    old ? '📅 Hired before hire dates were kept' : `📅 Hired <t:${stamp(mate.hired_at)}:D> (<t:${stamp(mate.hired_at)}:R>)`,
    ...(mate.hurt_until > now ? [`🩹 Hurt, back <t:${stamp(mate.hurt_until)}:R>. Workers' comp has it covered.`] : []),
    `⏱️ ${capital(untilOvertime(mate, relief, paydayText(db, server, userId)))}`,
    `🎒 Caught for you: ${formatMoney(mate.caught)}`,
    `💵 Earned in wages: ${formatMoney(mate.wages)}`,
    `🧾 Owed this pay period: ${formatMoney(mate.owed)}`,
    ...(old ? ['', '*What they caught and earned only counts since hire dates began.*'] : []),
  ];
  const id = (action) => `crew:mate:${mate.id}:${action}`;
  return {
    embeds: [{ ...top, title: `#${mate.number} ${mate.name}`, description: lines.join('\n') }],
    components: [{ type: 1, components: [
      { type: 2, style: 2, label: '↩ Back', custom_id: id('back') },
      { type: 2, style: 1, label: '✏️ Rename', custom_id: id('rename') },
      { type: 2, style: 4, label: 'Fire', custom_id: id('fire') },
    ] }],
  };
}

// A job's crew, outfit and how many of them are able to work right now.
function jobCrew(db, server, userId, job, now = Date.now()) {
  const { outfit, room } = outfitOf(db, server.key, userId, job);
  const relief = db.relief(server.key, userId);
  const mates = db.crew(server.key, userId).filter((c) => c.job === job);
  return { outfit, room, mates, ready: mates.filter((c) => c.hurt_until <= now && !offShift(relief, c)).length };
}

// Why someone can't hire for `job` right now, or null if they can.
function cantHire(prefix, db, server, userId, job) {
  if (!db.licenses(server.key, userId).includes('workers_comp')) return noComp(prefix);
  const { outfit, room, mates } = jobCrew(db, server, userId, job);
  const { noun, kind, start } = JOBS[job];
  if (mates.length >= room) return `👷 ${outfit?.name ?? capital(start)} only has room for ${plural(room, noun)}. A bigger ${KINDS[kind].noun} from \`${prefix}shop\` has room for more.`;
  const cost = hirePrice(mates.length);
  const cash = db.cents(server.key, userId);
  return cash < cost ? `Hiring another ${noun} costs ${formatMoney(cost)}. You only have ${formatMoney(cash)}.` : null;
}

// ?crew hire under `top`: the job picked (fish to start) with its room,
// price, wage and how far from being the boss, a dropdown of the jobs, and
// Hire, greyed out while they can't.
function hireView(prefix, db, server, userId, top, job) {
  const { label, emoji, noun, comp, start } = JOBS[job];
  const { outfit, room, mates, ready } = jobCrew(db, server, userId, job);
  const cost = hirePrice(mates.length);
  const why = cantHire(prefix, db, server, userId, job);
  const toBoss = BOSS - ready;
  const id = (action) => `crew:hire:${job}:${action}`;
  return {
    embeds: [{
      ...top,
      title: '👷 Hire crew',
      description: [
        `## ${emoji} ${label}`,
        `${outfit?.name ?? capital(start)} · ${mates.length}/${room === Infinity ? '∞' : room} ${noun}s`,
        '',
        why ?? `Hiring a ${noun} costs ${formatMoney(cost)}.`,
        `Their wage is ${wageLine(job)} (+${comp}% workers' comp), paid every payday.`,
        toBoss <= 0 ? "🧢 You're the boss here: you can't get hurt on the job." : `🧢 ${toBoss} more able to work and you're the boss: you can't get hurt ${label.toLowerCase()}.`,
      ].join('\n'),
      footer: { text: 'Pick a job, then press Hire and name them (one word)' },
    }],
    components: [
      { type: 1, components: [{ type: 3, custom_id: id('job'), placeholder: 'Pick a job', options: Object.entries(JOBS).map(([j, c]) => ({ label: c.label, value: j, emoji: { name: c.emoji }, description: capital(c.noun), default: j === job })) }] },
      { type: 1, components: [{ type: 2, style: 3, label: 'Hire', custom_id: id('hire'), disabled: !!why }] },
    ],
  };
}

// The hire, said on the embed it was made from, and whether it made them the boss.
function hiredEmbed(top, job, name, price, before) {
  const { label, noun, comp } = JOBS[job];
  const boss = before.ready < BOSS && before.ready + 1 >= BOSS
    ? `\n🧢 That's ${BOSS} able to work: you're the boss now, so you can't get hurt ${label.toLowerCase()} while they're all able to work.`
    : '';
  const count = `${before.mates.length + 1}/${before.room === Infinity ? '∞' : before.room}`;
  return {
    ...top,
    title: '👷 Hired!',
    description: `**${name}** has been hired as a ${noun} for ${lost(price)}. ${label} crew: ${count}.\nTheir wage is ${wageLine(job)} (+${comp}% workers' comp), paid every payday.${boss}`,
  };
}

// The forms: a crewmate to manage (a number or a name), a new name for
// one, and a name for a hire, suggesting one nobody on the crew has.
const box = (label, extra) => ({ type: 1, components: [{ type: 4, custom_id: 'name', label, style: 1, min_length: 1, max_length: NAME_MAX, ...extra }] });
const manageForm = (page) => ({ custom_id: `crew:list:${page}:form`, title: 'Manage a crewmate', components: [box('Number or name', { placeholder: 'e.g. 3 or Rick' })] });
const renameForm = (mate) => ({ custom_id: `crew:mate:${mate.id}:form`, title: `Rename ${mate.name}`.slice(0, 45), components: [box('New name (one word, no spaces)', { placeholder: mate.name })] });
function hireForm(db, server, userId, job) {
  const names = new Set(db.crew(server.key, userId).map((c) => c.name.toLowerCase()));
  const free = NAMES.filter((n) => !names.has(n.toLowerCase()));
  const suggestion = free.length ? free[randomInt(free.length)] : null;
  return {
    custom_id: `crew:hire:${job}:form`,
    title: `Hire a ${JOBS[job].noun}`,
    components: [box('Name (one word, no spaces)', suggestion ? { placeholder: `e.g. ${suggestion}` } : {})],
  };
}

// Each job's outfit, crew (who's hurt or sitting out overtime) and next hire, then payday.
function overview({ prefix, user, server, db }) {
  const now = Date.now();
  const crew = db.crew(server.key, user.id);
  const relief = db.relief(server.key, user.id);
  const sections = Object.entries(JOBS).map(([job, { label, emoji, noun, start, comp }]) => {
    const { outfit, room } = outfitOf(db, server.key, user.id, job);
    const mine = crew.filter((c) => c.job === job);
    const ready = mine.filter((c) => c.hurt_until <= now && !offShift(relief, c)).length;
    const where = outfit?.name ?? start[0].toUpperCase() + start.slice(1);
    const lines = [`${emoji} **${label}** · ${where} (${mine.length}/${room === Infinity ? '∞' : room} ${noun}s) · ${wageLine(job)} each (+${comp}% workers' comp)`];
    if (mine.length) lines.push(mine.map((c) => (c.hurt_until > now ? `${c.name} (hurt, back <t:${stamp(c.hurt_until)}:R>)` : offShift(relief, c) ? `${c.name} (off for overtime)` : c.name)).join(' · '));
    if (ready >= BOSS) lines.push("🧢 You're the boss here: you can't get hurt on the job.");
    lines.push(mine.length < room ? `Next hire: ${formatMoney(hirePrice(mine.length))}` : `Full: a bigger ${KINDS[JOBS[job].kind].noun} from \`${prefix}shop\` has room for more.`);
    return lines.join('\n');
  });
  const pay = nextPayday(db, server.key, user.id);
  const head = pay
    ? `💰 Payday <t:${stamp(pay.at)}:R>: ${lost(pay.wages)} in wages + ${lost(pay.comp)} workers' comp so far.`
    : crew.length ? "💰 No wages owed: payday's clock starts with your crew's next trip." : `Crew catch alongside you on every trip and take a share of your risk of the hospital. With ${BOSS} able to work in a job, you're the boss and can't get hurt.`;
  const comp = db.licenses(server.key, user.id).includes('workers_comp') ? '' : `\nYou need Workers' Comp Insurance from \`${prefix}shop\` before you can hire anyone.`;
  return [`👷 **Your crew**\n${head}${comp}`, ...sections, usage(prefix)];
}

// Every job's crew and how far each is from overtime, or until when they're
// on it (or sitting it out). `on` and `off` switch relief.
function overtime(arg, { prefix, user, server, db, reply }) {
  const crew = db.crew(server.key, user.id);
  const pay = nextPayday(db, server.key, user.id);
  const until = pay ? `payday <t:${stamp(pay.at)}:R>` : 'payday';
  const switched = arg?.toLowerCase();
  if (switched === 'off') {
    db.setRelief(server.key, user.id, false);
    return reply("⏱️ Overtime relief is off: everyone works, at 1.5× once they're on overtime.");
  }
  if (switched === 'on') {
    db.setRelief(server.key, user.id, true);
    const off = crew.filter((c) => offShift(true, c));
    return reply(`😴 Overtime relief is on: anyone who reaches overtime sits out until payday.${off.length ? `\n${reliefLine(db, server.key, user.id, off, prefix)}` : ''}`);
  }
  if (arg) return reply(`Usage: \`${prefix}crew overtime [on|off]\``);

  const relief = db.relief(server.key, user.id);
  const sections = Object.entries(JOBS).map(([job, { label, emoji, noun }]) => {
    const mine = crew.filter((c) => c.job === job);
    const lines = mine.map((c) => `${c.name}: ${c.energy < SHIFT ? `${SHIFT - c.energy} energy until overtime` : relief ? `off until ${until}` : `on overtime (1.5×) until ${until}`}`);
    return `${emoji} **${label}**\n${lines.length ? lines.join('\n') : `No ${noun}s.`}`;
  });
  return reply([
    `⏱️ **Overtime** · relief is ${relief ? 'on' : 'off'}\nEach crewmate's first ${SHIFT} energy of trips in a pay period is at their usual wage, then 1.5× until payday.`,
    ...sections,
    `\`${prefix}crew overtime on\` gives anyone who reaches overtime the rest of the pay period off; \`${prefix}crew overtime off\` keeps them working at 1.5×.`,
  ]);
}

// Paying the crew what they're owed so far, in cash. The pay period keeps
// running, so overtime still counts until payday.
function payroll({ user, server, db, track, reply }) {
  const pay = nextPayday(db, server.key, user.id);
  if (!pay?.wages) return reply("💰 Your crew isn't owed anything right now.");
  const cost = pay.wages + pay.comp;
  if (!db.payCrewEarly(server.key, user.id, cost)) return reply(`Paying your crew now costs ${formatMoney(cost)}. You only have ${formatMoney(db.cents(server.key, user.id))}.`);
  track.lost('crew', cost);
  return reply(`💰 You paid your crew early: ${lost(pay.wages)} in wages + ${lost(pay.comp)} workers' comp. Overtime still counts until payday <t:${stamp(pay.at)}:R>.`);
}
