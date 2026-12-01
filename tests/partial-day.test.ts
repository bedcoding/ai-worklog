import { describe, expect, it } from 'vitest'
import { readPartialDay } from '@shared/partial-day'

const DONE = {
  headline: '결제 화면 개선',
  items: [
    { project: 'shop', work: '결제 버튼 문구 수정' },
    { project: 'shop', work: '주문 내역 필터 추가' },
    { project: 'admin', work: '권한 목록 정리' }
  ]
}
const FULL = JSON.stringify({ ...DONE, keywords: ['결제', '주문'] }, null, 2)

describe('readPartialDay', () => {
  it('끝까지 받으면 제목과 항목을 모두 읽는다', () => {
    expect(readPartialDay(FULL)).toEqual({ json: true, ...DONE })
  })

  it('어느 글자에서 끊겨도 받은 데까지만 읽고, 앞서 읽은 항목을 잃지 않는다', () => {
    let seen = 0
    for (let n = 0; n <= FULL.length; n++) {
      const p = readPartialDay(FULL.slice(0, n))
      expect(p.json).toBe(true)
      expect(p.items.length).toBeGreaterThanOrEqual(seen)
      seen = p.items.length
      if (p.headline !== null) expect(DONE.headline.startsWith(p.headline)).toBe(true)
      p.items.forEach((item, i) => {
        expect(DONE.items[i].project.startsWith(item.project)).toBe(true)
        expect(DONE.items[i].work.startsWith(item.work)).toBe(true)
      })
    }
  })

  it('이스케이프를 풀고, 중간에 잘린 이스케이프는 그 앞까지만 읽는다', () => {
    expect(readPartialDay(String.raw`{"headline": "따옴표 \"안\" 줄\n바꿈 é"}`).headline).toBe(
      '따옴표 "안" 줄\n바꿈 é'
    )
    expect(readPartialDay('{"headline": "줄\\').headline).toBe('줄')
    expect(readPartialDay('{"headline": "a\\u00').headline).toBe('a')
  })

  it('값 안에 키처럼 생긴 글이 있어도 키로 읽지 않는다', () => {
    const p = readPartialDay(String.raw`{"headline": "a \"work\": \"b", "items": []}`)
    expect(p.headline).toBe('a "work": "b')
    expect(p.items).toEqual([])
  })

  it('코드 블록으로 감싸 오거나 앞에 공백이 있어도 JSON으로 읽는다', () => {
    expect(readPartialDay('```json\n{"headline": "x"')).toMatchObject({ json: true, headline: 'x' })
    expect(readPartialDay('`')).toMatchObject({ json: true, headline: null })
    expect(readPartialDay('  \n{"headline": "y')).toMatchObject({ json: true, headline: 'y' })
    expect(readPartialDay('')).toMatchObject({ json: true, headline: null, items: [] })
  })

  it('JSON이 아닌 글은 그렇다고만 알린다', () => {
    expect(readPartialDay('오늘은 결제 화면을 고쳤습니다')).toEqual({
      json: false,
      headline: null,
      items: []
    })
  })

  it('키 순서가 달라도 같은 항목끼리 짝을 짓는다', () => {
    expect(
      readPartialDay('{"items": [{"work": "a", "project": "p"}, {"work": "b"').items
    ).toEqual([
      { project: 'p', work: 'a' },
      { project: '', work: 'b' }
    ])
    // 빈 값으로 끝난 칸에 다음 항목의 값이 붙지 않는다
    expect(
      readPartialDay('{"items": [{"project": "", "work": "a"}, {"project": "q", "work": "b"}]}').items
    ).toEqual([
      { project: '', work: 'a' },
      { project: 'q', work: 'b' }
    ])
  })
})
