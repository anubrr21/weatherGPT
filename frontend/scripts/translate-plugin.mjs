import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

const K = ts.SyntaxKind
const ATTRIBUTES = new Set(['aria-label', 'aria-valuetext', 'aria-description', 'title', 'placeholder', 'alt'])
const SKIPPED = /[\\/](?:Markdown|Intro|Logo|PdfButton)\.tsx$|[\\/](?:tour|phone)[\\/]/
const LETTERS = /\p{L}{2}/u

const literal = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)
const unwrap = (n) => (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n) ? unwrap(n.expression) : n)

function hasJsx(node) {
  let found = false
  const look = (n) => {
    if (found) return
    if (ts.isJsxElement(n) || ts.isJsxFragment(n) || ts.isJsxSelfClosingElement(n)) found = true
    else ts.forEachChild(n, look)
  }
  look(node)
  return found
}

const ENTITIES = { nbsp: '\u00a0', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", middot: '·', deg: '°', ldquo: '“', rdquo: '”', rsquo: '’', mdash: '—', ndash: '–', hellip: '…' }
const decode = (text) => text.replace(/&(\w+);/g, (all, name) => ENTITIES[name] ?? all)

function cook(raw) {
  const lines = raw.split(/\r?\n/)
  if (lines.length === 1) return decode(raw.replace(/\t/g, ' '))
  const kept = lines.map((line, i) => {
    let s = line.replace(/\t/g, ' ')
    if (i > 0) s = s.replace(/^ +/, '')
    if (i < lines.length - 1) s = s.replace(/ +$/, '')
    return s
  })
  return decode(kept.filter(Boolean).join(' '))
}

function templateParts(node) {
  const parts = [node.head.text]
  for (const span of node.templateSpans) parts.push(span.expression, span.literal.text)
  return parts
}

function expand(parts) {
  const at = parts.findIndex((p) => typeof p !== 'string' && ts.isConditionalExpression(unwrap(p)) && [unwrap(p).whenTrue, unwrap(p).whenFalse].every((b) => literal(unwrap(b)) || ts.isTemplateExpression(unwrap(b)) || ts.isConditionalExpression(unwrap(b))))
  if (at < 0) return { parts: merge(parts) }
  const choice = unwrap(parts[at])
  const branch = (b) => {
    const node = unwrap(b)
    const inner = literal(node) ? [node.text] : ts.isTemplateExpression(node) ? templateParts(node) : [node]
    return expand([...parts.slice(0, at), ...inner, ...parts.slice(at + 1)])
  }
  return { test: choice.condition, yes: branch(choice.whenTrue), no: branch(choice.whenFalse) }
}

function merge(parts) {
  const out = []
  for (const p of parts) {
    const node = typeof p === 'string' ? p : literal(unwrap(p)) ? unwrap(p).text : p
    if (typeof node === 'string' && typeof out.at(-1) === 'string') out[out.length - 1] += node
    else if (node !== '') out.push(node)
  }
  return out
}

export function transform(code, file, keys = new Set()) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let used = false

  const slice = (node) => {
    let out = ''
    let at = node.getStart(source)
    ts.forEachChild(node, (child) => {
      const start = child.getStart(source)
      if (start < at) return
      out += code.slice(at, start) + emit(child)
      at = child.getEnd()
    })
    return out + code.slice(at, node.getEnd())
  }

  const call = (name, ...args) => {
    used = true
    return `__${name}(${args.join(', ')})`
  }

  const known = (text) => {
    const key = text.trim()
    if (LETTERS.test(key.replace(/\{\d+\}/g, ''))) keys.add(key)
  }

  const fromParts = (parts) => {
    const merged = merge(parts)
    const words = merged.filter((p) => typeof p === 'string').join('')
    if (!merged.some((p) => typeof p !== 'string')) {
      if (!LETTERS.test(words)) return JSON.stringify(words)
      known(words)
      return call('tr', JSON.stringify(words))
    }
    let index = 0
    const values = []
    const template = merged.map((p) => (typeof p === 'string' ? p.replace(/[{}]/g, '') : (values.push(value(p)), `{${index++}}`))).join('')
    known(template)
    return call('tx', JSON.stringify(template), `[${values.join(', ')}]`)
  }

  const branch = (tree) => (tree.parts ? fromParts(tree.parts) : `(${emit(tree.test)} ? ${branch(tree.yes)} : ${branch(tree.no)})`)

  const value = (node) => {
    const inner = unwrap(node)
    if (literal(inner)) {
      if (!LETTERS.test(inner.text)) return slice(inner)
      known(inner.text)
      return call('tr', slice(inner))
    }
    if (ts.isTemplateExpression(inner)) return branch(expand(templateParts(inner)))
    if (ts.isConditionalExpression(inner)) return `(${emit(inner.condition)} ? ${value(inner.whenTrue)} : ${value(inner.whenFalse)})`
    if (ts.isBinaryExpression(inner)) {
      const op = inner.operatorToken.kind
      if (op === K.AmpersandAmpersandToken) return `(${emit(inner.left)} && ${value(inner.right)})`
      if (op === K.BarBarToken || op === K.QuestionQuestionToken) return `(${value(inner.left)} ${op === K.BarBarToken ? '||' : '??'} ${value(inner.right)})`
      if (op === K.PlusToken) return call('ts', slice(inner))
      return emit(node)
    }
    if (ts.isNumericLiteral(inner) || inner.kind === K.NullKeyword || inner.kind === K.TrueKeyword || inner.kind === K.FalseKeyword) return code.slice(inner.getStart(source), inner.getEnd())
    if (ts.isJsxElement(inner) || ts.isJsxFragment(inner) || ts.isJsxSelfClosingElement(inner)) return emit(node)
    if (ts.isIdentifier(inner) && inner.text === 'children') return emit(node)
    if (hasJsx(inner)) return emit(node)
    return call('ts', slice(node))
  }

  const children = (list) => {
    let out = ''
    let run = []
    const flush = () => {
      if (!run.length) return
      const parts = []
      for (const n of run) parts.push(ts.isJsxText(n) ? cook(n.text) : n.expression)
      const merged = merge(parts)
      const text = merged.filter((p) => typeof p === 'string').join('')
      const only = merged.length === 1 && typeof merged[0] !== 'string'
      if (!merged.length) out += run.map((n) => code.slice(n.getFullStart(), n.getEnd())).join('')
      else if (only) out += `{${value(merged[0])}}`
      else if (!LETTERS.test(text)) out += merged.map((p) => (typeof p === 'string' ? `{${JSON.stringify(p)}}` : `{${value(p)}}`)).join('')
      else {
        let lead = ''
        let tail = ''
        if (typeof merged[0] === 'string') {
          lead = merged[0].match(/^[ \u00a0]*/)[0]
          merged[0] = merged[0].slice(lead.length)
        }
        const last = merged.length - 1
        if (typeof merged[last] === 'string') {
          tail = merged[last].match(/[ \u00a0]*$/)[0]
          merged[last] = merged[last].slice(0, merged[last].length - tail.length)
        }
        out += `${lead ? `{${JSON.stringify(lead)}}` : ''}{${branch(expand(merged))}}${tail ? `{${JSON.stringify(tail)}}` : ''}`
      }
      run = []
    }
    for (const child of list) {
      const plain = ts.isJsxText(child) || (ts.isJsxExpression(child) && child.expression && !child.dotDotDotToken && !hasJsx(child.expression))
      if (plain) run.push(child)
      else {
        flush()
        out += emit(child)
      }
    }
    flush()
    return out
  }

  const emit = (node) => {
    if (ts.isJsxElement(node)) {
      const tag = node.openingElement.tagName.getText(source)
      const body = tag === 'style' || tag === 'code' || tag === 'Markdown' ? node.children.map((c) => code.slice(c.getFullStart(), c.getEnd())).join('') : children(node.children)
      return emit(node.openingElement) + body + slice(node.closingElement)
    }
    if (ts.isJsxFragment(node)) return slice(node.openingFragment) + children(node.children) + slice(node.closingFragment)
    if (ts.isJsxExpression(node) && node.expression && ts.isJsxElement(node.parent)) return `{${value(node.expression)}}`
    if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(source)
      const init = node.initializer
      if (ATTRIBUTES.has(name)) {
        if (ts.isStringLiteral(init)) {
          known(init.text)
          return `${name}={${call('tr', JSON.stringify(init.text))}}`
        }
        if (ts.isJsxExpression(init) && init.expression && !hasJsx(init.expression)) return `${name}={${value(init.expression)}}`
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'bindTooltip' && node.arguments.length) {
      const [first, ...rest] = node.arguments
      return `${emit(node.expression)}(${[call('tip', slice(first)), ...rest.map(emit)].join(', ')})`
    }
    return slice(node)
  }

  let out = ''
  let at = 0
  for (const statement of source.statements) {
    out += code.slice(at, statement.getStart(source)) + emit(statement)
    at = statement.getEnd()
  }
  out += code.slice(at)
  return used ? { code: `import { tr as __tr, tx as __tx, ts as __ts, tip as __tip } from '/src/lib/i18n.ts'\n${out}` } : null
}

