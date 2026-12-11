import {once} from 'node:events'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {context, realtime, reddit, redis} from '@devvit/web/server'
import type {
  PartialJsonValue,
  TriggerResponse,
  UiResponse,
} from '@devvit/web/shared'
import {
  type DailyScoreReq,
  type DailyScoreRsp,
  Endpoint,
  EndpointMethod,
  type ErrorRsp,
  type InitRsp,
  type LeaderEntry,
  type LobbyEntry,
  type LobbyRsp,
  MAX_DAILY_SCORE,
  type RoomBroadcast,
  type RoomReq,
  type RoomRsp,
  roomChannel,
  utcDateKey,
} from '../shared/api.ts'
import {categoryById, categoryForDate} from '../shared/categories.ts'
import {
  broadcastRoom,
  type Player,
  publicRoom,
  ROOM_CODE_RE,
  type Room,
  RuleError,
  transition,
} from '../shared/rules.ts'
import {isWord} from './dictionary.ts'

/** Rooms expire an hour after their last change. */
const ROOM_TTL_MS = 60 * 60 * 1000
/** Lobby lists waiting rooms created in the last 10 minutes. */
const LOBBY_WINDOW_MS = 10 * 60 * 1000
const LOBBY_KEY = 'wt:lobby'
const DAILY_TTL_MS = 40 * 24 * 60 * 60 * 1000

type AnyRsp =
  | InitRsp
  | RoomRsp
  | LobbyRsp
  | DailyScoreRsp
  | UiResponse
  | TriggerResponse
  | Record<string, never>

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function onReq(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  try {
    await route(reqMsg, rspMsg)
  } catch (err) {
    if (err instanceof HttpError || err instanceof RuleError) {
      const status = err instanceof HttpError ? err.status : 400
      writeJson<ErrorRsp>(status, {error: err.message, status}, rspMsg)
      return
    }
    console.error(`server error; ${err instanceof Error ? err.stack : err}`)
    writeJson<ErrorRsp>(
      500,
      {error: 'Connection unavailable. Please try again.', status: 500},
      rspMsg,
    )
  }
}

async function route(
  reqMsg: IncomingMessage,
  rspMsg: ServerResponse,
): Promise<void> {
  const endpoint = reqMsg.url?.split('?')[0]?.slice(1) as Endpoint
  const method = EndpointMethod[endpoint]

  if (method !== reqMsg.method) throw new HttpError(404, 'not found')
  let rsp: AnyRsp
  switch (endpoint) {
    case Endpoint.Init:
      rsp = await routeInit()
      break
    case Endpoint.Room:
      rsp = await routeRoom(await readJson<RoomReq>(reqMsg))
      break
    case Endpoint.Lobby:
      rsp = await routeLobby()
      break
    case Endpoint.DailyScore:
      rsp = await routeDailyScore(await readJson<DailyScoreReq>(reqMsg))
      break
    case Endpoint.OnMenuNewPost:
      rsp = await routeMenuNewPost()
      break
    case Endpoint.OnAppInstall:
      await createDailyPost(utcDateKey(Date.now()))
      rsp = {}
      break
    case Endpoint.OnDailyPost:
      await createDailyPost(utcDateKey(Date.now()))
      rsp = {}
      break
    default:
      endpoint satisfies never
      throw new HttpError(404, 'not found')
  }

  writeJson<PartialJsonValue>(200, rsp, rspMsg)
}

// ---------------------------------------------------------------------------
// Init and daily leaderboard

async function routeInit(): Promise<InitRsp> {
  const date = utcDateKey(Date.now())
  const category = categoryForDate(date)
  const username = context.username ?? null
  const [leaderboard, myBest] = await Promise.all([
    topScores(date),
    username ? redis.zScore(dailyKey(date), username) : undefined,
  ])
  return {
    username,
    date,
    category: {id: category.id, name: category.name, emoji: category.emoji},
    leaderboard,
    myBest: myBest ?? null,
  }
}

async function routeDailyScore(req: DailyScoreReq): Promise<DailyScoreRsp> {
  const username = requireUser().name
  const now = Date.now()
  const today = utcDateKey(now)
  const yesterday = utcDateKey(now - 24 * 60 * 60 * 1000)
  // A run that starts just before midnight UTC can finish after it.
  if (req.date !== today && req.date !== yesterday)
    throw new HttpError(400, 'That daily board has closed')
  if (
    !Number.isInteger(req.score) ||
    req.score < 0 ||
    req.score > MAX_DAILY_SCORE
  )
    throw new HttpError(400, 'Invalid score')

  const key = dailyKey(req.date)
  const old = await redis.zScore(key, username)
  if (old === undefined || req.score > old) {
    await redis.zAdd(key, {member: username, score: req.score})
    await redis.expire(key, DAILY_TTL_MS / 1000)
  }
  const best = Math.max(old ?? 0, req.score)
  const all = await redis.zRange(key, 0, 99, {by: 'rank', reverse: true})
  const index = all.findIndex(e => e.member === username)
  return {
    best,
    rank: index === -1 ? null : index + 1,
    leaderboard: all.slice(0, 10).map(e => ({name: e.member, score: e.score})),
  }
}

async function topScores(date: string): Promise<LeaderEntry[]> {
  const top = await redis.zRange(dailyKey(date), 0, 9, {
    by: 'rank',
    reverse: true,
  })
  return top.map(e => ({name: e.member, score: e.score}))
}

function dailyKey(date: string): string {
  return `wt:daily:${date}`
}

// ---------------------------------------------------------------------------
// 1v1 rooms

