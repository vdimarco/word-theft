// Word Theft game client, ported from the hosted single-file version.
import {
  connectRealtime,
  disconnectRealtime,
  getShareData,
  showShareSheet,
} from '@devvit/web/client'
import {Endpoint, roomChannel} from '../shared/api.ts'
import {
  CATEGORIES,
  CATEGORY_STRENGTH_BONUS,
  CATEGORY_TIME_BONUS,
  categoryForDate,
  isCategoryWord,
} from '../shared/categories.ts'
import {COMMON_WORDS} from '../shared/common-words.ts'

/* ============================================================================
   1. DICTIONARY: COMMON-WORD TRIE (BOT + SOLVER) + FULL BUNDLED WORD LIST
   ============================================================================ */
const DICT_SET = new Set()
const TRIE_ROOT = {end: false, children: {}}

function addWordToTrie(word) {
  const clean = word.toUpperCase().trim()
  if (clean.length < 3 || !/^[A-Z]+$/.test(clean) || DICT_SET.has(clean)) return
  DICT_SET.add(clean)
  let node = TRIE_ROOT
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (!node.children[ch]) node.children[ch] = {end: false, children: {}}
    node = node.children[ch]
  }
  node.end = true
}

COMMON_WORDS.trim().split(/\s+/).forEach(addWordToTrie)
// Category words join the solver trie so boards can hold them and the bot can play them.
for (const c of CATEGORIES) c.words.forEach(addWordToTrie)

// The full dictionary (~72k words) ships as a static file. Reddit blocks
// outside requests, so there is no online fallback.
let FULL_WORDS = null
const fullWordsReady = fetch('words.txt')
  .then(r => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then(text => {
    FULL_WORDS = new Set(text.split('\n').filter(Boolean))
  })
  .catch(err => {
    console.error(`word list failed to load; ${err}`)
  })

function isKnownWord(word) {
  return DICT_SET.has(word) || FULL_WORDS?.has(word)
}

async function checkWordValidAsync(word) {
  const w = word.toUpperCase().trim()
  if (w.length < 3) return false
  if (isKnownWord(w)) return true
  await fullWordsReady
  return FULL_WORDS?.has(w)
}

/* ============================================================================
   2. WEB AUDIO API PROCEDURAL SOUND EFFECTS
   ============================================================================ */
let audioCtx = null
let isMuted = false

function getAudioContext() {
  if (isMuted) return null
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (Ctx) audioCtx = new Ctx()
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {})
  }
  return audioCtx
}

function playDragNote(stepIndex) {
  const ctx = getAudioContext()
  if (!ctx) return
  const now = ctx.currentTime
  const scale = [
    261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99,
  ]
  const freq = scale[Math.min(stepIndex, scale.length - 1)]

  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = 'triangle'
  osc.frequency.setValueAtTime(freq, now)

  gain.gain.setValueAtTime(0.001, now)
  gain.gain.exponentialRampToValueAtTime(0.11, now + 0.015)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14)

  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start(now)
  osc.stop(now + 0.15)
}

function playClaimSound() {
  const ctx = getAudioContext()
  if (!ctx) return
  const now = ctx.currentTime
  ;[330, 495].forEach((freq, i) => {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(freq, now + i * 0.055)
    gain.gain.setValueAtTime(0.14, now + i * 0.055)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.055 + 0.2)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now + i * 0.055)
    osc.stop(now + i * 0.055 + 0.22)
  })
}

function playStealSound() {
  const ctx = getAudioContext()
  if (!ctx) return
  const now = ctx.currentTime
  ;[440, 554.37, 659.25, 880].forEach((freq, i) => {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'triangle'
    osc.frequency.setValueAtTime(freq, now + i * 0.045)
    gain.gain.setValueAtTime(0.14, now + i * 0.045)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.045 + 0.24)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now + i * 0.045)
    osc.stop(now + i * 0.045 + 0.26)
  })
}

function playErrorSound() {
  const ctx = getAudioContext()
  if (!ctx) return
  const now = ctx.currentTime
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = 'sawtooth'
  osc.frequency.setValueAtTime(145, now)
  osc.frequency.linearRampToValueAtTime(105, now + 0.14)
  gain.gain.setValueAtTime(0.08, now)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.15)
  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start(now)
  osc.stop(now + 0.16)
}

function toggleMute() {
  isMuted = !isMuted
  document.getElementById('icon-sound-on').classList.toggle('hidden', isMuted)
  document.getElementById('icon-sound-off').classList.toggle('hidden', !isMuted)
  showToast(isMuted ? 'Sound muted' : 'Sound enabled')
}

/* ============================================================================
   3. SEEDED BOARD GENERATOR & TRIE SOLVER
   ============================================================================ */
const BOGGLE_DICE = [
  'AAEEGN',
  'ABBJOO',
  'ACHOPS',
  'AFFKPS',
  'AOOTTW',
  'CIMOTU',
  'DEILRX',
  'DELRVY',
  'DISTTY',
  'EEGHNW',
  'EEINSU',
  'EHRTVW',
  'EIOSST',
  'ELRTTY',
  'HIMNQU',
  'HLNNRZ',
  'AACIOT',
  'ABILTY',
  'ABJMOQ',
  'ACDEMP',
  'ACELRS',
  'ADENVZ',
  'AHMORS',
  'BIFORX',
  'DENOSW',
]

function hashSeedString(str) {
  let h = 2166136261 >>> 0
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function createPRNG(seedNum) {
  let a = seedNum >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Everyone shares one UTC day, set by the server in /api/init.
const daily = {
  date: new Date().toISOString().slice(0, 10),
  category: categoryForDate(new Date().toISOString().slice(0, 10)),
  username: null,
  leaderboard: [],
  myBest: null,
  categoryWordsOnBoard: 0,
}

function getTodaySeedString() {
  return `WT-${daily.date}`
}

function solveBoardWords(letters) {
  const found = new Map() // word -> path array of indices
  const visited = Array(25).fill(false)

  function dfs(idx, node, word, path) {
    if (word.length >= 3 && node.end && !found.has(word)) {
      found.set(word, path.slice())
    }
    if (word.length >= 8) return

    const r = Math.floor(idx / 5)
    const c = idx % 5
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue
        const nr = r + dr
        const nc = c + dc
        if (nr < 0 || nr >= 5 || nc < 0 || nc >= 5) continue
        const nIdx = nr * 5 + nc
        if (visited[nIdx]) continue
        const ch = letters[nIdx]
        const nextNode = node.children[ch]
        if (!nextNode) continue

        visited[nIdx] = true
        path.push(nIdx)
        dfs(nIdx, nextNode, word + ch, path)
        path.pop()
        visited[nIdx] = false
      }
    }
  }

  for (let i = 0; i < 25; i++) {
    const ch = letters[i]
    const startNode = TRIE_ROOT.children[ch]
    if (!startNode) continue
    visited[i] = true
    dfs(i, startNode, ch, [i])
    visited[i] = false
  }

  return Array.from(found.entries()).map(([word, path]) => ({word, path}))
}

function generatePlayableBoard(seedStr) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const rng = createPRNG(hashSeedString(`${seedStr}#${attempt}`))
    const diceOrder = BOGGLE_DICE.slice()
    for (let i = diceOrder.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[diceOrder[i], diceOrder[j]] = [diceOrder[j], diceOrder[i]]
    }
    const letters = diceOrder.map(die => die[Math.floor(rng() * die.length)])
    const solutions = solveBoardWords(letters)
    if (solutions.length >= 30 || attempt === 7) {
      return {letters, solutions}
    }
  }
  return {letters: Array(25).fill('A'), solutions: []}
}

/* ============================================================================
   4. REDDIT BACKEND: ROOMS, LOBBY, DAILY LEADERBOARD
   ============================================================================ */