export default function translate() {
  let root = ''
  return {
    name: 'weathergpt-translate',
    enforce: 'pre',
    configResolved(config) {
      root = resolve(config.root, 'src')
    },
    transform(code, id) {
      const file = id.split('?')[0]
      if (!file.endsWith('.tsx') || relative(root, file).startsWith('..') || SKIPPED.test(file)) return null
      const result = transform(code, file)
      return result && { code: result.code, map: null }
    },
  }
}

export function sources(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.tsx?$/.test(f.name))
    .map((f) => join(f.parentPath, f.name))
}

function looseText(code, file, keys) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const LABELS = /^(?:label|title|hint|text|what|when|name|short|note|help|says|asks|body|detail|message|unit|summary|description|heading|empty|cta|lead|sub|subtitle|caption|legend|advice|reason|why|how|tip|tag|state|status|full|long|desc)$/
  const look = (n) => {
    if (ts.isImportDeclaration(n) || ts.isTypeNode(n) || ts.isJsxAttribute(n) && /^(?:className|d|viewBox|style|id|type|role|src|href|key|name|data-|rel|target|stroke|fill)/.test(n.name.getText(source))) return
    if (literal(n)) {
      const text = n.text.trim()
      const prop = ts.isPropertyAssignment(n.parent) ? n.parent.name.getText(source) : ''
      if (LETTERS.test(text) && !/^https?:|^[a-z-]+\/|[{};=]|^\W*[\w-]+:[\w-]+$/.test(text) && (LABELS.test(prop) || /^\p{Lu}/u.test(text) || (/ /.test(text) && !/^[MmLl][\d .-]/.test(text)))) keys.add(text)
      return
    }
    if (ts.isTemplateExpression(n)) {
      const { parts } = { parts: templateParts(n) }
      const walk = (tree) => {
        if (!tree.parts) return walk(tree.yes), walk(tree.no)
        let i = 0
        const text = tree.parts.map((p) => (typeof p === 'string' ? p : `{${i++}}`)).join('').trim()
        const words = text.replace(/\{\d+\}/g, '')
        if (LETTERS.test(words) && !/https?:|[<>=;]|^\/|px|rgba?\(|\bdeg\)|translate/.test(words) && / /.test(text)) keys.add(text)
      }
      walk(expand(parts))
    }
    ts.forEachChild(n, look)
  }
  look(source)
}

export function collect(dir) {
  const sure = new Set()
  const loose = new Set()
  for (const file of sources(dir)) {
    if (SKIPPED.test(file)) continue
    const code = readFileSync(file, 'utf8')
    if (file.endsWith('.tsx')) transform(code, file, sure)
    looseText(code, file, loose)
  }
  for (const key of sure) loose.delete(key)
  return { sure: [...sure], loose: [...loose] }
}
