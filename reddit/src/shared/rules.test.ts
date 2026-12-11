import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  CATEGORIES,
  CATEGORY_STRENGTH_BONUS,
  categoryById,
  categoryForDate,
  isCategoryWord,
} from './categories.ts'
import {
  type Player,
  publicRoom,
  type Room,
  type RoomInput,
  transition,
} from './rules.ts'

const host: Player = {id: 't2_host', name: 'hostuser'}
const guest: Player = {id: 't2_guest', name: 'guestuser'}
const animals = mustCategory('animals')
const food = mustCategory('food')
function mustCategory(id: string) {
  const c = categoryById(id)
  if (!c) throw new Error(`missing category ${id}`)
  return c
}
const letters = 'CATABCDEFGHIJKLMNOPQRSTUV'.split('')
const create = (): Room =>
  transition(
    null,
    {action: 'create', roomCode: 'ABCDEF', letters},
    host,
    1000,
    food,
  )

test('joining a waiting room starts the match for both players', () => {
  const waiting = create()
  assert.equal(waiting.status, 'waiting')
  const active = transition(waiting, {action: 'join'}, guest, 2000, food)
  assert.equal(active.status, 'active')
  assert.equal(active.startedAt, 2000)
  assert.equal(active.guestName, 'guestuser')
  assert.equal(publicRoom(active, host.id).role, 'HOST')
  assert.equal(publicRoom(active, guest.id).role, 'GUEST')
  assert.equal('hostId' in publicRoom(active, guest.id), false)
})

test('rejoining keeps the clock and a third player cannot join', () => {
  const room = transition(create(), {action: 'join'}, guest, 2000, food)
  assert.equal(
    transition(room, {action: 'join'}, guest, 3000, food).startedAt,
    2000,
  )
  const other = {id: 't2_other', name: 'other'}
  assert.throws(
    () => transition(room, {action: 'join'}, other, 3000, food),
    /full/,
  )
})

test('the host opening their own room does not start it', () => {
  assert.equal(
    transition(create(), {action: 'join'}, host, 2000, food).status,
    'waiting',
  )
})

test('moves claim tiles and reject repeats, bad paths and late moves', () => {
  const room = transition(create(), {action: 'join'}, guest, 2000, food)
  const move: RoomInput = {action: 'move', word: 'CAT', path: [0, 1, 2]}
  const next = transition(room, move, host, 3000, food)
  assert.deepEqual(next.owners.slice(0, 3), ['HOST', 'HOST', 'HOST'])
  assert.deepEqual(next.strengths.slice(0, 3), [3, 3, 3])
  assert.equal(next.hostWords, 1)
  assert.equal(next.lastEvent?.bonus, false)
  assert.throws(() => transition(next, move, host, 4000, food), /Already/)
  assert.throws(() => transition(room, move, host, 77_000, food), /ended/)
  assert.throws(
    () => transition(room, {...move, path: [0, 1, 1]}, host, 3000, food),
    /Invalid/,
  )
})

test('category words add strength, so a short word can hold its tiles', () => {
  assert.ok(isCategoryWord(animals, 'CAT'))
  const room = transition(create(), {action: 'join'}, guest, 2000, animals)
  const next = transition(
    room,
    {action: 'move', word: 'CAT', path: [0, 1, 2]},
    host,
    3000,
    animals,
  )
  assert.equal(next.strengths[0], 3 + CATEGORY_STRENGTH_BONUS)
  assert.equal(next.lastEvent?.bonus, true)
  // A plain 4-letter word cannot steal a 5-strength tile.
  assert.throws(
    () =>
      transition(
        next,
        {action: 'move', word: 'BATA', path: [4, 3, 2, 1]},
        guest,
        4000,
        animals,
      ),
    /Blocked/,
  )
})

test('unknown rooms and invalid boards fail', () => {
  assert.throws(
    () => transition(null, {action: 'join'}, guest, 0, food),
    /expired/,
  )
  assert.throws(
    () =>
      transition(
        null,
        {action: 'create', roomCode: 'ABCDEF', letters: []},
        host,
        0,
        food,
      ),
    /board/,
  )
})

test('every day has a category and consecutive days differ', () => {
  const ids = new Set<string>()
  for (let d = 1; d <= CATEGORIES.length; d++) {
    const date = `2027-01-${String(d).padStart(2, '0')}`
    ids.add(categoryForDate(date).id)
  }
  assert.equal(ids.size, CATEGORIES.length)
  assert.notEqual(
    categoryForDate('2027-01-01').id,
    categoryForDate('2027-01-02').id,
  )
})

test('category words match plurals but not unrelated words', () => {
  assert.ok(isCategoryWord(animals, 'CATS'))
  assert.ok(!isCategoryWord(animals, 'CART'))
})