async function apiRequest(endpoint, body) {
  const response = await fetch(
    endpoint,
    body === undefined
      ? {headers: {Accept: 'application/json'}}
      : {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
  )
  let result = {}
  try {
    result = await response.json()
  } catch (_e) {
    /* empty body */
  }
  if (!response.ok)
    throw new Error(result.error || 'Connection unavailable. Please try again.')
  return result
}

// The server knows who you are from your Reddit login; no player ID is sent.
function roomRequest(action, roomCode, extra = {}) {
  return apiRequest(Endpoint.Room, {action, roomCode, ...extra})
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = ''
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)]
  }
  return code
}

function populateShareFields(roomCode) {
  const codeEl = document.getElementById('multi-room-code-display')
  if (codeEl) codeEl.textContent = roomCode
  return roomCode
}

// Opens Reddit's share sheet. Whoever opens the shared link lands in this
// post with the room code attached and joins automatically.
async function shareInvite() {
  const code = multiSession.roomCode
  if (!code) return
  try {
    await showShareSheet({
      title: 'Word Theft challenge',
      text: `Steal my tiles if you can. Room ${code}`,
      data: code,
    })
  } catch (_e) {
    copyTextToClipboard(code, `Room code ${code} copied!`)
  }
}

function copyRoomCode() {
  if (!multiSession.roomCode) return
  copyTextToClipboard(
    multiSession.roomCode,
    `Room code ${multiSession.roomCode} copied!`,
  )
}

function extractRoomCodeFromInput(raw) {
  const trimmed = (raw || '').trim()
  if (!trimmed) return ''
  const labelMatch = trimmed.match(
    /(?:room|code)\s*[:#-]?\s*([A-Za-z0-9]{4,10})\b/i,
  )
  if (labelMatch) return labelMatch[1].toUpperCase()
  if (/^[A-Za-z0-9]{4,10}$/.test(trimmed)) return trimmed.toUpperCase()
  const tokenMatch = trimmed.match(/\b([A-Za-z0-9]{6})\b/)
  if (tokenMatch) return tokenMatch[1].toUpperCase()
  return trimmed
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6)
}

function copyTextToClipboard(text, successMsg = 'Copied to clipboard!') {
  const done = () => showToast(successMsg)
  if (navigator.clipboard?.writeText) {
    navigator.clipboard
      .writeText(text)
      .then(done, () => legacyCopy(text, successMsg))
    return
  }
  legacyCopy(text, successMsg)
}

function legacyCopy(text, successMsg) {
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.focus()
  ta.select()
  try {
    document.execCommand('copy')
    showToast(successMsg)
  } catch (_e) {
    showToast(text)
  }
  document.body.removeChild(ta)
}

// Open challenges from other Redditors in this community.
async function refreshLobby() {
  const box = document.getElementById('lobby-list')
  if (!box) return
  try {
    const {rooms} = await apiRequest(Endpoint.Lobby)
    if (!rooms.length) {
      box.innerHTML =
        '<div class="text-[10px] text-slate-500 text-center py-1">No open challenges right now. Create one!</div>'
      return
    }
    box.innerHTML = rooms
      .map(
        r => `
      <button data-action="join-lobby" data-code="${escapeHtml(r.roomCode)}" class="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-[#111827] border border-slate-700 hover:border-cyan-400 active:scale-[0.98] transition">
        <span class="text-xs font-bold text-white truncate">u/${escapeHtml(r.hostName)}</span>
        <span class="text-[10px] font-black uppercase tracking-wider text-cyan-300 shrink-0">Join ${escapeHtml(r.roomCode)}</span>
      </button>`,
      )
      .join('')
  } catch (e) {
    box.innerHTML = `<div class="text-[10px] text-slate-500 text-center py-1">${escapeHtml(e.message)}</div>`
  }
}

