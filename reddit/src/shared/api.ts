import type {PublicRoom, PublicRoomForPlayer, RoomInput} from './rules.ts'

/** Generic error detail for all responses. */
export type ErrorRsp = {error: string; status: number}

export type LeaderEntry = {name: string; score: number}

export type InitRsp = {
  /** Reddit username, or null when logged out. */
  username: string | null
  /** Today's UTC date, `YYYY-MM-DD`. The daily board and category use it. */
  date: string
  category: {id: string; name: string; emoji: string}
  leaderboard: LeaderEntry[]
  myBest: number | null
}

export type RoomReq = RoomInput & {roomCode: string}
export type RoomRsp = PublicRoomForPlayer

/** Sent on the room's realtime channel after every change. */
export type RoomBroadcast = {room: PublicRoom}

export type LobbyEntry = {roomCode: string; hostName: string; createdAt: number}
export type LobbyRsp = {rooms: LobbyEntry[]}

export type DailyScoreReq = {
  date: string
  score: number
  wave: number
  words: number
  longest: string
}
export type DailyScoreRsp = {
  best: number
  rank: number | null
  leaderboard: LeaderEntry[]
}

export type Endpoint = (typeof Endpoint)[keyof typeof Endpoint]
export const Endpoint = {
  Init: 'api/init',
  Room: 'api/room',
  Lobby: 'api/lobby',
  DailyScore: 'api/daily/score',
  OnAppInstall: 'internal/on/app/install',
  OnMenuNewPost: 'internal/on/menu/new-post',
  OnDailyPost: 'internal/cron/daily-post',
} as const

export const EndpointMethod = {
  [Endpoint.Init]: 'GET',
  [Endpoint.Room]: 'POST',
  [Endpoint.Lobby]: 'GET',
  [Endpoint.DailyScore]: 'POST',
  [Endpoint.OnAppInstall]: 'POST',
  [Endpoint.OnMenuNewPost]: 'POST',
  [Endpoint.OnDailyPost]: 'POST',
} as const satisfies {[endpoint: string]: 'GET' | 'POST'}

export function roomChannel(roomCode: string): string {
  return `wt_room_${roomCode}`
}

export function utcDateKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}

/** Highest plausible Solo Conquest score: about 12 waves of 25 tiles. */
export const MAX_DAILY_SCORE = 300
