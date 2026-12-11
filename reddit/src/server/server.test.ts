import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import type {AddressInfo, Server} from 'node:net'
import {after, before, beforeEach, test} from 'node:test'
import {type Context, realtime, redis, runWithContext} from '@devvit/web/server'
import {
  type DailyScoreRsp,
  Endpoint,
  type ErrorRsp,
  type InitRsp,
  type LobbyRsp,
  type RoomRsp,
} from '../shared/api.ts'
import {setDictionary} from './dictionary.ts'
import {onReq} from './server.ts'

// A small in-memory stand-in for the Redis calls the server makes.
const kv = new Map<string, string>()
const zsets = new Map<string, Map<string, number>>()
const sent: unknown[] = []
const zset = (key: string) => {
  const z = zsets.get(key) ?? new Map<string, number>()
  zsets.set(key, z)
  return z
}
const sorted = (key: string) =>
  [...zset(key)].map(([member, score]) => ({member, score}))
// biome-ignore lint/suspicious/noExplicitAny: test double
const r = redis as any
Object.assign(r, {
  get: async (k: string) => kv.get(k),
  set: async (k: string, v: string, o?: {nx?: boolean}) => {
    if (o?.nx && kv.has(k)) return ''
    kv.set(k, v)
    return 'OK'
  },
  mGet: async (keys: string[]) => keys.map(k => kv.get(k) ?? null),
  expire: async () => {},
  incrBy: async (k: string, n: number) => {
    const v = Number(kv.get(k) ?? 0) + n
    kv.set(k, `${v}`)
    return v
  },
  zAdd: async (k: string, ...ms: {member: string; score: number}[]) => {
    for (const m of ms) zset(k).set(m.member, m.score)
    return ms.length
  },
  zRem: async (k: string, ms: string[]) => {
    for (const m of ms) zset(k).delete(m)
    return ms.length
  },
  zScore: async (k: string, m: string) => zset(k).get(m),
  zRemRangeByScore: async (k: string, min: number, max: number) => {
    for (const {member, score} of sorted(k))
      if (score >= min && score <= max) zset(k).delete(member)
    return 0
  },
  zRange: async (
    k: string,
    start: number,
    stop: number,
    o?: {reverse?: boolean},
  ) => {
    const all = sorted(k).sort((a, b) =>
      o?.reverse ? b.score - a.score : a.score - b.score,
    )
    return all.slice(start, stop + 1)
  },
  watch: async () => {
    const ops: (() => void)[] = []
    return {
      unwatch: async () => {},
      multi: async () => {},
      set: async (k: string, v: string) => {
        ops.push(() => kv.set(k, v))
      },
      exec: async () => {
        for (const op of ops) op()
        return ops.map(() => 'OK')
      },
    }
  },
})
// biome-ignore lint/suspicious/noExplicitAny: test double
;(realtime as any).send = async (_channel: string, msg: unknown) => {
  sent.push(msg)
}

let server: Server
let serverURL: string
let user = {userId: 't2_host', username: 'hostuser'}

before(async () => {
  setDictionary('CAT\nTAB\n')
  server = createServer(async (req, rsp) => {
    await runWithContext(
      {appName: 'word-theft', postId: 't3_123', ...user} as unknown as Context,
      () => onReq(req, rsp),
    )
  })
  await new Promise<void>(resolve =>
    server.listen(0, '127.0.0.1', () => resolve()),
  )
  serverURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close(err => (err ? reject(err) : resolve())),
  )
})

beforeEach(() => {
  kv.clear()
  zsets.clear()
  sent.length = 0
  user = {userId: 't2_host', username: 'hostuser'}
})

const post = (endpoint: string, body: unknown) =>
  fetch(`${serverURL}/${endpoint}`, {
    body: JSON.stringify(body),
    headers: {'Content-Type': 'application/json'},
    method: 'POST',
  })
const letters = 'CATABCDEFGHIJKLMNOPQRSTUV'.split('')

