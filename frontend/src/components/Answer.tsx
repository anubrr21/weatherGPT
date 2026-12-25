import type { ReactNode } from 'react'
import Markdown from './Markdown'

const isRow = (line: string) => /^\s*\|.*\S/.test(line)
const isRule = (line: string) => /^\s*\|?[\s:|-]*-[\s:|-]*$/.test(line)
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())

function Table({ lines }: { lines: string[] }) {
  const [head, ...body] = lines.filter((line) => !isRule(line)).map(cells)
  if (!head) return null
  return (
    <div className="md-table" tabIndex={0} role="region" aria-label="Table">
      <table>
        <thead>
          <tr>{head.map((cell, i) => <th key={i}><Markdown text={cell} /></th>)}</tr>
        </thead>
        <tbody>
          {body.map((row, r) => (
            <tr key={r}>{head.map((_, i) => <td key={i}><Markdown text={row[i] ?? ''} /></td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function Answer({ text }: { text: string }) {
  const parts: ReactNode[] = []
  let buffer: string[] = []
  let table = false
  const flush = () => {
    if (buffer.length) parts.push(table ? <Table key={parts.length} lines={buffer} /> : <Markdown key={parts.length} text={buffer.join('\n')} />)
    buffer = []
  }
  for (const line of text.replace(/^(#{1,4} )(?:#{1,4} )+/gm, '$1').split('\n')) {
    if (isRow(line) !== table) {
      flush()
      table = !table
    }
    buffer.push(line)
  }
  flush()
  return <div className="answer">{parts}</div>
}
