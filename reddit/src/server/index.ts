#!/usr/bin/env -S node --experimental-strip-types --no-warnings=ExperimentalWarning
import {createServer, getServerPort} from '@devvit/web/server'
import wordsText from '../../public/words.txt'
import {setDictionary} from './dictionary.ts'
import {onReq} from './server.ts'

setDictionary(wordsText)

const server = createServer(onReq)
const port: number = getServerPort()

server.on('error', err => console.error(`server error; ${err.stack}`))
server.listen(port, () => console.log(`http://localhost:${port}`))
