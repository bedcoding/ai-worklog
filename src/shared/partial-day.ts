import type { DaySummaryItem } from './types'

/** 만들어지는 중인 일별 요약에서 지금까지 읽은 것 */
export interface PartialDay {
  /** 응답이 JSON으로 시작했는가. 아니면 글을 그대로 보여 줘야 한다 */
  json: boolean
  headline: string | null
  items: DaySummaryItem[]
}

/** 화면에 보일 값이 담긴 키. keywords는 결과 화면에서도 따로 두므로 읽지 않는다 */
const KEY_SOURCE = '"(headline|project|work)"\\s*:\\s*"'

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
  '"': '"',
  '\\': '\\',
  '/': '/'
}

/**
 * start부터 JSON 문자열 값을 읽는다.
 * 닫는 따옴표가 아직 오지 않았으면 받은 데까지만 돌려준다.
 * 이스케이프가 중간에 잘려 왔으면 그 앞까지만 돌려준다.
 */
function readString(text: string, start: number): { value: string; end: number } {
  let value = ''
  let i = start
  while (i < text.length) {
    const c = text[i]
    if (c === '"') return { value, end: i + 1 }
    if (c !== '\\') {
      value += c
      i++
      continue
    }
    const n = text[i + 1]
    if (n === undefined) break
    if (n === 'u') {
      const hex = text.slice(i + 2, i + 6)
      if (hex.length < 4) break
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        value += String.fromCharCode(parseInt(hex, 16))
        i += 6
        continue
      }
    }
    value += ESCAPES[n] ?? n
    i += 2
  }
  return { value, end: text.length }
}

/**
 * 만들어지는 중인 일별 요약 JSON에서 지금까지 나온 제목과 항목을 읽는다.
 *
 * 응답은 조각으로 오므로 JSON.parse는 끝날 때까지 실패한다.
 * 그래서 키 이름으로 값을 찾고, 아직 닫히지 않은 문자열은 받은 데까지 읽는다.
 * 화면에 흘리는 용도라 엄밀한 파싱이 아니다.
 * 저장하는 요약은 끝난 뒤 받은 전체 글로 따로 만든다.
 */
export function readPartialDay(text: string): PartialDay {
  // 아직 공백뿐이면 JSON으로 둔다.
  // 백틱 하나로 시작해도 코드 블록으로 본다.
  // 코드 블록 표시가 조각으로 나뉘어 오면 그 사이에 글이 그대로 비친다.
  const head = text.trimStart()
  const json = head === '' || head[0] === '{' || head[0] === '`'
  const out: PartialDay = { json, headline: null, items: [] }
  if (!json) return out

  // 아직 값이 오지 않은 칸은 undefined로 둔다.
  // 빈 문자열로 끝난 칸과 갈라야 다음 값이 엉뚱한 항목에 붙지 않는다.
  const items: { project?: string; work?: string }[] = []
  const re = new RegExp(KEY_SOURCE, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const { value, end } = readString(text, m.index + m[0].length)
    const key = m[1]
    if (key === 'headline') {
      out.headline = value
    } else {
      const field = key as 'project' | 'work'
      const last = items[items.length - 1]
      if (last && last[field] === undefined) last[field] = value
      else items.push({ [field]: value })
    }
    // 값 안에 키처럼 생긴 글이 있어도 키로 읽지 않도록 값 뒤에서 이어 찾는다
    re.lastIndex = end
  }
  out.items = items.map((i) => ({ project: i.project ?? '', work: i.work ?? '' }))
  return out
}
