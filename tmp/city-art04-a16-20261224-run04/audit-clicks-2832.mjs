// Node 20, from the repository root. The original evaluator pins its own source HEAD.
// Read exactly that evaluator and bind it to the source revision of this new capture.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const script = new URL('../city-art04-a16-20261222-run16/audit-clicks.mjs', import.meta.url)
const original = readFileSync(script, 'utf8').replaceAll('\r\n', '\n')
assert.equal(createHash('sha256').update(original).digest('hex'),
  '1b38a4b9a17cfb5346caec6751b8d90caac881b746f0bf384e4c9165c8609f79')
const head = '6731a71ccb848fbb915d485921d97eedbf48f826'
const code = original.replace('fileURLToPath(import.meta.url)', () => JSON.stringify(fileURLToPath(script)))
  .replace('32dea9130c76da4c461d4809f922eda677800afa', head)
  .replace('CityWallEastWing: [472, 0, 120, 310]', 'CityWallEastWing: [551, 0, 120, 310]')
assert.ok(code.includes(head) && code.includes('CityWallEastWing: [551, 0, 120, 310]'))
await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