async function routeRoom(req: RoomReq): Promise<RoomRsp> {
  const player = requireUser()
  if (
    !req ||
    typeof req.roomCode !== 'string' ||
    !ROOM_CODE_RE.test(req.roomCode)
  )
    throw new HttpError(400, 'Invalid room request')
  await rateLimit(player.id, req.action === 'create' ? 20 : 600)

  if (
    req.action === 'move' &&
    (typeof req.word !== 'string' || !isWord(req.word))
  )
    throw new RuleError('Word not found in dictionary')

  const key = roomKey(req.roomCode)
  const now = Date.now()
  for (let attempt = 0; attempt < 8; attempt++) {
    const tx = await redis.watch(key)
    const raw = await redis.get(key)
    const old: Room | null = raw ? JSON.parse(raw) : null
    let next: Room
    try {
      const category =
        (old && req.action !== 'rematch' && categoryById(old.categoryId)) ||
        categoryForDate(utcDateKey(now))
      next = transition(old, req, player, now, category)
    } catch (err) {
      await tx.unwatch()
      throw err
    }
    if (req.action === 'read' || JSON.stringify(old) === JSON.stringify(next)) {
      await tx.unwatch()
      return publicRoom(next, player.id)
    }

    await tx.multi()
    await tx.set(key, JSON.stringify(next), {
      expiration: new Date(now + ROOM_TTL_MS),
    })
    let committed = false
    try {
      const results = await tx.exec()
      committed = Array.isArray(results) && results.length > 0
    } catch {
      committed = false
    }
    if (!committed) continue

    await afterRoomChange(req.action, next, now)
    return publicRoom(next, player.id)
  }
  throw new HttpError(409, 'Room busy. Try again.')
}

async function afterRoomChange(
  action: RoomReq['action'],
  room: Room,
  now: number,
): Promise<void> {
  if (action === 'create')
    await redis.zAdd(LOBBY_KEY, {member: room.roomCode, score: now})
  else if (action === 'join') await redis.zRem(LOBBY_KEY, [room.roomCode])
  try {
    await realtime.send<RoomBroadcast>(roomChannel(room.roomCode), {
      room: broadcastRoom(room),
    })
  } catch (err) {
    // Clients also poll, so a missed push only delays the update.
    console.warn(`realtime send failed; ${err}`)
  }
}

async function routeLobby(): Promise<LobbyRsp> {
  const now = Date.now()
  await redis.zRemRangeByScore(LOBBY_KEY, 0, now - LOBBY_WINDOW_MS)
  const entries = await redis.zRange(LOBBY_KEY, 0, 19, {
    by: 'rank',
    reverse: true,
  })
  if (!entries.length) return {rooms: []}
  const raws = await redis.mGet(entries.map(e => roomKey(e.member)))
  const me = context.userId
  const rooms: LobbyEntry[] = []
  for (const raw of raws) {
    if (!raw) continue
    const room: Room = JSON.parse(raw)
    if (room.status !== 'waiting' || room.hostId === me) continue
    rooms.push({
      roomCode: room.roomCode,
      hostName: room.hostName,
      createdAt: room.createdAt,
    })
  }
  return {rooms: rooms.slice(0, 8)}
}

function roomKey(roomCode: string): string {
  return `wt:room:${roomCode}`
}

function requireUser(): Player {
  const id = context.userId
  if (!id) throw new HttpError(401, 'Log in to Reddit to play this mode')
  return {id, name: context.username ?? 'Redditor'}
}

async function rateLimit(userId: string, perMinute: number): Promise<void> {
  const minute = Math.floor(Date.now() / 60_000)
  const key = `wt:rate:${userId}:${minute}`
  const count = await redis.incrBy(key, 1)
  if (count === 1) await redis.expire(key, 120)
  if (count > perMinute)
    throw new HttpError(429, 'Too many requests. Try again shortly.')
}

// ---------------------------------------------------------------------------
// Posts

async function routeMenuNewPost(): Promise<UiResponse> {
  const post = await submitGamePost(utcDateKey(Date.now()), 'Word Theft')
  return {
    showToast: {text: 'Word Theft post created.', appearance: 'success'},
    navigateTo: post.url,
  }
}

/** Creates one daily post per subreddit per UTC day. */
async function createDailyPost(date: string): Promise<void> {
  const claimed = await redis.set(`wt:dailypost:${date}`, '1', {
    nx: true,
    expiration: new Date(Date.now() + DAILY_TTL_MS),
  })
  if (!claimed) return
  await submitGamePost(date, 'Word Theft Daily')
}

async function submitGamePost(
  date: string,
  prefix: string,
): Promise<{url: string}> {
  const category = categoryForDate(date)
  const day = new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
  return reddit.submitCustomPost({
    title: `${prefix} · ${day} · Category: ${category.emoji} ${category.name}`,
    postData: {date},
    textFallback: {
      text: `Word Theft: trace words on a 5×5 grid to claim tiles and steal your rival's. Today's category is ${category.name}. Open this post on new Reddit or the app to play.`,
    },
  })
}

// ---------------------------------------------------------------------------
// HTTP helpers

async function readJson<T>(reqMsg: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = []
  reqMsg.on('data', chunk => chunks.push(chunk))
  await once(reqMsg, 'end')
  try {
    return JSON.parse(`${Buffer.concat(chunks)}`)
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
}

function writeJson<T extends PartialJsonValue>(
  status: number,
  json: Readonly<T>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json)
  const len = Buffer.byteLength(body)
  rsp.writeHead(status, {
    'Content-Length': len,
    'Content-Type': 'application/json',
  })
  rsp.end(body)
}
