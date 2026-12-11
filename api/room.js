import { Redis } from '@upstash/redis';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
const dictionary = new Set(JSON.parse(readFileSync(new URL('../words.json', import.meta.url))));
const ttl = 3600;
const emptyBoard = () => ({ owners: Array(25).fill(null), strengths: Array(25).fill(0), hostUsed: [], guestUsed: [], hostSteals: 0, guestSteals: 0, hostBestSteal: 0, guestBestSteal: 0, hostLongest: '', guestLongest: '', hostWords: 0, guestWords: 0, lastEvent: null });
function fail(message) { throw new Error(message); }
function board(letters) {
  if (!Array.isArray(letters) || letters.length !== 25 || letters.some(x => !/^[A-Z]$/.test(x))) fail('Invalid board');
  return letters;
}
export function transition(old, input, now = Date.now()) {
  const { action, player } = input;
  if (action === 'create') {
    if (old) fail('Room code already in use. Create a new invite.');
    return { ...emptyBoard(), roomCode: input.roomCode, hostId: player, guestId: null, letters: board(input.letters), status: 'waiting', startedAt: null, duration: 75, createdAt: now };
  }
  if (!old) fail('Room not found or expired. Ask your friend for a new invite.');
  const room = structuredClone(old);
  if (action === 'join') {
    if (player === room.hostId || player === room.guestId) return room;
    if (room.guestId) fail('Room is already full');
    if (room.status !== 'waiting') fail('This match has ended. Ask for a new invite.');
    room.guestId = player;
    room.status = 'active';
    room.startedAt = now;
    return room;
  }
  if (player !== room.hostId && player !== room.guestId) fail('Join this room first');
  if (action === 'read') return room;
  if (action === 'rematch') {
    if (!room.guestId) fail('Wait for your friend to join');
    if (now < room.startedAt + room.duration * 1000) fail('The current match is still running');
    return { ...room, ...emptyBoard(), letters: board(input.letters), status: 'active', startedAt: now };
  }
  if (action !== 'move') fail('Unknown room action');
  if (room.status !== 'active' || now >= room.startedAt + room.duration * 1000) fail('Match has ended');
  const { word, path } = input;
  if (typeof word !== 'string' || !/^[A-Z]{3,25}$/.test(word) || !Array.isArray(path) || path.length !== word.length || new Set(path).size !== path.length) fail('Invalid word path');
  path.forEach((idx, n) => {
    if (!Number.isInteger(idx) || idx < 0 || idx > 24 || room.letters[idx] !== word[n]) fail('Invalid word path');
    if (n && (Math.abs(idx % 5 - path[n-1] % 5) > 1 || Math.abs(Math.floor(idx/5) - Math.floor(path[n-1]/5)) > 1)) fail('Tiles must be adjacent');
  });
  const prefix = player === room.hostId ? 'host' : 'guest';
  const tag = prefix === 'host' ? 'HOST' : 'GUEST';
  if (room[prefix+'Used'].includes(word)) fail('Already played!');
  let stolen = 0;
  for (const idx of path) {
    if (room.owners[idx] && room.owners[idx] !== tag) {
      if (room.strengths[idx] >= word.length) fail(`Blocked! Need ${room.strengths[idx]+1}+ letters`);
      stolen++;
    }
  }
  for (const idx of path) { room.owners[idx] = tag; room.strengths[idx] = word.length; }
  room[prefix+'Used'].push(word);
  room[prefix+'Words']++;
  room[prefix+'Steals'] += stolen;
  if (stolen > room[prefix+'BestSteal']) { room[prefix+'BestSteal'] = stolen; room[prefix+'BestWord'] = word; }
  if (word.length > room[prefix+'Longest'].length) room[prefix+'Longest'] = word;
  room.lastEvent = { by: tag, word, path, stolen, ts: now };
  return room;
}
export function publicRoom(room, player) {
  const { hostId, guestId, version, ...result } = room;
  return { ...result, role: player === hostId ? 'HOST' : 'GUEST' };
}
const commit = `local old = redis.call('GET', KEYS[1]); if ARGV[1] == '' then if old then return 0 end else if not old or cjson.decode(old).version ~= ARGV[1] then return 0 end end; redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]); return 1`;
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST required' });
  if (req.headers.origin && req.headers.origin !== `https://${req.headers.host}` && req.headers.origin !== `http://${req.headers.host}`) return res.status(403).json({ error: 'Invalid origin' });
  try {
    const input = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    if (!input || !/^[A-Z0-9]{4,10}$/.test(input.roomCode) || !/^[a-f0-9-]{36}$/.test(input.player)) fail('Invalid room request');
    const redis = new Redis({ url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL, token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN });
    // Bound anonymous abuse independently of room codes.
    const ip = req.headers['x-forwarded-for']?.split(',')[0] || 'unknown';
    const minute = Math.floor(Date.now()/60000);
    const rateKey = `wt:rate:${input.action === 'create' ? 'create' : 'all'}:${ip}:${minute}`;
    const count = await redis.incr(rateKey);
    if (count === 1) await redis.expire(rateKey, 120);
    if (count > (input.action === 'create' ? 20 : 600)) return res.status(429).json({ error: 'Too many requests. Try again shortly.' });
    if (input.action === 'move' && !dictionary.has(input.word)) {
      if (!/^[A-Z]{3,25}$/.test(input.word)) fail('Invalid word');
      const response = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${input.word.toLowerCase()}`, { signal: AbortSignal.timeout(4000) });
      if (!response.ok) fail('Word not found in dictionary');
    }
    const key = `wt:room:${input.roomCode}`;
    for (let attempt = 0; attempt < 8; attempt++) {
      const old = await redis.get(key);
      const next = transition(old, input);
      if (input.action === 'read') return res.json(publicRoom(next, input.player));
      next.version = randomUUID();
      if (await redis.eval(commit, [key], [old?.version || '', JSON.stringify(next), String(ttl)])) return res.json(publicRoom(next, input.player));
    }
    return res.status(409).json({ error: 'Room busy. Try again.' });
  } catch (error) {
    const known = /Room|room|match|Match|word|Word|Invalid|Already|Blocked|Tiles|Join|Wait|Unknown|current/.test(error.message);
    return res.status(known ? 400 : 503).json({ error: known ? error.message : 'Connection unavailable. Please try again.' });
  }
}
