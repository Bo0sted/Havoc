import { getJson } from '../web.js';

// One random picture post per use, from meme-api.com: an unofficial,
// open-source service in front of Reddit (github.com/D3vd/Meme_Api). It only
// checks that a post is a picture; with no subreddit it picks one of its own
// meme subreddits. A spoiler post is never shown, nor an NSFW one unless
// NSFW is on for the server (?nsfw), and neither is swapped for another
// (one post per use; only a failure is retried).
const API = 'https://meme-api.com/gimme';

// A subreddit's name as Reddit allows it, with or without "r/" in front.
const SUBREDDIT = /^(?:\/?r\/)?([A-Za-z0-9_]{2,21})$/;

// Haven refuses an embed title over 256 characters rather than cut it.
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// The API's real answers: no such subreddit, and no picture posts in it.
const ANSWERS = new Set([404, 400]);
const RETRY_AFTER = 1_000;

// Anything else that goes wrong (Reddit unreachable, rate limited, a
// timeout) is tried once more, quietly; a second failure goes to the
// router, which logs it and replies with its generic message.
async function fetchPost(url) {
  try {
    return await getJson(url);
  } catch (err) {
    if (ANSWERS.has(err.status)) throw err;
    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER));
    return getJson(url);
  }
}

export default {
  name: 'reddit',
  category: 'fun',
  usage: ['', '<subreddit>'],
  description: 'a random picture post from a meme subreddit, or from the subreddit you name (NSFW posts only on servers with NSFW on, spoiler posts never)',
  cooldown: 5_000,
  rateLimit: { max: 30, per: 60_000 }, // meme-api publishes no limit: a courtesy cap
  async run({ prefix, args, nsfw, reply, replyParts }) {
    const name = args.length === 1 ? SUBREDDIT.exec(args[0])?.[1] : null;
    if (args.length && !name) return reply(`Usage: \`${prefix}reddit\` or \`${prefix}reddit <subreddit>\``);
    let post;
    try {
      post = await fetchPost(name ? `${API}/${name}` : API);
    } catch (err) {
      if (err.status === 404) return reply(`I can't find **r/${name}**.`);
      if (err.status === 400) return reply(`**r/${name}** has no picture posts I can show right now.`);
      throw err;
    }
    // Haven only shows https pictures (up to 512 characters of link).
    if ((post.nsfw && !nsfw) || post.spoiler ||!/^https:\/\//.test(post.url ?? '') || post.url.length > 512) {
      return reply(`That one from **r/${post.subreddit}** isn't something I can post. Try again!`);
    }
    return replyParts({
      embeds: [{
        title: cut(post.title, 256),
        url: post.postLink,
        image: { url: post.url },
        footer: { text: `r/${post.subreddit} · u/${post.author} · ⬆ ${Number(post.ups).toLocaleString('en-US')}` },
      }],
    });
  },
};
