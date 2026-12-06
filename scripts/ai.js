// The AI's switch, run where Havoc runs. From the PC, over SSH:
//   ssh -t havoc 'cd havoc && npm run --silent ai'            a prompt
//   ssh havoc 'cd havoc && npm run --silent ai -- on <model>'   one command
// Commands:
//   on [model]  checks the PC answers with that model (the last one if left
//               out), then switches the AI on for everyone with ?ai on
//   off         switches it off; everyone's ?ai on is kept for when it's back
//   status      whether it's on, with which model, and whether the PC answers
// Havoc reads the switch from the database on every message, so a change
// counts at once, with no restart.
import { createInterface } from 'node:readline/promises';
import { openDb } from '../src/db.js';
import { chat, alive } from '../src/ai.js';

const DB_PATH = process.env.DB_PATH || new URL('../havoc.db', import.meta.url).pathname;
const url = process.env.AI_URL?.replace(/\/+$/, '');
if (!url) {
  console.error("AI_URL isn't set in .env, so there's no AI to switch.");
  process.exit(1);
}
const db = openDb(DB_PATH);
const people = (n) => `${n} ${n === 1 ? 'person has' : 'people have'} AI mode on.`;

async function run([word, model]) {
  const status = db.aiStatus();
  if (word === 'on') {
    model ||= status.model;
    if (!model) return 'Which model? Type on, then its name as the model server knows it.';
    console.log(`Checking the PC answers with ${model} (loading it can take a few seconds)...`);
    try {
      await chat(url, model, [{ role: 'user', content: 'Say hi.' }], { maxTokens: 1 });
    } catch (err) {
      return `The PC didn't answer, so the AI stays ${status.active ? 'on as it was' : 'off'}: ${err.message}`;
    }
    db.setAiStatus(true, 'switched on from the console', model);
    return `AI is on, using ${model}. ${people(db.aiModeCount())}`;
  }
  if (word === 'off') {
    db.setAiStatus(false, 'switched off from the console');
    return "AI is off. Everyone's ?ai on is kept for when it's back.";
  }
  if (word === 'status') {
    const since = status.since ? `, since ${new Date(status.since).toLocaleString()}` : '';
    return [
      `AI is ${status.active ? 'on' : 'off'}${status.model ? `, model ${status.model}` : ''}${since}${status.note ? ` (${status.note})` : ''}.`,
      `The PC ${(await alive(url)) ? 'answers' : "doesn't answer"}.`,
      people(db.aiModeCount()),
    ].join('\n');
  }
  return 'Commands: on [model], off, status, quit';
}

const args = process.argv.slice(2);
if (args.length) {
  console.log(await run(args));
} else {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(await run(['status']));
  for (;;) {
    // Ctrl+D closes the prompt, which ends the wait with an error.
    const line = (await rl.question('havoc-ai> ').catch(() => 'quit')).trim();
    if (['quit', 'exit', 'q'].includes(line)) break;
    if (line) console.log(await run(line.split(/\s+/)));
  }
  rl.close();
}
db.close();
