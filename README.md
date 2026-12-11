# Word Theft

A fast word game on a 5×5 letter grid. Drag across touching letters to spell a word. Every tile in the word becomes yours. A longer word steals tiles from your rival, so you are always fighting over the same board.

This repo holds two versions of the same game:

| Folder | What it is |
|---|---|
| `public/`, `api/` | The original web version, hosted on Vercel with Upstash Redis. |
| `reddit/` | The Reddit version, a [Devvit Web](https://developers.reddit.com/docs) app that runs inside a Reddit post. |

## How to play

- Drag across touching letters (in any direction, including diagonals) to spell a word of 3 or more letters. Let go to claim it.
- Each claimed tile gets a strength equal to the word's length.
- To steal a tile, your word must be stronger than the tile. A 5-letter word takes tiles held by 4-letter words, but not tiles held by 5-letter words.
- Words of 6 or more letters fortify their tiles, which makes them hard to take back.
- You cannot play the same word twice in one match.
- A match lasts 75 seconds.

### Modes

- **Solo Conquest:** claim all 25 tiles to clear a wave and earn 10 more seconds. Amber lock tiles need a longer word to break. Each wave adds more locks.
- **1v1 Bot:** play against a bot that takes visible turns. Pick Chill, Rival or Brutal.
- **1v1 Redditor** (Reddit only): play a live match against another Redditor. Create a challenge and share it, or join an open challenge from the list.

### Daily board and daily category

Everyone gets the same daily board, based on the UTC date. Each day also has a category, such as Animals, Food or Sports. Words in today's category earn a bonus:

- Solo Conquest: +3 seconds for each new category word.
- 1v1 modes: +2 strength, so a short category word can hold its tiles like a longer one.

Tiles claimed with a category word show the category's emoji.

## The Reddit app (`reddit/`)

### What it does on Reddit

- A splash screen in the post shows today's category and the top score. **Play** opens the game full screen.
- Solo Conquest runs on the daily board post to a daily leaderboard. The leaderboard keeps each player's best score for the day.
- 1v1 Redditor matches run on the server. The server checks every move against the word list and the board rules, and pushes each change to both players in real time. Players also poll every few seconds in case a push is missed.
- A scheduled job creates one daily post at 00:00 UTC. The app also creates one when it is installed. Moderators can add more posts from the subreddit menu.

### Requirements

- Node.js 24 or later
- A Reddit account with access to the [Devvit developer platform](https://developers.reddit.com/)

### Commands

Run these in `reddit/`:

```bash
npm install
```

```bash
npm test
```

`npm test` runs the type check, the linter, the unit tests and the build.

```bash
npm run playtest
```

`npm run playtest` uploads a test build and opens it in your test subreddit. Set the subreddit in `devvit.json` under `dev.subreddit`, or pass it to `devvit playtest`.

### How the build works

- `scripts/build-words.mjs` builds `public/words.txt`, about 72,000 words from the SCOWL word list (levels 10–60, English and American), plus the game's own lists. Offensive words are removed.
- Tailwind builds `public/styles.css`. esbuild bundles the fonts into `public/fonts.css`. Reddit's web view cannot load outside CDNs or fonts, so everything ships with the app.
- esbuild bundles the client (`src/client/`) and the server (`src/server/`). The server loads the same word list, so it rejects words the client would reject.

### Layout

| Path | Contents |
|---|---|
| `src/shared/rules.ts` | Room state and move rules for 1v1 matches. |
| `src/shared/categories.ts` | The daily categories and their word lists. |
| `src/shared/api.ts` | Endpoint names and request and response types. |
| `src/server/server.ts` | Routes: init, rooms, lobby, daily scores, menu, install trigger, daily post. |
| `src/client/game.js` | The game client. |
| `public/game.html`, `public/splash.html` | The expanded game view and the in-post splash. |

### Redis keys

| Key | Holds | Expires |
|---|---|---|
| `wt:room:{code}` | One 1v1 room as JSON | 1 hour after the last change |
| `wt:lobby` | Waiting rooms, scored by creation time | Rooms drop off after 10 minutes |
| `wt:daily:{date}` | Best Solo daily score per username | 40 days |
| `wt:dailypost:{date}` | Marker so only one daily post is made | 40 days |
| `wt:rate:{user}:{minute}` | Request count for rate limiting | 2 minutes |

## The web version (`public/`, `api/`)

`public/index.html` is the whole client. `api/room.js` is a Vercel function that stores rooms in Upstash Redis. Run its tests from the repo root:

```bash
npm test
```

## Credits

The word list comes from SCOWL, Copyright 2000-2016 by Kevin Atkinson. See `reddit/NOTICE-SCOWL.txt` for the full notice. The build ships a copy as `words-LICENSE.txt` next to the word list.