function escapeHtml(s) {
  return String(s).replace(
    /[&<>"']/g,
    ch =>
      ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[
        ch
      ],
  )
}

async function loadInit() {
  try {
    const init = await apiRequest(Endpoint.Init)
    daily.date = init.date
    daily.category = categoryForDate(init.date)
    daily.username = init.username
    daily.leaderboard = init.leaderboard
    daily.myBest = init.myBest
  } catch (e) {
    console.error(`init failed; ${e.message}`)
  }
  renderDailyInfo()
}

function renderLeaderboard(el, entries) {
  if (!el) return
  if (!entries.length) {
    el.innerHTML =
      '<div class="text-[10px] text-slate-500 text-center py-1">No scores yet today. Be the first!</div>'
    return
  }
  el.innerHTML = entries
    .map(
      (e, i) => `
    <div class="flex items-center justify-between text-[11px] ${e.name === daily.username ? 'text-cyan-300 font-black' : 'text-slate-300'}">
      <span class="truncate"><span class="font-mono text-slate-500 mr-1.5">${i + 1}.</span>u/${escapeHtml(e.name)}</span>
      <span class="font-mono font-bold">${e.score}</span>
    </div>`,
    )
    .join('')
}

function renderDailyInfo() {
  const c = daily.category
  for (const el of document.querySelectorAll('[data-category-label]')) {
    el.textContent = `${c.emoji} ${c.name}`
  }
  const countEl = document.getElementById('category-count')
  if (countEl) {
    const n = daily.categoryWordsOnBoard
    countEl.textContent = n > 0 ? `${n} hidden on today's board` : ''
  }
  renderLeaderboard(
    document.getElementById('setup-leaderboard'),
    daily.leaderboard,
  )
  const best = document.getElementById('my-best')
  if (best)
    best.textContent =
      daily.myBest === null ? '' : `Your best today: ${daily.myBest}`
}

async function submitDailyScore(score) {
  const box = document.getElementById('end-leaderboard-box')
  if (!daily.username) {
    if (box) box.classList.remove('hidden')
    renderLeaderboard(
      document.getElementById('end-leaderboard'),
      daily.leaderboard,
    )
    const note = document.getElementById('end-rank')
    if (note) note.textContent = 'Log in to Reddit to post your score.'
    return
  }
  try {
    const rsp = await apiRequest(Endpoint.DailyScore, {
      date: daily.date,
      score,
      wave: state.wave,
      words: state.usedWordsYou.size,
      longest: state.longestWord,
    })
    daily.leaderboard = rsp.leaderboard
    daily.myBest = rsp.best
    if (box) box.classList.remove('hidden')
    renderLeaderboard(
      document.getElementById('end-leaderboard'),
      rsp.leaderboard,
    )
    const note = document.getElementById('end-rank')
    if (note)
      note.textContent = rsp.rank
        ? `You're #${rsp.rank} today (best ${rsp.best})`
        : `Your best today: ${rsp.best}`
    renderDailyInfo()
  } catch (e) {
    showToast(e.message)
  }
}

/* ============================================================================
   5. GAME STATE, CONFIGURATION & AI SETTINGS
   ============================================================================ */
const MATCH_DURATION = 75.0

const DIFF_SETTINGS = {
  chill: {
    label: 'Chill',
    graceMs: 6000,
    minIntervalMs: 9000,
    maxIntervalMs: 13000,
    maxLen: 4,
    stealBias: 1.2,
  },
  rival: {
    label: 'Rival',
    graceMs: 4500,
    minIntervalMs: 6500,
    maxIntervalMs: 9500,
    maxLen: 5,
    stealBias: 2.0,
  },
  brutal: {
    label: 'Brutal',
    graceMs: 3500,
    minIntervalMs: 4500,
    maxIntervalMs: 6500,
    maxLen: 7,
    stealBias: 3.0,
  },
}

const config = {
  arena: 'solo', // 'solo' | 'rival' | 'multi'
  mode: 'daily', // 'daily' | 'random'
  difficulty: 'rival',
}

const multiSession = {
  roomCode: null,
  role: null, // 'HOST' | 'GUEST'
  unsubscribe: null,
  lastEventTs: 0,
  roomData: null,
}

const state = {
  running: false,
  timeLeft: MATCH_DURATION,
  timerInterval: null,
  aiTimeout: null,
  aiTelegraphTimers: [],
  letters: Array(25).fill(''),
  owners: Array(25).fill(null), // null | 'YOU' | 'AI' | 'LOCK'
  strengths: Array(25).fill(0),
  aiTelegraph: new Set(),
  aiStatus: 'idle', // 'idle' | 'scanning' | 'claiming'
  solutions: [],
  usedWordsYou: new Set(),
  usedWordsAi: new Set(),
  wave: 1,
  stealsCount: 0,
  bestStealWord: '',
  bestStealTiles: 0,
  longestWord: '',
  dragPath: [],
  isDragging: false,
  starred: Array(25).fill(false), // tile claimed with a category word
  categoryWordsUsed: new Set(),
}

/* ============================================================================
   6. SETUP UI & ARENA SWITCHING
   ============================================================================ */
function updateSetupButtons() {
  // Arena buttons
  ;['solo', 'rival', 'multi'].forEach(a => {
    const btn = document.getElementById(`arena-${a}`)
    if (!btn) return
    const active = config.arena === a
    btn.className = active
      ? 'py-2.5 px-2 rounded-xl border border-cyan-400 bg-cyan-500/20 text-cyan-200 text-xs font-black transition flex items-center justify-center gap-1 shadow-md shadow-cyan-500/15'
      : 'py-2.5 px-2 rounded-xl border border-slate-800 bg-[#090D16] text-slate-400 hover:text-slate-200 text-xs font-black transition flex items-center justify-center gap-1'
  })

  // Seed buttons
  ;['daily', 'random'].forEach(m => {
    const btn = document.getElementById(`opt-${m}`)
    if (!btn) return
    const active = config.mode === m
    btn.className = active
      ? 'py-2.5 px-3 rounded-xl border border-cyan-400 bg-cyan-500/20 text-cyan-200 text-xs font-black transition'
      : 'py-2.5 px-3 rounded-xl border border-slate-800 bg-[#090D16] text-slate-400 hover:text-slate-200 text-xs font-black transition'
  })

  // Difficulty buttons (Setup + End Modal)
  ;['chill', 'rival', 'brutal'].forEach(d => {
    const btn = document.getElementById(`diff-${d}`)
    const endBtn = document.getElementById(`end-diff-${d}`)
    const active = config.difficulty === d
    if (btn) {
      btn.className = active
        ? 'py-2 px-1 rounded-lg bg-cyan-500 text-slate-950 transition flex flex-col items-center shadow'
        : 'py-2 px-1 rounded-lg text-slate-400 hover:text-slate-200 transition flex flex-col items-center'
    }
    if (endBtn) {
      endBtn.className = active
        ? 'py-1.5 px-1 rounded-lg bg-cyan-500 text-slate-950 transition text-xs font-extrabold'
        : 'py-1.5 px-1 rounded-lg text-slate-400 hover:text-slate-200 transition text-xs font-extrabold'
    }
  })

  // Toggle arena-specific panels
  const seedSec = document.getElementById('seed-selector-section')
  const soloSec = document.getElementById('solo-info-section')
  const rivalSec = document.getElementById('rival-diff-section')
  const multiSec = document.getElementById('multi-lobby-section')
  const startBtn = document.getElementById('btn-start-match')

  seedSec.classList.toggle('hidden', config.arena === 'multi')
  soloSec.classList.toggle('hidden', config.arena !== 'solo')
  rivalSec.classList.toggle('hidden', config.arena !== 'rival')
  multiSec.classList.toggle('hidden', config.arena !== 'multi')

  if (config.arena === 'solo') {
    startBtn.classList.remove('hidden')
    startBtn.textContent = 'Start 75s Solo Run'
  } else if (config.arena === 'rival') {
    startBtn.classList.remove('hidden')
    startBtn.textContent = `Start 75s Match (${DIFF_SETTINGS[config.difficulty].label})`
  } else {
    startBtn.classList.add('hidden')
  }
}

function setArena(arena) {
  config.arena = arena
  updateSetupButtons()
  if (arena === 'multi') {
    void refreshLobby()
    if (!daily.username) {
      document.getElementById('multi-waiting-sub').textContent =
        'Log in to Reddit to challenge other players.'
      return
    }
    if (!multiSession.roomCode) {
      void createMultiplayerRoom(true)
    }
  } else if (multiSession.roomCode) {
    leaveMultiplayerRoom(true)
  }
}

function setMode(mode) {
  config.mode = mode
  updateSetupButtons()
}

function setDifficulty(diff) {
  config.difficulty = diff
  updateSetupButtons()
}

function openSetupModal() {
  stopMatchTimers()
  state.running = false
  updateSetupButtons()
  renderDailyInfo()
  if (config.arena === 'multi') void refreshLobby()
  const modal = document.getElementById('setup-modal')
  modal.classList.remove('hidden')
  modal.classList.add('flex')
}

function closeSetupModal() {
  const modal = document.getElementById('setup-modal')
  modal.classList.add('hidden')
  modal.classList.remove('flex')
}

function closeEndModal() {
  const modal = document.getElementById('end-modal')
  modal.classList.add('hidden')
  modal.classList.remove('flex')
}

/* ============================================================================
   7. MULTIPLAYER ROOM CREATION, JOINING & LIVE SYNC
   ============================================================================ */
function leaveMultiplayerRoom(silent = false) {
  if (multiSession.unsubscribe) {
    multiSession.unsubscribe()
    multiSession.unsubscribe = null
  }
  multiSession.roomCode = null
  multiSession.role = null
  multiSession.lastEventTs = 0
  multiSession.roomData = null

  const codeEl = document.getElementById('multi-room-code-display')
  if (codeEl) codeEl.textContent = '------'

  if (!silent) {
    showToast('Left multiplayer room')
  }
}

async function createMultiplayerRoom(autoTriggered = false) {
  leaveMultiplayerRoom(true)
  const roomCode = generateRoomCode()
  multiSession.roomCode = roomCode
  multiSession.role = 'HOST'
  const {letters} = generatePlayableBoard(`MP-${roomCode}-${Date.now()}`)
  try {
    await roomRequest('create', roomCode, {letters})
    if (multiSession.roomCode !== roomCode) return
    populateShareFields(roomCode)
    document.getElementById('multi-status-pill').textContent = 'Room ready'
    document.getElementById('multi-waiting-sub').textContent =
      'Your challenge is listed below for this community. Share it with a friend, or wait for someone to join.'
    if (!autoTriggered) void shareInvite()
    subscribeToMultiplayerRoom(roomCode)
  } catch (error) {
    multiSession.roomCode = null
    document.getElementById('multi-waiting-sub').textContent = error.message
    showToast(error.message)
  }
}

async function joinMultiplayerRoom(explicitCode = null) {
  const roomCode = extractRoomCodeFromInput(
    explicitCode || document.getElementById('join-room-input').value,
  )
  if (roomCode.length < 4) return showToast('Enter a valid room code')
  document.getElementById('multi-waiting-sub').textContent = 'Joining…'
  try {
    const room = await roomRequest('join', roomCode)
    leaveMultiplayerRoom(true)
    config.arena = 'multi'
    updateSetupButtons()
    multiSession.roomCode = roomCode
    multiSession.role = room.role
    populateShareFields(roomCode)
    applyMultiplayerSnapshot(room)
    subscribeToMultiplayerRoom(roomCode)
  } catch (error) {
    document.getElementById('multi-waiting-sub').textContent = error.message
    showToast(error.message)
  }
}

// Realtime pushes every change; a slow poll covers missed messages.
function subscribeToMultiplayerRoom(roomCode) {
  let stopped = false
  let timer
  const channel = roomChannel(roomCode)
  try {
    connectRealtime({
      channel,
      onMessage(msg) {
        if (stopped || multiSession.roomCode !== roomCode || !msg || !msg.room)
          return
        applyMultiplayerSnapshot({...msg.room, role: multiSession.role})
      },
    })
  } catch (e) {
    console.warn(`realtime unavailable; ${e}`)
  }
  async function poll() {
    try {
      const room = await roomRequest('read', roomCode)
      if (!stopped && multiSession.roomCode === roomCode)
        applyMultiplayerSnapshot(room)
    } catch (error) {
      if (!stopped)
        document.getElementById('multi-waiting-sub').textContent = error.message
    }
    if (!stopped) timer = setTimeout(poll, 2500)
  }
  multiSession.unsubscribe = () => {
    stopped = true
    clearTimeout(timer)
    try {
      disconnectRealtime(channel)
    } catch (_e) {
      /* already closed */
    }
  }
  void poll()
}

function opponentName(data) {
  const name = multiSession.role === 'HOST' ? data.guestName : data.hostName
  return name ? `u/${name}` : 'Rival'
}

function applyMultiplayerSnapshot(data) {
  multiSession.roomData = data
  const isHost = multiSession.role === 'HOST'

  if (data.status === 'active') {
    const startMs = data.startedAt || Date.now()
    const elapsed = (Date.now() - startMs) / 1000
    const remaining = Math.max(0, (data.duration || MATCH_DURATION) - elapsed)

    if (!state.running && remaining > 0.5) {
      // Launch live match for both players!
      closeSetupModal()
      closeEndModal()
      stopMatchTimers()

      state.running = true
      state.timeLeft = remaining
      state.letters = data.letters.slice()
      state.solutions = solveBoardWords(state.letters)
      state.dragPath = []
      state.isDragging = false
      state.aiTelegraph.clear()
      state.aiStatus = 'idle'
      state.starred = Array(25).fill(false)
      multiSession.lastEventTs = 0

      const opp = opponentName(data)
      document.getElementById('mode-label').textContent =
        `1v1 vs ${opp} • ${daily.category.emoji} ${daily.category.name}`
      document.getElementById('hud-left-label').textContent = 'You'
      document.getElementById('hud-right-label').textContent = opp
      document.getElementById('hud-right-dot').classList.remove('hidden')
      document.getElementById('rival-status-badge').classList.add('hidden')
      document.getElementById('rule-hint').innerHTML =
        `Live 1v1! Steal <strong class="text-rose-400">${escapeHtml(opp)}'s tiles</strong> with a longer word. ${daily.category.emoji} ${escapeHtml(daily.category.name)} words count +${CATEGORY_STRENGTH_BONUS}.`

      startMatchClock()
      showToast(`${opp} joined! Match started!`)
    }

    // Map HOST / GUEST perspectives to YOU (Cyan) and AI/RIVAL (Crimson)
    state.owners = data.owners.map(o => {
      if (!o) return null
      if (isHost) return o === 'HOST' ? 'YOU' : 'AI'
      return o === 'GUEST' ? 'YOU' : 'AI'
    })
    state.strengths = data.strengths.slice()
    state.usedWordsYou = new Set(
      isHost ? data.hostUsed || [] : data.guestUsed || [],
    )
    state.usedWordsAi = new Set(
      isHost ? data.guestUsed || [] : data.hostUsed || [],
    )
    state.stealsCount = isHost ? data.hostSteals || 0 : data.guestSteals || 0
    state.bestStealTiles = isHost
      ? data.hostBestSteal || 0
      : data.guestBestSteal || 0
    state.longestWord = isHost
      ? data.hostLongest || ''
      : data.guestLongest || ''

    if (data.lastEvent && data.lastEvent.ts > multiSession.lastEventTs) {
      multiSession.lastEventTs = data.lastEvent.ts
      const evByYou =
        (isHost && data.lastEvent.by === 'HOST') ||
        (!isHost && data.lastEvent.by === 'GUEST')
      const actor = evByYou ? 'You' : escapeHtml(opponentName(data))
      for (const idx of data.lastEvent.path || [])
        state.starred[idx] = !!data.lastEvent.bonus
      const bonusTxt = data.lastEvent.bonus ? ` ${daily.category.emoji}` : ''
      const color = evByYou ? 'text-cyan-300' : 'text-rose-400'
      const stealTxt =
        data.lastEvent.stolen > 0 ? ` (stole ${data.lastEvent.stolen}!)` : ''
      setTicker(
        `<strong class="${color}">${actor}</strong> claimed <strong class="text-white">${data.lastEvent.word}</strong>${bonusTxt}${stealTxt}`,
      )
      if (!evByYou) {
        if (data.lastEvent.stolen > 0) playStealSound()
        else playClaimSound()
      }
      renderBoard(new Set(data.lastEvent.path || []))
    } else {
      renderBoard()
    }
    updateHUD()
  }
}

async function submitMultiplayerWord(word, path) {
  try {
    const room = await roomRequest('move', multiSession.roomCode, {word, path})
    applyMultiplayerSnapshot(room)
    playClaimSound()
  } catch (error) {
    playErrorSound()
    showToast(error.message)
  }
}

/* ============================================================================
   8. SOLO CONQUEST & 1v1 BOT MATCH LIFECYCLE
   ============================================================================ */
function stopMatchTimers() {
  if (state.timerInterval) {
    clearInterval(state.timerInterval)
    state.timerInterval = null
  }
  if (state.aiTimeout) {
    clearTimeout(state.aiTimeout)
    state.aiTimeout = null
  }
  for (const t of state.aiTelegraphTimers) clearTimeout(t)
  state.aiTelegraphTimers = []
}

function setupWaveBoard(waveNum) {
  const baseSeed =
    config.mode === 'daily'
      ? `${getTodaySeedString()}-W${waveNum}`
      : `RND-${Date.now()}-${Math.random()}`
  const {letters, solutions} = generatePlayableBoard(baseSeed)

  state.letters = letters
  state.solutions = solutions
  state.owners = Array(25).fill(null)
  state.strengths = Array(25).fill(0)
  state.usedWordsYou.clear()
  state.usedWordsAi.clear()
  state.dragPath = []
  state.isDragging = false
  state.aiTelegraph.clear()
  state.aiStatus = 'idle'
  state.starred = Array(25).fill(false)

  // In Solo Conquest, spawn amber lock tiles scaled by wave
  if (config.arena === 'solo') {
    const rng = createPRNG(hashSeedString(`${baseSeed}-LOCKS`))
    const lockCount = Math.min(10, 3 + waveNum)
    const indices = Array.from({length: 25}, (_, i) => i)
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[indices[i], indices[j]] = [indices[j], indices[i]]
    }
    for (let k = 0; k < lockCount; k++) {
      const idx = indices[k]
      state.owners[idx] = 'LOCK'
      const maxStr = waveNum === 1 ? 3 : waveNum === 2 ? 4 : 5
      state.strengths[idx] = 3 + Math.floor(rng() * (maxStr - 2))
    }
  }
}

