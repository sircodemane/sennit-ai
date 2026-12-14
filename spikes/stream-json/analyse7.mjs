// THROWAWAY: summarise a p7 log. node analyse7.mjs <scenario>
import fs from 'node:fs'
const L = fs.readFileSync(`logs/p7-${process.argv[2]}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const seq = []; let run = null; const shapes = {}; let text = ''; const deltaSizes = []; const deltaT = []
const asstTexts = []; const msgIds = new Set()
for (const { dir, t, frame: f } of L) {
  if (dir === 'out') { seq.push(`${t} OUT ${f.type}/${f.request?.subtype ?? ''}`); run = null; continue }
  let label = f.type + (f.subtype ? '/' + f.subtype : '') + (f.state ? ':' + f.state : '')
  if (f.type === 'stream_event') {
    const e = f.event; label = 'se:' + e.type + (e.delta ? '.' + e.delta.type : '') + (e.content_block ? '.' + e.content_block.type : '') + (f.parent_tool_use_id ? '[sub]' : '')
    shapes['frame'] ??= Object.keys(f).join(','); shapes[e.type] ??= JSON.stringify(e).slice(0, 260)
    if (e.type === 'message_start') msgIds.add(e.message.id)
    if (e.delta?.type === 'text_delta') { text += e.delta.text; deltaSizes.push(e.delta.text.length); deltaT.push(t) }
    if (e.delta?.type === 'thinking_delta') shapes['thinking_delta_sample'] ??= JSON.stringify(e.delta).slice(0, 200)
  }
  if (f.type === 'assistant') { label += `(${f.message.id?.slice(-6)} ${f.message.content.map((b) => b.type).join('+')})`; for (const b of f.message.content) if (b.type === 'text') asstTexts.push(b.text) }
  if (run && run.label === label) { run.n++; run.t2 = t } else { run = { label, n: 1, t, t2: t }; seq.push(run) }
}
for (const r of seq) console.log(typeof r === 'string' ? r : `${r.t}${r.n > 1 ? '-' + r.t2 : ''} ${r.label}${r.n > 1 ? ' x' + r.n : ''}`)
console.log('SHAPES', JSON.stringify(shapes, null, 1))
console.log('message_start ids', [...msgIds].map((i) => i.slice(-6)))
console.log('deltas', deltaSizes.length, 'avg chars', (deltaSizes.reduce((a, b) => a + b, 0) / (deltaSizes.length || 1)).toFixed(1), 'max', Math.max(0, ...deltaSizes), 'span ms', deltaT.length ? deltaT.at(-1) - deltaT[0] : 0)
console.log('concat deltas == assistant texts joined:', text === asstTexts.join(''), text.length, asstTexts.join('').length)
