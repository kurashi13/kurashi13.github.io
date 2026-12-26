#!/usr/bin/env node
/* =========================================================
   News Scroll ウィジェット用 JSON 生成スクリプト

   Even Hub ウィジェット (ダッシュボード表示) のデータ受け口が
   返す JSON を生成する。GitHub Actions から定期実行され、
   GitHub Pages で公開される静的 JSON を更新する。

   使い方:
     node generate.mjs [出力先パス]
     (既定: ./news-widget.json)

   情報源・鮮度ルールは News Scroll プラグイン (src/main.ts
   v0.2.4) と同一:
     - NHK 6カテゴリを直接取得 (RSS XML)
     - 他の16フィードは rss2json 経由
     - 24時間より古い記事と日付パース不可の記事は除外
     - 全源統合後に発表時刻の降順ソート + 同タイトル重複排除
     - Google News は本文を使わず見出しのみ (末尾の媒体名除去)
   ウィジェット側の制約 (公式ドキュメント):
     - 1コンテナのテキストは更新時 512 UTF-8 バイトまで
     - フォント 20px 固定・行高 28px で、表示は「表示用に
       整えた文字列をバックエンドで返す」ことが前提
   そのため見出し・本文はここで表示幅に合わせて切り詰める:
     - Card (幅320px): 1行=全角15文字 (30単位) × 2行
     - Expanded (幅528px): 1行=全角25文字 (50単位) × 2行
   全取得が失敗した場合はファイルを変更せず終了コード1で
   終わる (前回の良い内容を残す)。
   ========================================================= */

import { writeFileSync } from 'node:fs'

const FETCH_TIMEOUT_MS = 15000
const MAX_AGE_MS = 24 * 60 * 60 * 1000
const DESC_MAX_CHARS = 300

/* 幅の単位: 全角=2 / 半角=1 (プラグインの charUnits と同じ数え方) */
const CARD_MAX_UNITS = 30 * 2 // Card 見出し: 2行分
const EXPANDED_MAX_UNITS = 50 * 2 // Expanded 見出し・本文: 2行分

const NHK_FEED_URLS = [
  'https://www3.nhk.or.jp/rss/news/cat0.xml', // 主要
  'https://www3.nhk.or.jp/rss/news/cat1.xml', // 社会
  'https://www3.nhk.or.jp/rss/news/cat4.xml', // 政治
  'https://www3.nhk.or.jp/rss/news/cat5.xml', // 経済
  'https://www3.nhk.or.jp/rss/news/cat6.xml', // 国際
  'https://www3.nhk.or.jp/rss/news/cat7.xml', // スポーツ
]

const RSS2JSON_FEEDS = [
  { label: 'Yahoo', rssUrl: 'https://news.yahoo.co.jp/rss/categories/domestic.xml' },
  { label: 'Yahoo', rssUrl: 'https://news.yahoo.co.jp/rss/categories/world.xml' },
  { label: 'Yahoo', rssUrl: 'https://news.yahoo.co.jp/rss/categories/business.xml' },
  { label: 'Yahoo', rssUrl: 'https://news.yahoo.co.jp/rss/categories/sports.xml' },
  { label: 'Yahoo', rssUrl: 'https://news.yahoo.co.jp/rss/categories/entertainment.xml' },
  { label: 'IT', rssUrl: 'https://rss.itmedia.co.jp/rss/2.0/news_bursts.xml' },
  { label: '朝日', rssUrl: 'http://rss.asahi.com/rss/asahi/newsheadlines.rdf' },
  { label: '毎日', rssUrl: 'https://mainichi.jp/rss/etc/mainichi-flash.rss' },
  { label: 'livedoor', rssUrl: 'http://news.livedoor.com/rss/summary/41.xml' },
  { label: '文春', rssUrl: 'https://bunshun.jp/list/feed/rss' },
  { label: '東洋経済', rssUrl: 'https://toyokeizai.net/list/feed/rss' },
  { label: 'ハフポスト', rssUrl: 'https://www.huffingtonpost.jp/feeds/index.xml' },
  {
    label: 'GN',
    rssUrl: 'https://news.google.com/rss?hl=ja&gl=JP&ceid=JP:ja',
    googleNews: true,
  },
  {
    label: 'GN',
    rssUrl:
      'https://news.google.com/rss/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRFp1ZEdvU0FtVnVHZ0pWVXlnQVAB?hl=ja&gl=JP&ceid=JP:ja',
    googleNews: true,
  },
  {
    label: 'GN',
    rssUrl:
      'https://news.google.com/rss/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNREpxYW5RU0FtVnVHZ0pWVXlnQVAB?hl=ja&gl=JP&ceid=JP:ja',
    googleNews: true,
  },
  {
    label: 'GN',
    rssUrl:
      'https://news.google.com/rss/topics/CAAqJggKIiBDQkFTRWdvSUwyMHZNRGRqTVhZU0FtVnVHZ0pWVXlnQVAB?hl=ja&gl=JP&ceid=JP:ja',
    googleNews: true,
  },
]

function rss2jsonUrl(rssUrl) {
  return 'https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(rssUrl)
}

async function fetchWithTimeout(url) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res
  } finally {
    clearTimeout(timer)
  }
}

/* ---------------- NHK RSS (XML) の最小パース ---------------- */

function xmlUnescape(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .trim()
}

function xmlField(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))
  return m ? xmlUnescape(m[1]) : ''
}

async function fetchNhkFeed(url) {
  const res = await fetchWithTimeout(url)
  const xml = await res.text()
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/g) ?? []
  const out = []
  for (const block of blocks) {
    const title = xmlField(block, 'title')
    if (!title) continue
    const pub = Date.parse(xmlField(block, 'pubDate'))
    if (Number.isNaN(pub)) continue
    let desc = stripTags(xmlField(block, 'description'))
    if (desc.length > DESC_MAX_CHARS) desc = desc.slice(0, DESC_MAX_CHARS)
    out.push({ source: 'NHK', title, desc, time: pub })
  }
  return out
}