function startMatch() {
  if (config.arena === 'multi') {
    void shareInvite()
    return
  }

  closeSetupModal()
  closeEndModal()
  stopMatchTimers()

  state.running = true
  state.timeLeft = MATCH_DURATION
  state.wave = 1
  state.stealsCount = 0
  state.bestStealWord = ''
  state.bestStealTiles = 0
  state.longestWord = ''
  state.categoryWordsUsed = new Set()

  setupWaveBoard(1)
  const cat = daily.category
  const catTag = `${cat.emoji} ${cat.name}`

  if (config.arena === 'solo') {
    document.getElementById('mode-label').textContent =
      `Solo Conquest • ${config.mode === 'daily' ? 'Daily' : 'Random'} • ${catTag}`
    document.getElementById('hud-left-label').textContent = 'Conquered'
    document.getElementById('hud-right-label').textContent =
      `Wave ${state.wave}`
    document.getElementById('hud-right-dot').classList.add('hidden')
    document.getElementById('rival-status-badge').classList.add('hidden')
    document.getElementById('rule-hint').innerHTML =
      `Release to auto-claim. Conquer all <strong class="text-cyan-300">25 tiles</strong> to clear Wave 1 (+10s)! ${escapeHtml(catTag)} words add +${CATEGORY_TIME_BONUS}s.`
    setTicker(`Wave 1 started! Break amber locks with longer words.`)
  } else {
    const diffLabel = DIFF_SETTINGS[config.difficulty].label
    document.getElementById('mode-label').textContent =
      `1v1 ${diffLabel} • ${config.mode === 'daily' ? 'Daily' : 'Random'} • ${catTag}`
    document.getElementById('hud-left-label').textContent = 'You'
    document.getElementById('hud-right-label').textContent = diffLabel
    document.getElementById('hud-right-dot').classList.remove('hidden')
    document.getElementById('rule-hint').innerHTML =
      `Steal <strong class="text-rose-400">Rival tiles</strong> with a longer word. 6+ letters fortify! ${escapeHtml(catTag)} words count +${CATEGORY_STRENGTH_BONUS}.`
    setTicker(`Match started! Scan the grid while ${diffLabel} warms up...`)

    state.aiStatus = 'scanning'
    updateRivalBadge()
    scheduleNextAiMove(DIFF_SETTINGS[config.difficulty].graceMs)
  }

  renderBoard()
  updateHUD()
  startMatchClock()
}

