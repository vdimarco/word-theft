#!/usr/bin/env node
// Builds public/words.txt, the dictionary both the client and server use.
//
// Sources:
// - SCOWL size 60 (english + american), via the wordlist-english package.
//   Copyright 2000-2016 Kevin Atkinson; see NOTICE.md.
// - The original game's word lists (../words.json and src/shared/common-words.ts).
// - Every daily category word, so category bonuses are always playable.
//
// Slurs and other offensive words are removed. Run: npm run build:words
import {readFileSync, writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'

const require = createRequire(import.meta.url)
const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')

const words = new Set()
const add = w => {
  const u = String(w).toUpperCase()
  if (/^[A-Z]{3,12}$/.test(u)) words.add(u)
}

for (const tier of [10, 20, 35, 40, 50, 55, 60])
  for (const dialect of ['english', 'american'])
    for (const w of require(`wordlist-english/${dialect}-words-${tier}.json`))
      if (/^[a-z]+$/.test(w)) add(w)

for (const w of JSON.parse(read('../words.json'))) add(w)
for (const w of read('src/shared/common-words.ts').match(/\b[A-Z]{3,}\b/g))
  add(w)
const categorySrc = read('src/shared/categories.ts')
for (const block of categorySrc.match(/list\(`([^`]*)`\)/g))
  for (const w of block.slice(6, -2).trim().split(/\s+/)) add(w)

// Words never accepted. Matched exactly and with a plural S.
const BLOCKED = `
CHINK CHINKS COON COONS DAGO DAGOS DYKE DYKES FAG FAGS FAGGOT FAGGOTS GOOK
GOOKS HOMO HOMOS KIKE KIKES NEGRO NEGROES NIGGER NIGGERS NIGGA NIGGAS PAKI
PAKIS RETARD RETARDS SPIC SPICS SPIK TRANNY TRANNIES WETBACK WETBACKS
GYPPED GYP GYPS JAP JAPS HALFWIT SPAZ SPASTIC TARBABY WOP WOPS
CUNT CUNTS TWAT TWATS WHORE WHORES SLUT SLUTS RAPE RAPED RAPES RAPIST
`
  .trim()
  .split(/\s+/)
for (const w of BLOCKED) {
  words.delete(w)
  words.delete(`${w}S`)
}

const sorted = [...words].sort()
writeFileSync(new URL('public/words.txt', root), `${sorted.join('\n')}\n`)
console.log(`public/words.txt: ${sorted.length} words`)