/* ---------------- rss2json 経由 (プラグインと同一処理) ---------------- */

function stripTags(s) {
  return s
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim()
}

function stripGnSuffix(title) {
  const idx = title.lastIndexOf(' - ')
  return idx > 0 ? title.slice(0, idx).trim() : title
}

async function fetchViaRss2Json(feed) {
  const res = await fetchWithTimeout(rss2jsonUrl(feed.rssUrl))
  const data = await res.json()
  if (data.status !== 'ok' || !Array.isArray(data.items)) {
    throw new Error(`rss2json response not ok (${feed.label})`)
  }
  const out = []
  for (const it of data.items) {
    let title = (it.title ?? '').trim()
    if (!title) continue
    const pub = it.pubDate ? Date.parse(it.pubDate.replace(' ', 'T') + 'Z') : NaN
    if (Number.isNaN(pub)) continue
    let desc = ''
    if (feed.googleNews) {
      title = stripGnSuffix(title)
    } else {
      desc = stripTags(it.description ?? '')
      if (desc.length > DESC_MAX_CHARS) desc = desc.slice(0, DESC_MAX_CHARS)
    }
    out.push({ source: feed.label, title, desc, time: pub })
  }
  return out
}

/* ---------------- 表示文字列の整形 ---------------- */

function charUnits(ch) {
  const cp = ch.codePointAt(0)
  return cp !== undefined && cp <= 0xff ? 1 : 2
}

function textUnits(s) {
  let u = 0
  for (const ch of s) u += charUnits(ch)
  return u
}

/**
 * 表示幅 (単位) に収まるよう切り詰める。切り詰めた場合は
 * 末尾に '…' (2単位) を付ける。空白類は単一スペースに潰す。
 */
function fitText(text, maxUnits) {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (textUnits(flat) <= maxUnits) return flat
  const budget = maxUnits - 2 // '…' の分
  let out = ''
  let units = 0
  for (const ch of flat) {
    const u = charUnits(ch)
    if (units + u > budget) break
    out += ch
    units += u
  }
  return out + '…'
}

function pad(n) {
  return (n < 10 ? '0' : '') + n
}

/** JST (UTC+9) の Date を作る */
function jstDate(epochMs) {
  return new Date(epochMs + 9 * 60 * 60 * 1000)
}

function fmtJstMDHM(epochMs) {
  const d = jstDate(epochMs)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

/* ---------------- メイン ---------------- */

async function main() {
  const outPath = process.argv[2] ?? 'news-widget.json'
  const jobs = [
    ...NHK_FEED_URLS.map((u) => fetchNhkFeed(u)),
    ...RSS2JSON_FEEDS.map((f) => fetchViaRss2Json(f)),
  ]
  const results = await Promise.allSettled(jobs)
  const merged = []
  let okCount = 0
  for (const r of results) {
    if (r.status === 'fulfilled') {
      merged.push(...r.value)
      okCount++
    } else {
      console.error('fetch failed:', r.reason?.message ?? r.reason)
    }
  }
  if (okCount === 0) {
    console.error('全ての情報源の取得に失敗。ファイルは変更しません')
    process.exit(1)
  }

  const now = Date.now()
  const fresh = merged.filter((it) => now - it.time <= MAX_AGE_MS)
  fresh.sort((a, b) => b.time - a.time)
  const seenTitles = new Set()
  const ordered = fresh.filter((it) => {
    if (seenTitles.has(it.title)) return false
    seenTitles.add(it.title)
    return true
  })

  const meta = `ニュース ${fmtJstMDHM(now)}`
  let data
  if (ordered.length === 0) {
    data = {
      meta,
      h1: '新しいニュースはありません',
      h2: '',
      h3: '',
      h4: '',
      leadTitle: '新しいニュースはありません',
      leadBody: '',
      e2: '',
      e3: '',
    }
  } else {
    // 筆頭は本文付きの最新記事 (無ければ最新記事そのもの)
    const lead = ordered.find((it) => it.desc) ?? ordered[0]
    const rest = ordered.filter((it) => it !== lead)
    const card = ordered.slice(0, 4)
    data = {
      meta,
      h1: fitText(card[0]?.title ?? '', CARD_MAX_UNITS),
      h2: fitText(card[1]?.title ?? '', CARD_MAX_UNITS),
      h3: fitText(card[2]?.title ?? '', CARD_MAX_UNITS),
      h4: fitText(card[3]?.title ?? '', CARD_MAX_UNITS),
      leadTitle: fitText(lead.title, EXPANDED_MAX_UNITS),
      leadBody: fitText(lead.desc ?? '', EXPANDED_MAX_UNITS),
      e2: fitText(rest[0]?.title ?? '', EXPANDED_MAX_UNITS),
      e3: fitText(rest[1]?.title ?? '', EXPANDED_MAX_UNITS),
    }
  }

  // 1コンテナ 512 UTF-8 バイト制限の自己チェック
  for (const [k, v] of Object.entries(data)) {
    const bytes = Buffer.byteLength(v, 'utf8')
    if (bytes > 512) throw new Error(`field ${k} exceeds 512 bytes (${bytes})`)
  }

  writeFileSync(outPath, JSON.stringify(data, null, 2) + '\n', 'utf8')
  console.log(
    `wrote ${outPath}: sources ok=${okCount}/${jobs.length}, merged=${merged.length}, fresh=${ordered.length}`,
  )
  console.log(JSON.stringify(data, null, 2))
}

await main()