test('init returns the day, category and empty leaderboard', async () => {
  const rsp = await fetch(`${serverURL}/${Endpoint.Init}`)
  assert.equal(rsp.status, 200)
  const init: InitRsp = await rsp.json()
  assert.match(init.date, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(init.username, 'hostuser')
  assert.ok(init.category.name)
  assert.deepEqual(init.leaderboard, [])
  assert.equal(init.myBest, null)
})

test('a full 1v1 flow: create, lobby, join, move, realtime push', async () => {
  let rsp = await post(Endpoint.Room, {
    action: 'create',
    roomCode: 'ROOM42',
    letters,
  })
  assert.equal(rsp.status, 200)

  user = {userId: 't2_guest', username: 'guestuser'}
  const lobby: LobbyRsp = await (
    await fetch(`${serverURL}/${Endpoint.Lobby}`)
  ).json()
  assert.deepEqual(
    lobby.rooms.map(r => [r.roomCode, r.hostName]),
    [['ROOM42', 'hostuser']],
  )

  rsp = await post(Endpoint.Room, {action: 'join', roomCode: 'ROOM42'})
  const joined: RoomRsp = await rsp.json()
  assert.equal(joined.status, 'active')
  assert.equal(joined.role, 'GUEST')
  assert.equal(
    ((await (await fetch(`${serverURL}/${Endpoint.Lobby}`)).json()) as LobbyRsp)
      .rooms.length,
    0,
  )

  rsp = await post(Endpoint.Room, {
    action: 'move',
    roomCode: 'ROOM42',
    word: 'CAT',
    path: [0, 1, 2],
  })
  const moved: RoomRsp = await rsp.json()
  assert.deepEqual(moved.owners.slice(0, 3), ['GUEST', 'GUEST', 'GUEST'])
  assert.equal(sent.length, 3)
  assert.equal(JSON.stringify(sent).includes('t2_'), false)
})

test('words outside the dictionary are rejected', async () => {
  await post(Endpoint.Room, {action: 'create', roomCode: 'ROOM42', letters})
  user = {userId: 't2_guest', username: 'guestuser'}
  await post(Endpoint.Room, {action: 'join', roomCode: 'ROOM42'})
  const rsp = await post(Endpoint.Room, {
    action: 'move',
    roomCode: 'ROOM42',
    word: 'CATA',
    path: [0, 1, 2, 3],
  })
  assert.equal(rsp.status, 400)
  assert.match(((await rsp.json()) as ErrorRsp).error, /dictionary/)
})

test('daily score keeps each player best and ranks them', async () => {
  const date = new Date().toISOString().slice(0, 10)
  await post(Endpoint.DailyScore, {
    date,
    score: 40,
    wave: 2,
    words: 9,
    longest: 'CAT',
  })
  let rsp = await post(Endpoint.DailyScore, {
    date,
    score: 20,
    wave: 1,
    words: 3,
    longest: 'CAT',
  })
  let body: DailyScoreRsp = await rsp.json()
  assert.equal(body.best, 40)
  assert.equal(body.rank, 1)

  user = {userId: 't2_guest', username: 'guestuser'}
  rsp = await post(Endpoint.DailyScore, {
    date,
    score: 55,
    wave: 3,
    words: 12,
    longest: 'TAB',
  })
  body = await rsp.json()
  assert.equal(body.rank, 1)
  assert.deepEqual(
    body.leaderboard.map(e => e.name),
    ['guestuser', 'hostuser'],
  )
})

test('daily score rejects old dates and impossible scores', async () => {
  let rsp = await post(Endpoint.DailyScore, {date: '2020-01-01', score: 10})
  assert.equal(rsp.status, 400)
  const date = new Date().toISOString().slice(0, 10)
  rsp = await post(Endpoint.DailyScore, {date, score: 99999})
  assert.equal(rsp.status, 400)
})

test('logged-out players cannot join rooms', async () => {
  user = {userId: undefined, username: undefined} as unknown as typeof user
  const rsp = await post(Endpoint.Room, {action: 'join', roomCode: 'ROOM42'})
  assert.equal(rsp.status, 401)
})

test('wrong method and unknown paths are 404', async () => {
  let rsp = await fetch(`${serverURL}/${Endpoint.Room}`)
  assert.equal(rsp.status, 404)
  rsp = await fetch(serverURL)
  assert.equal(rsp.status, 404)
  assert.deepEqual<ErrorRsp>(await rsp.json(), {
    error: 'not found',
    status: 404,
  })
})
