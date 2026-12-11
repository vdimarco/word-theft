/**
 * 1v1 room state machine, shared by the server (authoritative) and tests.
 * Ported from the Vercel `api/room.js`, with Reddit identities, player names
 * and the daily category bonus added.
 */
import {
  CATEGORY_STRENGTH_BONUS,
  type Category,
  isCategoryWord,
} from './categories.ts'

export const BOARD_SIZE = 25
export const MATCH_SECONDS = 75

export type Side = 'HOST' | 'GUEST'
export type RoomStatus = 'waiting' | 'active'

export type RoomEvent = {
  by: Side
  word: string
  path: number[]
  stolen: number
  bonus: boolean
  ts: number
}

export type Room = {
  roomCode: string
  hostId: string
  guestId: string | null
  hostName: string
  guestName: string | null
  letters: string[]
  categoryId: string
  status: RoomStatus
  startedAt: number | null
  duration: number
  createdAt: number
  owners: (Side | null)[]
  strengths: number[]
  hostUsed: string[]
  guestUsed: string[]
  hostSteals: number
  guestSteals: number
  hostBestSteal: number
  guestBestSteal: number
  hostBestWord: string
  guestBestWord: string
  hostLongest: string
  guestLongest: string
  hostWords: number
  guestWords: number
  lastEvent: RoomEvent | null
}

/** What clients see: no player IDs. */
export type PublicRoom = Omit<Room, 'hostId' | 'guestId'>
export type PublicRoomForPlayer = PublicRoom & {role: Side}

export type RoomInput =
  | {action: 'create'; roomCode: string; letters: string[]}
  | {action: 'join'}
  | {action: 'read'}
  | {action: 'rematch'; letters: string[]}
  | {action: 'move'; word: string; path: number[]}

export type Player = {id: string; name: string}

export class RuleError extends Error {}

function fail(message: string): never {
  throw new RuleError(message)
}

function emptyBoard(): Pick<
  Room,
  | 'owners'
  | 'strengths'
  | 'hostUsed'
  | 'guestUsed'
  | 'hostSteals'
  | 'guestSteals'
  | 'hostBestSteal'
  | 'guestBestSteal'
  | 'hostBestWord'
  | 'guestBestWord'
  | 'hostLongest'
  | 'guestLongest'
  | 'hostWords'
  | 'guestWords'
  | 'lastEvent'
> {
  return {
    owners: Array(BOARD_SIZE).fill(null),
    strengths: Array(BOARD_SIZE).fill(0),
    hostUsed: [],
    guestUsed: [],
    hostSteals: 0,
    guestSteals: 0,
    hostBestSteal: 0,
    guestBestSteal: 0,
    hostBestWord: '',
    guestBestWord: '',
    hostLongest: '',
    guestLongest: '',
    hostWords: 0,
    guestWords: 0,
    lastEvent: null,
  }
}

export function validBoard(letters: unknown): string[] {
  if (
    !Array.isArray(letters) ||
    letters.length !== BOARD_SIZE ||
    letters.some(x => typeof x !== 'string' || !/^[A-Z]$/.test(x))
  )
    fail('Invalid board')
  return letters as string[]
}

export function isAdjacent(a: number, b: number): boolean {
  return (
    a !== b &&
    Math.abs((a % 5) - (b % 5)) <= 1 &&
    Math.abs(Math.floor(a / 5) - Math.floor(b / 5)) <= 1
  )
}

/** Throws unless `path` traces `word` across adjacent, unrepeated tiles. */
export function checkPath(
  letters: readonly string[],
  word: unknown,
  path: unknown,
): asserts word is string {
  if (
    typeof word !== 'string' ||
    !/^[A-Z]{3,25}$/.test(word) ||
    !Array.isArray(path) ||
    path.length !== word.length ||
    new Set(path).size !== path.length
  )
    fail('Invalid word path')
  path.forEach((idx, n) => {
    if (
      !Number.isInteger(idx) ||
      idx < 0 ||
      idx >= BOARD_SIZE ||
      letters[idx] !== word[n]
    )
      fail('Invalid word path')
    if (n && !isAdjacent(idx, path[n - 1])) fail('Tiles must be adjacent')
  })
}

