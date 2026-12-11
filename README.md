# Word Theft

A daily word game for Reddit, built on [Devvit Web](https://developers.reddit.com/docs). Each game lives inside a Reddit post. Everyone in the post plays on the same board, and any word on it can be stolen.

> **Status:** early. This README describes the planned game. The code is not written yet.

## How to play

1. Each daily post deals a shared pool of letters. Everyone sees the same pool.
2. **Make a word.** Use pool letters to spell a word of 3 or more letters. It goes on the board under your name.
3. **Steal a word.** Take any word on the board, add one or more pool letters, and rearrange them into a longer word. The new word must use every letter of the old one.
   - Example: `RATE` + `S` → `STARE` is a steal.
   - Adding a plain ending does not count. `RATE` + `S` → `RATES` is rejected, because the old word still sits whole inside the new one.
4. The thief takes the word and its points. The player who lost the word loses those points.
5. Pool letters are never used up, so everyone can keep playing all day.
6. Each player gets a set number of moves per day, so no single player can take over the board.

## Scoring

Longer words are worth more. A word scores more than its letter count, so a long steal can swing the leaderboard. The exact points table will be set during playtesting.

The board and the leaderboard reset with each new daily post.

## Running it

You need Node.js 22 or newer and a Reddit account.

```bash
npm install
```

```bash
npx devvit login
```

```bash
npm run dev
```

`npm run dev` starts a playtest on a test subreddit you moderate. Reddit gives you a link to a test post where you can play the current build.

To publish to Reddit's app directory:

```bash
npx devvit upload
```

```bash
npx devvit publish
```

## How it works

- **Client:** a web page that runs inside the Reddit post and shows the pool, the board and the leaderboard.
- **Server:** checks every move. It confirms the word is in the dictionary, that a steal uses all the old letters plus at least one pool letter, and that it is not just the old word with an ending added.
- **Storage:** Devvit's Redis holds the board, scores and move counts for each post.
- **Daily posts:** a scheduled job creates a new game post each day. Moderators can also create one from the subreddit menu.
- **Dictionary:** a public-domain English word list, bundled with the server.

## License

MIT
