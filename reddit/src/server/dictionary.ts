let words: ReadonlySet<string> = new Set()

/** Called once at startup with the bundled `public/words.txt`. */
export function setDictionary(text: string): void {
  words = new Set(text.split('\n').filter(Boolean))
}

export function isWord(word: string): boolean {
  return words.has(word)
}
