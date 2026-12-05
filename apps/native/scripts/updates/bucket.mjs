// Minimal S3 client (AWS Signature V4, path-style) for the update bucket:
// Cloudflare R2 or any S3-compatible store. No dependencies. Used by
// publish.mjs (put, exists, get, list) and cleanup.mjs (listDetailed with
// object sizes, delete).
//
// Environment:
//   R2_UPDATES_ACCOUNT_ID         Cloudflare account id (endpoint https://<id>.r2.cloudflarestorage.com)
//   R2_UPDATES_ENDPOINT           instead of the account id: any S3 endpoint (tests: a local MinIO)
//   R2_UPDATES_BUCKET             bucket name
//   R2_UPDATES_ACCESS_KEY_ID      S3 credentials (an R2 API token scoped to the bucket)
//   R2_UPDATES_SECRET_ACCESS_KEY
//   R2_UPDATES_REGION             signing region; default `auto` (R2). Other S3 stores may need theirs
//
// Every request, including reading its response body, has a timeout (60 s plus
// time for the upload at 100 kB/s) and is retried with backoff on network
// errors, timeouts and 5xx/429 (all operations used here are idempotent).

import { createHash, createHmac } from 'node:crypto'

const BASE_TIMEOUT_MS = 60_000
const UPLOAD_BYTES_PER_MS = 100  // 100 kB/s: a slow link still gets enough time
const ATTEMPTS = 4
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const sha256hex = (data) => createHash('sha256').update(data).digest('hex')
const hmac = (key, data) => createHmac('sha256', key).update(data).digest()
// RFC 3986 encoding per path segment, as SigV4 wants it.
const encodeKey = (key) => key.split('/').map(s => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/')
// XML entities; &amp; last, so "&amp;lt;" stays "&lt;".
const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

export function bucketFromEnv(env = process.env) {
  const need = (name) => {
    const v = (env[name] ?? '').trim()
    if (!v) throw new Error(`${name} is not set`)
    return v
  }
  const endpoint = (env.R2_UPDATES_ENDPOINT ?? '').trim() || `https://${need('R2_UPDATES_ACCOUNT_ID')}.r2.cloudflarestorage.com`
  return createBucket({
    endpoint,
    bucket: need('R2_UPDATES_BUCKET'),
    accessKeyId: need('R2_UPDATES_ACCESS_KEY_ID'),
    secretAccessKey: need('R2_UPDATES_SECRET_ACCESS_KEY'),
    region: (env.R2_UPDATES_REGION ?? '').trim() || 'auto',
  })
}

export function createBucket({ endpoint, bucket, accessKeyId, secretAccessKey, region = 'auto' }) {
  const base = new URL(endpoint.replace(/\/+$/, ''))

  /** One signed request, body read completely: { status, ok, body: Buffer }. */
  async function requestOnce(method, key, { query = {}, body, headers = {} } = {}) {
    const payload = body ?? Buffer.alloc(0)
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '')
    const day = amzDate.slice(0, 8)
    const path = `${base.pathname === '/' ? '' : base.pathname}/${bucket}${key ? `/${encodeKey(key)}` : ''}`
    const qs = Object.keys(query).sort().map(k => `${encodeURIComponent(k)}=${encodeURIComponent(query[k])}`).join('&')
    const all = {
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)])),
      host: base.host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': sha256hex(payload),
    }
    const names = Object.keys(all).sort()
    const canonical = [method, path, qs, ...names.map(n => `${n}:${all[n].trim()}`), '', names.join(';'), all['x-amz-content-sha256']].join('\n')
    const scope = `${day}/${region}/s3/aws4_request`
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n')
    const kSigning = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), 's3'), 'aws4_request')
    all.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${createHmac('sha256', kSigning).update(toSign).digest('hex')}`
    delete all.host
    const signal = AbortSignal.timeout(Math.ceil(BASE_TIMEOUT_MS + payload.length / UPLOAD_BYTES_PER_MS))
    const res = await fetch(`${base.origin}${path}${qs ? `?${qs}` : ''}`, { method, headers: all, body: body ?? undefined, signal })
    return { status: res.status, ok: res.ok, body: Buffer.from(await res.arrayBuffer()) }
  }

  // Signed again for every attempt (the signature carries the time).
  async function request(method, key, opts = {}) {
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await requestOnce(method, key, opts)
        if ((res.status >= 500 || res.status === 429) && attempt < ATTEMPTS) {
          await sleep(1000 * 2 ** (attempt - 1))
          continue
        }
        return res
      } catch (e) {
        if (attempt >= ATTEMPTS) throw new Error(`${method} ${key || '(bucket)'}: ${e.message}`)
        await sleep(1000 * 2 ** (attempt - 1))
      }
    }
  }

  const fail = (res, what) => { throw new Error(`${what}: HTTP ${res.status} ${res.body.toString('utf8').slice(0, 300)}`) }

  const api = {
    name: bucket,
    async put(key, data, { contentType, cacheControl } = {}) {
      const res = await request('PUT', key, {
        body: Buffer.isBuffer(data) ? data : Buffer.from(data),
        headers: { ...(contentType ? { 'content-type': contentType } : {}), ...(cacheControl ? { 'cache-control': cacheControl } : {}) },
      })
      if (!res.ok) fail(res, `PUT ${key}`)
    },
    async exists(key) {
      const res = await request('HEAD', key)
      if (res.status === 404) return false
      if (!res.ok) fail(res, `HEAD ${key}`)
      return true
    },
    /** Object body as a Buffer, or null when it does not exist. */
    async get(key) {
      const res = await request('GET', key)
      if (res.status === 404) return null
      if (!res.ok) fail(res, `GET ${key}`)
      return res.body
    },
    /** All keys under a prefix, sorted. */
    async list(prefix) {
      return (await api.listDetailed(prefix)).map(o => o.key)
    },
    /** All objects under a prefix with their size in bytes, sorted by key. */
    async listDetailed(prefix) {
      const objects = []
      let token
      do {
        const res = await request('GET', '', { query: { 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) } })
        if (!res.ok) fail(res, `LIST ${prefix}`)
        const xml = res.body.toString('utf8')
        for (const c of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = c[1].match(/<Key>([^<]*)<\/Key>/)?.[1]
          if (!key) throw new Error(`LIST ${prefix}: an entry without a key`)
          objects.push({ key: unescapeXml(key), size: Number(c[1].match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0) })
        }
        token = undefined
        if (/<IsTruncated>true<\/IsTruncated>/.test(xml)) {
          token = xml.match(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/)?.[1]
          // A partial list would make callers pick the wrong newest entry.
          if (!token) throw new Error(`LIST ${prefix}: truncated listing without a continuation token`)
          token = unescapeXml(token)
        }
      } while (token)
      return objects.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))
    },
    async delete(key) {
      const res = await request('DELETE', key)
      if (!res.ok && res.status !== 404) fail(res, `DELETE ${key}`)
    },
  }
  return api
}
