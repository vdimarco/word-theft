import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transition, publicRoom } from '../api/room.js';
const host = '11111111-1111-4111-8111-111111111111';
const guest = '22222222-2222-4222-8222-222222222222';
const create = () => transition(null, {action:'create', player:host, roomCode:'ABCDEF', letters: 'CATABCDEFGHIJKLMNOPQRSTUV'.split('')}, 1000);
test('invite joins a waiting room and starts the game for both perspectives', () => {
 const waiting = create();
 assert.equal(waiting.status, 'waiting');
 const active = transition(waiting, {action:'join', player:guest}, 2000);
 assert.equal(active.status, 'active');
 assert.equal(active.startedAt, 2000);
 assert.equal(publicRoom(active, host).role, 'HOST');
 assert.equal(publicRoom(active, guest).role, 'GUEST');
 assert.deepEqual(publicRoom(active,host).letters, publicRoom(active,guest).letters);
 assert.equal('hostId' in publicRoom(active,guest), false);
});
test('rejoining never resets the clock and a third player cannot join', () => {
 const room = transition(create(), {action:'join', player:guest}, 2000);
 assert.equal(transition(room,{action:'join',player:guest}, 3000).startedAt,2000);
 assert.throws(()=>transition(room,{action:'join',player:'other'}),/full/);
});
test('a shared player identity does not falsely start a match', () => {
 assert.equal(transition(create(),{action:'join',player:host}).status,'waiting');
});
test('moves share one board, reject duplicates and expired matches', () => {
 const room = transition(create(),{action:'join',player:guest},2000);
 const move = {action:'move',player:host,word:'CAT',path:[0,1,2]};
 const next = transition(room,move,3000);
 assert.deepEqual(next.owners.slice(0,3),['HOST','HOST','HOST']);
 assert.equal(next.hostWords,1);
 assert.throws(()=>transition(next,move,4000),/Already/);
 assert.throws(()=>transition(room,move,77000),/ended/);
 assert.throws(()=>transition(room,{...move,path:[0,1,1]},3000),/Invalid/);
});
test('unknown rooms and invalid boards fail instead of pretending to be live', () => {
 assert.throws(()=>transition(null,{action:'join',player:guest}),/expired/);
 assert.throws(()=>transition(null,{action:'create',player:host,letters:[]}),/board/);
});