function startMatchClock() {
  if (state.timerInterval) clearInterval(state.timerInterval)
  const timerPill = document.getElementById('timer-pill')

  state.timerInterval = setInterval(() => {
    if (!state.running) return
    state.timeLeft = Math.max(0, +(state.timeLeft - 0.1).toFixed(1))
    timerPill.textContent = `${state.timeLeft.toFixed(1)}s`

    if (state.timeLeft <= 10) {
      timerPill.classList.remove('text-amber-400')
      timerPill.classList.add('text-rose-400', 'animate-pulse')
    } else {
      timerPill.classList.add('text-amber-400')
      timerPill.classList.remove('text-rose-400', 'animate-pulse')
    }

    if (state.timeLeft <= 0) {
      finishMatch()
    }
  }, 100)
}

function finishMatch() {
  stopMatchTimers()
  state.running = false
  state.isDragging = false
  state.dragPath = []
  updateDragVisuals()

  const youTiles = state.owners.filter(o => o === 'YOU').length
  const aiTiles = state.owners.filter(o => o === 'AI').length

  const endIcon = document.getElementById('end-icon')
  const endTitle = document.getElementById('end-title')
  const endSub = document.getElementById('end-sub')
  const endDiffSec = document.getElementById('end-diff-section')
  const rematchBtn = document.getElementById('btn-end-rematch')

  endDiffSec.classList.toggle('hidden', config.arena !== 'rival')
  rematchBtn.textContent = config.arena === 'multi' ? 'Rematch' : 'Play Again'

  if (config.arena === 'solo') {
    const totalConquered = (state.wave - 1) * 25 + youTiles
    endIcon.textContent = '⚡'
    endIcon.className =
      'inline-flex items-center justify-center w-14 h-14 rounded-2xl text-3xl mb-2 bg-cyan-500/20 border border-cyan-400/40'
    endTitle.textContent = `WAVE ${state.wave} REACHED`
    endSub.textContent = `You conquered ${totalConquered} total tiles across ${state.wave} wave${state.wave > 1 ? 's' : ''}!`

    document.getElementById('end-you').textContent = totalConquered
    document.getElementById('end-stat1-lbl').textContent = 'Conquered'
    document.getElementById('end-ai').textContent = `W${state.wave}`
    document.getElementById('end-stat2-lbl').textContent = 'Wave'
    document.getElementById('end-steals').textContent = state.stealsCount
    document.getElementById('end-stat3-lbl').textContent = 'Unlocks'
    document.getElementById('end-best-lbl').textContent = 'Best Unlock'
  } else {
    const oppName =
      config.arena === 'multi' && multiSession.roomData
        ? opponentName(multiSession.roomData)
        : DIFF_SETTINGS[config.difficulty].label
    const won = youTiles > aiTiles
    const draw = youTiles === aiTiles

    endIcon.textContent = won ? '🏆' : draw ? '🤝' : '⚔️'
    endIcon.className = won
      ? 'inline-flex items-center justify-center w-14 h-14 rounded-2xl text-3xl mb-2 bg-emerald-500/20 border border-emerald-400/40'
      : 'inline-flex items-center justify-center w-14 h-14 rounded-2xl text-3xl mb-2 bg-rose-500/20 border border-rose-400/40'
    endTitle.textContent = won
      ? 'VICTORY!'
      : draw
        ? 'DEAD HEAT!'
        : `${oppName.toUpperCase()} WINS`
    endSub.textContent = won
      ? `You dominated the board ${youTiles} to ${aiTiles}!`
      : draw
        ? `Tied at ${youTiles} tiles each at the buzzer.`
        : `${oppName} held ${aiTiles} tiles to your ${youTiles}.`

    document.getElementById('end-you').textContent = youTiles
    document.getElementById('end-stat1-lbl').textContent = 'You'
    document.getElementById('end-ai').textContent = aiTiles
    document.getElementById('end-stat2-lbl').textContent = oppName
    document.getElementById('end-steals').textContent = state.stealsCount
    document.getElementById('end-stat3-lbl').textContent = 'Steals'
    document.getElementById('end-best-lbl').textContent = 'Best Single Steal'
  }

  document.getElementById('end-longest').textContent = state.longestWord || '—'
  document.getElementById('end-best-steal').textContent =
    state.bestStealTiles > 0
      ? `${state.bestStealWord} (+${state.bestStealTiles})`
      : '—'
  document.getElementById('end-total-words').textContent =
    state.usedWordsYou.size

  updateSetupButtons()
  const lbBox = document.getElementById('end-leaderboard-box')
  if (lbBox) lbBox.classList.add('hidden')
  if (config.arena === 'solo' && config.mode === 'daily') {
    void submitDailyScore((state.wave - 1) * 25 + youTiles)
  }
  const modal = document.getElementById('end-modal')
  modal.classList.remove('hidden')
  modal.classList.add('flex')
}

async function handlePlayAgainClick() {
  if (config.arena === 'multi' && multiSession.roomCode) {
    try {
      const {letters} = generatePlayableBoard(`RM-${Date.now()}`)
      const room = await roomRequest('rematch', multiSession.roomCode, {
        letters,
      })
      applyMultiplayerSnapshot(room)
    } catch (error) {
      showToast(error.message)
    }
    return
  }
  startMatch()
}

function shareResult() {
  const youTiles = state.owners.filter(o => o === 'YOU').length
  const aiTiles = state.owners.filter(o => o === 'AI').length
  let text = ''
  if (config.arena === 'solo') {
    const total = (state.wave - 1) * 25 + youTiles
    text = `WORD THEFT (Solo Conquest${config.mode === 'daily' ? `, daily ${daily.date}` : ''})\nWave ${state.wave} • ${total} Tiles Conquered\nLongest: ${state.longestWord || '—'}\nCategory ${daily.category.emoji} ${daily.category.name}: ${state.categoryWordsUsed.size} found`
  } else {
    const opp =
      config.arena === 'multi' && multiSession.roomData
        ? opponentName(multiSession.roomData)
        : DIFF_SETTINGS[config.difficulty].label
    text = `WORD THEFT (1v1 vs ${opp})\nYou ${youTiles} — ${aiTiles} ${opp} (${state.stealsCount} steals)\nLongest: ${state.longestWord || '—'}`
  }
  copyTextToClipboard(text, 'Score summary copied!')
}

// Tile strength a word gives. Category words get a bonus in 1v1 modes;
// Solo Conquest gives bonus time instead.
function isTodayCategoryWord(word) {
  return isCategoryWord(daily.category, word)
}
function wordStrength(word) {
  if (config.arena === 'solo') return word.length
  return word.length + (isTodayCategoryWord(word) ? CATEGORY_STRENGTH_BONUS : 0)
}

/* ============================================================================
   9. HUMAN-PACED AI OPPONENT (1v1 BOT)
   ============================================================================ */
