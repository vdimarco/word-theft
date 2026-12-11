import {requestExpandedMode} from '@devvit/web/client'
import {Endpoint, type InitRsp, utcDateKey} from '../shared/api.ts'
import {categoryForDate} from '../shared/categories.ts'

const startBtn = document.getElementById('start-btn') as HTMLButtonElement
const categoryEl = document.getElementById('category') as HTMLElement
const leaderEl = document.getElementById('leader') as HTMLElement

startBtn.addEventListener('click', ev => requestExpandedMode(ev, 'game'))

const local = categoryForDate(utcDateKey(Date.now()))
categoryEl.textContent = `${local.emoji} ${local.name}`

void (async () => {
  try {
    const rsp = await fetch(Endpoint.Init)
    if (!rsp.ok) return
    const init: InitRsp = await rsp.json()
    categoryEl.textContent = `${init.category.emoji} ${init.category.name}`
    const top = init.leaderboard[0]
    leaderEl.textContent = top
      ? `Today's top thief: u/${top.name} with ${top.score} tiles`
      : 'No scores yet today. Be the first!'
  } catch {
    // The splash still works without the leaderboard line.
  }
})()
