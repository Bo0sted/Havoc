// Why money is moving right now: the command being run (its timers and
// clicks included), or 'payday', 'milestone', 'event', 'refund'. The router
// sets it; db.js reads it whenever a wallet changes, for ?transactions.
import { AsyncLocalStorage } from 'node:async_hooks';

const current = new AsyncLocalStorage();

export const because = (reason, fn) => current.run(reason, fn);
export const reason = () => current.getStore() ?? null;