function updateRivalBadge() {
  const badge = document.getElementById('rival-status-badge')
  if (!badge) return
  if (config.arena !== 'rival' || !state.running) {
    badge.classList.add('hidden')
    return
  }
  badge.classList.remove('hidden')
  if (state.aiStatus === 'claiming') {
    badge.textContent = 'CLAIMING!'
    badge.className =
      'shrink-0 px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-rose-500 text-white animate-pulse'
  } else {
    badge.textContent = 'SCANNING'
    badge.className =
      'shrink-0 px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-slate-800 text-slate-400'
  }
}

function scheduleNextAiMove(delayMs) {
  if (state.aiTimeout) clearTimeout(state.aiTimeout)
  state.aiTimeout = setTimeout(() => {
    if (!state.running || config.arena !== 'rival') return
    executeAiTurn()
  }, delayMs)
}

function executeAiTurn() {
  const cfg = DIFF_SETTINGS[config.difficulty]
  const candidates = []

  for (const sol of state.solutions) {
    if (state.usedWordsAi.has(sol.word)) continue
    if (sol.word.length > cfg.maxLen) continue

    let blocked = false
    const solStrength = wordStrength(sol.word)
    let score =
      sol.word.length * 1.1 + (solStrength > sol.word.length ? 1.5 : 0)
    let steals = 0

    for (const idx of sol.path) {
      const owner = state.owners[idx]
      const str = state.strengths[idx]
      if (owner === 'YOU') {
        if (str >= solStrength) {
          blocked = true
          break
        }
        score += cfg.stealBias
        steals++
      } else if (owner === null) {
        score += 1.0
      } else {
        score += 0.2
      }
    }

    if (!blocked && (steals > 0 || score > sol.word.length * 1.1 + 0.5)) {
      candidates.push({...sol, score, steals})
    }
  }

  if (candidates.length === 0) {
    scheduleNextAiMove(3000)
    return
  }

  candidates.sort((a, b) => b.score - a.score)
  const topPool = candidates.slice(0, Math.min(6, candidates.length))
  const chosen = topPool[Math.floor(Math.random() * topPool.length)]

  // Telegraph path letter-by-letter over ~950ms before locking in
  state.aiStatus = 'claiming'
  updateRivalBadge()
  state.aiTelegraph.clear()

  const stepDelay = Math.floor(900 / chosen.path.length)
  chosen.path.forEach((tileIdx, step) => {
    const t = setTimeout(() => {
      if (!state.running) return
      state.aiTelegraph.add(tileIdx)
      renderBoard()
    }, step * stepDelay)
    state.aiTelegraphTimers.push(t)
  })

  const commitTimer = setTimeout(
    () => {
      if (!state.running) return
      state.aiTelegraph.clear()
      state.aiStatus = 'scanning'
      updateRivalBadge()

      // Re-verify none of the tiles were fortified above chosen.word.length while telegraphing
      let actualSteals = 0
      for (const idx of chosen.path) {
        if (
          state.owners[idx] === 'YOU' &&
          state.strengths[idx] >= wordStrength(chosen.word)
        ) {
          // Player fortified in time!
          renderBoard()
          const nextWait =
            cfg.minIntervalMs +
            Math.random() * (cfg.maxIntervalMs - cfg.minIntervalMs)
          scheduleNextAiMove(nextWait)
          return
        }
        if (state.owners[idx] === 'YOU') actualSteals++
      }

      state.usedWordsAi.add(chosen.word)
      const aiStrength = wordStrength(chosen.word)
      const aiBonus = aiStrength > chosen.word.length
      for (const idx of chosen.path) {
        state.owners[idx] = 'AI'
        state.strengths[idx] = aiStrength
        state.starred[idx] = aiBonus
      }

      const diffLabel = cfg.label
      const stealTxt = actualSteals > 0 ? ` (stole ${actualSteals}!)` : ''
      const aiBonusTxt = aiBonus ? ` ${daily.category.emoji}` : ''
      setTicker(
        `<strong class="text-rose-400">${diffLabel}</strong> claimed <strong class="text-white">${chosen.word}</strong>${aiBonusTxt}${stealTxt}`,
      )
      renderBoard(new Set(chosen.path))
      updateHUD()

      const extraThink = Math.max(0, chosen.word.length - 3) * 700
      const nextWait =
        cfg.minIntervalMs +
        Math.random() * (cfg.maxIntervalMs - cfg.minIntervalMs) +
        extraThink
      scheduleNextAiMove(nextWait)
    },
    chosen.path.length * stepDelay + 120,
  )

  state.aiTelegraphTimers.push(commitTimer)
}

/* ============================================================================
   10. CLICK-AND-DRAG / TOUCH-DRAG PATH ENGINE & AUTO-CLAIM
   ============================================================================ */
function isAdjacent(idxA, idxB) {
  const rA = Math.floor(idxA / 5)
  const cA = idxA % 5
  const rB = Math.floor(idxB / 5)
  const cB = idxB % 5
  return Math.abs(rA - rB) <= 1 && Math.abs(cA - cB) <= 1 && idxA !== idxB
}

function getHitTileIndex(clientX, clientY) {
  const grid = document.getElementById('grid-cells')
  if (!grid) return -1
  const rect = grid.getBoundingClientRect()
  const relX = clientX - rect.left
  const relY = clientY - rect.top
  if (relX < 0 || relY < 0 || relX > rect.width || relY > rect.height) return -1

  const cellW = rect.width / 5
  const cellH = rect.height / 5
  const col = Math.floor(relX / cellW)
  const row = Math.floor(relY / cellH)
  if (col < 0 || col >= 5 || row < 0 || row >= 5) return -1

  // Generous circular hitbox (~78% radius) so diagonal drags feel effortless
  const centerX = (col + 0.5) * cellW
  const centerY = (row + 0.5) * cellH
  const dist = Math.hypot(relX - centerX, relY - centerY)
  const maxRadius = Math.min(cellW, cellH) * 0.44
  if (dist > maxRadius) return -1

  return row * 5 + col
}

function evaluateCurrentDrag() {
  const word = state.dragPath.map(i => state.letters[i]).join('')
  if (word.length === 0) {
    return {word: '', status: 'idle', label: '', steals: 0, needed: 0}
  }
  if (word.length < 3) {
    return {
      word,
      status: 'short',
      label: `${word.length}/3`,
      steals: 0,
      needed: 3,
    }
  }
  if (state.usedWordsYou.has(word)) {
    return {word, status: 'used', label: 'USED', steals: 0, needed: 0}
  }

  const strength = wordStrength(word)
  let maxBlocked = 0
  let steals = 0
  for (const idx of state.dragPath) {
    const owner = state.owners[idx]
    const str = state.strengths[idx]
    if (owner === 'AI' || owner === 'LOCK') {
      if (str >= strength) {
        maxBlocked = Math.max(maxBlocked, str + 1)
      } else {
        steals++
      }
    }
  }

  if (maxBlocked > 0) {
    return {
      word,
      status: 'blocked',
      label: `NEED ${maxBlocked}+`,
      steals,
      needed: maxBlocked,
    }
  }

  if (isKnownWord(word)) {
    const star = isTodayCategoryWord(word) ? `${daily.category.emoji} ` : ''
    if (steals > 0) {
      const verb = config.arena === 'solo' ? 'UNLOCK' : 'STEAL'
      return {
        word,
        status: 'steal',
        label: `${star}${verb} +${steals}`,
        steals,
        needed: 0,
      }
    }
    return {
      word,
      status: 'valid',
      label: `${star}${strength >= 6 ? 'FORTIFY ✓' : 'CLAIM ✓'}`,
      steals: 0,
      needed: 0,
    }
  }

  return {
    word,
    status: 'candidate',
    label: 'RELEASE TO CHECK',
    steals,
    needed: 0,
  }
}