/**
 * Applies one action. Pure: returns a new room or throws a RuleError.
 * The caller checks the word against the dictionary first.
 * `category` is the daily category for bonus scoring.
 */
export function transition(
  old: Room | null,
  input: RoomInput,
  player: Player,
  now: number,
  category: Category,
): Room {
  if (input.action === 'create') {
    if (old) fail('Room code already in use. Create a new invite.')
    return {
      ...emptyBoard(),
      roomCode: input.roomCode,
      hostId: player.id,
      hostName: player.name,
      guestId: null,
      guestName: null,
      letters: validBoard(input.letters),
      categoryId: category.id,
      status: 'waiting',
      startedAt: null,
      duration: MATCH_SECONDS,
      createdAt: now,
    }
  }
  if (!old) fail('Room not found or expired. Ask your friend for a new invite.')
  const room: Room = structuredClone(old)

  if (input.action === 'join') {
    if (player.id === room.hostId || player.id === room.guestId) return room
    if (room.guestId) fail('Room is already full')
    if (room.status !== 'waiting')
      fail('This match has ended. Ask for a new invite.')
    room.guestId = player.id
    room.guestName = player.name
    room.status = 'active'
    room.startedAt = now
    return room
  }

  if (player.id !== room.hostId && player.id !== room.guestId)
    fail('Join this room first')
  if (input.action === 'read') return room

  const endsAt = (room.startedAt ?? 0) + room.duration * 1000
  if (input.action === 'rematch') {
    if (!room.guestId) fail('Wait for your friend to join')
    if (now < endsAt) fail('The current match is still running')
    return {
      ...room,
      ...emptyBoard(),
      letters: validBoard(input.letters),
      categoryId: category.id,
      status: 'active',
      startedAt: now,
    }
  }

  if (input.action !== 'move') fail('Unknown room action')
  if (room.status !== 'active' || now >= endsAt) fail('Match has ended')
  const {word, path} = input
  checkPath(room.letters, word, path)

  const side: Side = player.id === room.hostId ? 'HOST' : 'GUEST'
  const p = side === 'HOST' ? 'host' : 'guest'
  if (room[`${p}Used`].includes(word)) fail('Already played!')

  const bonus = isCategoryWord(category, word)
  const strength = word.length + (bonus ? CATEGORY_STRENGTH_BONUS : 0)
  let stolen = 0
  for (const idx of path) {
    const owner = room.owners[idx]
    if (owner && owner !== side) {
      const held = room.strengths[idx] ?? 0
      if (held >= strength) fail(`Blocked! Need ${held + 1}+ letters`)
      stolen++
    }
  }
  for (const idx of path) {
    room.owners[idx] = side
    room.strengths[idx] = strength
  }
  room[`${p}Used`].push(word)
  room[`${p}Words`]++
  room[`${p}Steals`] += stolen
  if (stolen > room[`${p}BestSteal`]) {
    room[`${p}BestSteal`] = stolen
    room[`${p}BestWord`] = word
  }
  if (word.length > room[`${p}Longest`].length) room[`${p}Longest`] = word
  room.lastEvent = {by: side, word, path: [...path], stolen, bonus, ts: now}
  return room
}

export function publicRoom(room: Room, playerId: string): PublicRoomForPlayer {
  const {hostId, guestId: _guestId, ...rest} = room
  return {...rest, role: playerId === hostId ? 'HOST' : 'GUEST'}
}

export function broadcastRoom(room: Room): PublicRoom {
  const {hostId: _hostId, guestId: _guestId, ...rest} = room
  return rest
}

export const ROOM_CODE_RE = /^[A-Z0-9]{4,10}$/