function updateDragVisuals() {
  const pill = document.getElementById('drag-pill')
  const wordEl = document.getElementById('drag-word')
  const badgeEl = document.getElementById('drag-badge')
  const svg = document.getElementById('drag-svg')

  const info = evaluateCurrentDrag()

  if (info.status === 'idle') {
    pill.className =
      'px-4 py-1.5 rounded-full bg-[#111827] border border-slate-700/90 flex items-center gap-2.5 shadow-md transition-all duration-150'
    wordEl.textContent = 'DRAG TO SPELL'
    wordEl.className =
      'font-mono text-base font-black tracking-[0.18em] text-slate-500'
    badgeEl.classList.add('hidden')
  } else {
    wordEl.textContent = info.word
    badgeEl.classList.remove('hidden')
    badgeEl.textContent = info.label

    if (info.status === 'blocked' || info.status === 'used') {
      pill.className =
        'px-4 py-1.5 rounded-full bg-rose-950/80 border border-rose-500 flex items-center gap-2.5 shadow-lg shadow-rose-500/20'
      wordEl.className =
        'font-mono text-base font-black tracking-[0.18em] text-rose-200'
      badgeEl.className =
        'text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-rose-500 text-white'
    } else if (info.status === 'steal') {
      pill.className =
        'px-4 py-1.5 rounded-full bg-amber-950/80 border border-amber-400 flex items-center gap-2.5 shadow-lg shadow-amber-500/20'
      wordEl.className =
        'font-mono text-base font-black tracking-[0.18em] text-amber-200'
      badgeEl.className =
        'text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-amber-400 text-slate-950'
    } else if (info.status === 'valid') {
      pill.className =
        'px-4 py-1.5 rounded-full bg-cyan-950/90 border border-cyan-400 flex items-center gap-2.5 shadow-lg shadow-cyan-500/25'
      wordEl.className =
        'font-mono text-base font-black tracking-[0.18em] text-cyan-200'
      badgeEl.className =
        'text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-cyan-400 text-slate-950'
    } else {
      pill.className =
        'px-4 py-1.5 rounded-full bg-[#111827] border border-slate-500 flex items-center gap-2.5 shadow-md'
      wordEl.className =
        'font-mono text-base font-black tracking-[0.18em] text-white'
      badgeEl.className =
        'text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-slate-700 text-slate-200'
    }
  }

  // Draw glowing SVG path across selected tiles
  if (state.dragPath.length === 0) {
    svg.innerHTML = ''
    return
  }

  const pts = state.dragPath.map(idx => {
    const r = Math.floor(idx / 5)
    const c = idx % 5
    return {x: c * 20 + 10, y: r * 20 + 10}
  })

  const strokeColor =
    info.status === 'blocked' || info.status === 'used'
      ? '#F43F5E'
      : info.status === 'steal'
        ? '#FBBF24'
        : '#22D3EE'

  let svgContent = ''
  if (pts.length > 1) {
    const pointsStr = pts.map(p => `${p.x},${p.y}`).join(' ')
    svgContent += `<polyline points="${pointsStr}" fill="none" stroke="${strokeColor}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.85" />`
  }
  pts.forEach(p => {
    svgContent += `<circle cx="${p.x}" cy="${p.y}" r="2.2" fill="${strokeColor}" />`
  })
  svg.innerHTML = svgContent
}

function handlePointerDown(e) {
  if (!state.running) return
  const idx = getHitTileIndex(e.clientX, e.clientY)
  if (idx === -1) return

  getAudioContext()
  state.isDragging = true
  state.dragPath = [idx]
  playDragNote(0)
  renderBoard()
  updateDragVisuals()
}

function handlePointerMove(e) {
  if (!state.isDragging || !state.running) return
  const idx = getHitTileIndex(e.clientX, e.clientY)
  if (idx === -1) return

  const len = state.dragPath.length
  const lastIdx = state.dragPath[len - 1]
  if (idx === lastIdx) return

  // Backtrack one step if sliding back onto previous tile
  if (len >= 2 && idx === state.dragPath[len - 2]) {
    state.dragPath.pop()
    playDragNote(state.dragPath.length - 1)
    renderBoard()
    updateDragVisuals()
    return
  }

  // Add adjacent unused tile
  if (!state.dragPath.includes(idx) && isAdjacent(lastIdx, idx)) {
    state.dragPath.push(idx)
    playDragNote(state.dragPath.length - 1)
    renderBoard()
    updateDragVisuals()
  }
}

async function handlePointerUp() {
  if (!state.isDragging) return
  state.isDragging = false

  const path = state.dragPath.slice()
  const info = evaluateCurrentDrag()
  state.dragPath = []
  renderBoard()
  updateDragVisuals()

  if (!state.running || path.length < 3) return

  if (info.status === 'used') {
    playErrorSound()
    showToast(`"${info.word}" already played`)
    return
  }
  if (info.status === 'blocked') {
    playErrorSound()
    showToast(`Need ${info.needed}+ letters to break lock!`)
    return
  }

  let valid = info.status === 'valid' || info.status === 'steal'
  if (!valid && info.status === 'candidate') {
    const wordEl = document.getElementById('drag-word')
    if (wordEl) wordEl.textContent = `CHECKING ${info.word}...`
    valid = await checkWordValidAsync(info.word)
    updateDragVisuals()
  }

  if (!valid || !state.running) {
    playErrorSound()
    showToast(`"${info.word}" not in dictionary`)
    return
  }

  if (config.arena === 'multi') {
    if (isTodayCategoryWord(info.word)) state.categoryWordsUsed.add(info.word)
    await submitMultiplayerWord(info.word, path)
    return
  }

  // Solo Conquest or 1v1 Bot local claim
  const strength = wordStrength(info.word)
  const isBonus = isTodayCategoryWord(info.word)
  let actualSteals = 0
  for (const idx of path) {
    const o = state.owners[idx]
    if ((o === 'AI' || o === 'LOCK') && state.strengths[idx] >= strength) {
      playErrorSound()
      showToast(`Tile fortified! Need ${state.strengths[idx] + 1}+ letters`)
      return
    }
    if (o === 'AI' || o === 'LOCK') actualSteals++
  }

  state.usedWordsYou.add(info.word)
  for (const idx of path) {
    state.owners[idx] = 'YOU'
    state.strengths[idx] = strength
    state.starred[idx] = isBonus
  }

  if (isBonus && !state.categoryWordsUsed.has(info.word)) {
    state.categoryWordsUsed.add(info.word)
    if (config.arena === 'solo') {
      state.timeLeft = +(state.timeLeft + CATEGORY_TIME_BONUS).toFixed(1)
      triggerBonusFloater(
        `${daily.category.emoji} +${CATEGORY_TIME_BONUS.toFixed(1)}s`,
      )
    } else {
      triggerBonusFloater(
        `${daily.category.emoji} +${CATEGORY_STRENGTH_BONUS} STRENGTH`,
      )
    }
  }

  if (info.word.length > state.longestWord.length) {
    state.longestWord = info.word
  }
  if (actualSteals > 0) {
    state.stealsCount += actualSteals
    if (actualSteals > state.bestStealTiles) {
      state.bestStealTiles = actualSteals
      state.bestStealWord = info.word
    }
    playStealSound()
  } else {
    playClaimSound()
  }

  const verb = config.arena === 'solo' ? 'unlocked' : 'stole'
  const stealNote = actualSteals > 0 ? ` (${verb} ${actualSteals}!)` : ''
  const bonusNote = isBonus ? ` ${daily.category.emoji}` : ''
  setTicker(
    `<strong class="text-cyan-300">You</strong> claimed <strong class="text-white">${info.word}</strong>${bonusNote}${stealNote}`,
  )

  renderBoard(new Set(path))
  updateHUD()

  // Check Solo Wave Clear (25/25 tiles conquered)
  if (config.arena === 'solo') {
    const ownedCount = state.owners.filter(o => o === 'YOU').length
    if (ownedCount === 25) {
      state.wave += 1
      state.timeLeft = +(state.timeLeft + 10.0).toFixed(1)
      playStealSound()
      triggerBonusFloater('+10.0s WAVE CLEAR!')
      showToast(`Wave ${state.wave - 1} cleared! +10.0s bonus!`)
      document.getElementById('hud-right-label').textContent =
        `Wave ${state.wave}`
      document.getElementById('rule-hint').innerHTML =
        `Release to auto-claim. Conquer all <strong class="text-cyan-300">25 tiles</strong> to clear Wave ${state.wave} (+10s)!`
      setupWaveBoard(state.wave)
      renderBoard()
      updateHUD()
    }
  }
}

/* ============================================================================
   11. BOARD RENDERING, HUD & TOAST HELPERS
   ============================================================================ */
function renderBoard(justClaimedSet = new Set()) {
  const container = document.getElementById('grid-cells')
  if (!container) return

  const dragSet = new Set(state.dragPath)

  container.innerHTML = state.letters
    .map((ch, idx) => {
      const owner = state.owners[idx]
      const str = state.strengths[idx]
      const isDrag = dragSet.has(idx)
      const isAiTele = state.aiTelegraph.has(idx)
      const isPop = justClaimedSet.has(idx)

      let cls = 'bg-[#131C2E] border-slate-700/80 text-slate-100'
      let badge = ''

      const star =
        state.starred[idx] && (owner === 'YOU' || owner === 'AI')
          ? `<span class="absolute bottom-0.5 left-1 text-[10px] leading-none">${daily.category.emoji}</span>`
          : ''

      if (isDrag) {
        cls =
          'bg-cyan-400 border-white text-slate-950 scale-95 shadow-[0_0_20px_rgba(34,211,238,0.65)]'
      } else if (isAiTele) {
        cls =
          'bg-rose-500 border-amber-300 text-white scale-95 shadow-[0_0_18px_rgba(244,63,94,0.75)]'
      } else if (owner === 'YOU') {
        const fortified = str >= 6
        cls = fortified
          ? 'bg-cyan-950/95 border-amber-400 text-cyan-200 shadow-[inset_0_0_12px_rgba(251,191,36,0.25)]'
          : 'bg-cyan-950/90 border-cyan-500/80 text-cyan-200'
        badge = `<span class="absolute top-1 right-1.5 font-mono text-[9px] font-black ${fortified ? 'text-amber-300' : 'text-cyan-400/90'}">${str}</span>`
      } else if (owner === 'AI') {
        const fortified = str >= 6
        cls = fortified
          ? 'bg-rose-950/95 border-amber-400 text-rose-200 shadow-[inset_0_0_12px_rgba(251,191,36,0.25)]'
          : 'bg-rose-950/90 border-rose-500/80 text-rose-200'
        badge = `<span class="absolute top-1 right-1.5 font-mono text-[9px] font-black ${fortified ? 'text-amber-300' : 'text-rose-400/90'}">${str}</span>`
      } else if (owner === 'LOCK') {
        cls =
          'bg-amber-950/80 border-amber-500/80 text-amber-200 shadow-[inset_0_0_14px_rgba(245,158,11,0.22)]'
        badge = `<span class="absolute top-1 right-1.5 font-mono text-[9px] font-black text-amber-400">🔒${str}</span>`
      }

      return `
      <div class="tile-card relative rounded-2xl border-2 flex items-center justify-center font-black text-2xl sm:text-[26px] ${cls} ${isPop ? 'anim-claim' : ''}">
        <span>${ch}</span>
        ${badge}${star}
      </div>
    `
    })
    .join('')
}

function updateHUD() {
  const youTiles = state.owners.filter(o => o === 'YOU').length
  const aiTiles = state.owners.filter(o => o === 'AI').length
  const openTiles = 25 - youTiles - aiTiles

  document.getElementById('you-score').textContent = youTiles
  document.getElementById('neutral-score').textContent = openTiles

  if (config.arena === 'solo') {
    document.getElementById('ai-score').textContent = `${youTiles}/25`
  } else {
    document.getElementById('ai-score').textContent = aiTiles
  }

  document.getElementById('bar-you').style.width = `${(youTiles / 25) * 100}%`
  document.getElementById('bar-neutral').style.width =
    `${(openTiles / 25) * 100}%`
  document.getElementById('bar-ai').style.width = `${(aiTiles / 25) * 100}%`

  const count = state.usedWordsYou.size
  document.getElementById('words-count').textContent =
    `${count} ${count === 1 ? 'word' : 'words'}`
}

function setTicker(html) {
  const el = document.getElementById('ticker-text')
  if (el) el.innerHTML = html
}

function triggerBonusFloater(text) {
  const el = document.getElementById('bonus-floater')
  if (!el) return
  el.textContent = text
  el.classList.remove('hidden', 'anim-bonus')
  void el.offsetWidth
  el.classList.add('anim-bonus')
  setTimeout(() => el.classList.add('hidden'), 950)
}

let toastTimer = null
function showToast(msg) {
  const toast = document.getElementById('toast')
  const inner = document.getElementById('toast-inner')
  if (!toast || !inner) return
  inner.textContent = msg
  toast.classList.remove('opacity-0', '-translate-y-2')
  toast.classList.add('opacity-100', 'translate-y-0')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toast.classList.remove('opacity-100', 'translate-y-0')
    toast.classList.add('opacity-0', '-translate-y-2')
  }, 1900)
}

// Attach pointer listeners to the board wrapper
const boardWrap = document.getElementById('board-wrap')
boardWrap.addEventListener('pointerdown', handlePointerDown)
window.addEventListener('pointermove', handlePointerMove)
window.addEventListener('pointerup', () => void handlePointerUp())
window.addEventListener('pointercancel', () => void handlePointerUp())

// One delegated click handler instead of inline onclick attributes, which
// Reddit's web view content security policy may block.
const ACTIONS = {
  'toggle-mute': () => toggleMute(),
  'open-setup': () => openSetupModal(),
  'end-setup': () => {
    closeEndModal()
    openSetupModal()
  },
  arena: el => setArena(el.dataset.arena),
  mode: el => setMode(el.dataset.mode),
  difficulty: el => setDifficulty(el.dataset.difficulty),
  'create-room': () => {
    if (!daily.username)
      return showToast('Log in to Reddit to challenge other players')
    void createMultiplayerRoom(false)
  },
  'share-invite': () => void shareInvite(),
  'copy-code': () => copyRoomCode(),
  'join-room': () => void joinMultiplayerRoom(),
  'join-lobby': el => void joinMultiplayerRoom(el.dataset.code),
  'refresh-lobby': () => void refreshLobby(),
  start: () => startMatch(),
  'play-again': () => void handlePlayAgainClick(),
  'share-result': () => shareResult(),
}
document.addEventListener('click', e => {
  const el =
    e.target instanceof Element ? e.target.closest('[data-action]') : null
  if (!el) return
  const fn = ACTIONS[el.dataset.action]
  if (fn) fn(el)
})
document.getElementById('join-room-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') void joinMultiplayerRoom()
})

function countCategoryWordsOnDailyBoard() {
  const {solutions} = generatePlayableBoard(`${getTodaySeedString()}-W1`)
  const seen = new Set()
  for (const s of solutions) if (isTodayCategoryWord(s.word)) seen.add(s.word)
  return seen.size
}

// Boot: load the day's info, show a preview board, and join a shared invite.
async function boot() {
  const {letters} = generatePlayableBoard(getTodaySeedString())
  state.letters = letters
  renderBoard()
  updateSetupButtons()
  renderDailyInfo()

  await loadInit()
  daily.categoryWordsOnBoard = countCategoryWordsOnDailyBoard()
  const preview = generatePlayableBoard(getTodaySeedString())
  state.letters = preview.letters
  renderBoard()
  renderDailyInfo()

  // Opening a shared challenge link carries the room code as share data.
  let inviteCode = ''
  try {
    inviteCode = extractRoomCodeFromInput(getShareData() || '')
  } catch (_e) {
    /* no share data */
  }
  if (inviteCode.length >= 4) {
    config.arena = 'multi'
    updateSetupButtons()
    document.getElementById('join-room-input').value = inviteCode
    if (!daily.username) {
      document.getElementById('multi-waiting-sub').textContent =
        'Log in to Reddit to accept this challenge.'
      return
    }
    await joinMultiplayerRoom(inviteCode)
  }
}

void boot()
