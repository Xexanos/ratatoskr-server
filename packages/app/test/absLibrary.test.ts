import { afterEach, describe, expect, it, vi } from 'vitest'
import { AbsClient } from '../src/abs/client.js'
import { AbsAuthError, AbsNotFoundError, AbsUpstreamError } from '../src/abs/errors.js'
import { decodeCursor } from '../src/abs/cursor.js'
import { firstCall } from './helpers/mockCalls.js'
import { webpHeader } from './helpers/webp.js'

const BASE = 'http://abs.invalid'

// Route a stubbed fetch by URL substring. Each matcher returns the JSON body (status 200)
// or a bare status.
function stubRoutes(routes: { match: string; body?: unknown; status?: number }[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      // Longest matching path wins, so '/api/libraries/lib1/items' beats '/api/libraries'.
      const route = routes
        .filter((candidate) => url.includes(candidate.match))
        .sort((left, right) => right.match.length - left.match.length)[0]
      if (!route) return Promise.resolve(new Response(null, { status: 404 }))
      if (route.status && route.status !== 200) return Promise.resolve(new Response(null, { status: route.status }))
      return Promise.resolve(
        new Response(JSON.stringify(route.body), { status: 200, headers: { 'content-type': 'application/json' } }),
      )
    }),
  )
}

const absBook = (id: string, title: string, author: string, duration: number) => ({
  id,
  mediaType: 'book',
  media: {
    duration,
    coverPath: `/metadata/items/${id}/cover.jpg`,
    metadata: { title, authorName: author, narratorName: 'Nar', description: 'Desc' },
  },
})

const TWO_BOOK_LIBS = {
  match: '/api/libraries',
  body: {
    libraries: [
      { id: 'lib1', mediaType: 'book' },
      { id: 'podcasts', mediaType: 'podcast' }, // filtered out
      { id: 'lib3', mediaType: 'book' },
    ],
  },
}

// The user object's mediaProgress array is the per-list progress source (GET /api/me):
// li_1 started, li_2 finished; anything else has no listening history.
const ME_WITH_PROGRESS = {
  match: '/api/me',
  body: {
    mediaProgress: [
      { libraryItemId: 'li_1', currentTime: 123.5, isFinished: false },
      { libraryItemId: 'li_2', currentTime: 60, isFinished: true },
    ],
  },
}

describe('AbsClient library projection', () => {
  afterEach(() => vi.unstubAllGlobals())

  describe('browse (no query)', () => {
    it('projects items and pages within a library via the cursor', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        {
          match: '/api/libraries/lib1/items',
          body: { results: [absBook('li_1', 'Alpha', 'Author A', 3600), absBook('li_2', 'Beta', 'Author B', 60)], total: 5 },
        },
      ])
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: undefined, limit: 2, cursor: undefined })

      // The domain projection reports whether cover art EXISTS; the URL is minted at the edge from
      // the requesting major's mount prefix (api/contractMapping.ts and its own test).
      expect(page.books).toEqual([
        { id: 'li_1', title: 'Alpha', author: 'Author A', durationSeconds: 3600, hasCover: true },
        { id: 'li_2', title: 'Beta', author: 'Author B', durationSeconds: 60, hasCover: true },
      ])
      // 2 of 5 shown → more in this library.
      expect(decodeCursor(page.nextCursor ?? undefined)).toEqual({ libraryIndex: 0, page: 1 })
    })

    it('advances to the next book library at the end of the current one', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        { match: '/api/libraries/lib1/items', body: { results: [absBook('li_9', 'Zeta', 'Z', 10)], total: 3 } },
      ])
      // cursor at lib1 page 1, limit 2 -> (1+1)*2=4 >= total 3 -> last page -> advance to lib3.
      const cursor = Buffer.from(JSON.stringify({ libraryIndex: 0, page: 1 }), 'utf8').toString('base64url')
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: undefined, limit: 2, cursor })
      expect(decodeCursor(page.nextCursor ?? undefined)).toEqual({ libraryIndex: 1, page: 0 })
    })

    it('has no nextCursor at the end of the last library', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        { match: '/api/libraries/lib3/items', body: { results: [absBook('li_x', 'End', 'E', 5)], total: 1 } },
      ])
      const cursor = Buffer.from(JSON.stringify({ libraryIndex: 1, page: 0 }), 'utf8').toString('base64url')
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: undefined, limit: 2, cursor })
      expect(page.nextCursor).toBeNull()
    })

    it('keeps paging within a library when ABS omits total and the page is full', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        // No `total` field: a full page (== limit) must still yield a next cursor rather
        // than truncating the library to its first page.
        { match: '/api/libraries/lib1/items', body: { results: [absBook('li_1', 'Alpha', 'A', 1), absBook('li_2', 'Beta', 'B', 2)] } },
      ])
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: undefined, limit: 2, cursor: undefined })
      expect(decodeCursor(page.nextCursor ?? undefined)).toEqual({ libraryIndex: 0, page: 1 })
    })

    it('advances past a library when ABS omits total and the page is not full', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        { match: '/api/libraries/lib1/items', body: { results: [absBook('li_1', 'Alpha', 'A', 1)] } },
      ])
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: undefined, limit: 2, cursor: undefined })
      expect(decodeCursor(page.nextCursor ?? undefined)).toEqual({ libraryIndex: 1, page: 0 })
    })

    it('reports hasCover false when Audiobookshelf reports no cover for the item', async () => {
      const coverless = { id: 'li_nc', mediaType: 'book', media: { duration: 5, coverPath: null, metadata: { title: 'Bare' } } }
      stubRoutes([
        TWO_BOOK_LIBS,
        { match: '/api/libraries/lib1/items', body: { results: [coverless], total: 1 } },
      ])
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: undefined, limit: 2, cursor: undefined })
      expect(page.books[0]?.hasCover).toBe(false)
    })

    it('joins the user progress into the page: started and finished books carry it, unheard books do not', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        ME_WITH_PROGRESS,
        {
          match: '/api/libraries/lib1/items',
          body: {
            results: [absBook('li_1', 'Alpha', 'A', 3600), absBook('li_2', 'Beta', 'B', 60), absBook('li_3', 'Gamma', 'C', 10)],
            total: 3,
          },
        },
      ])
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: undefined, limit: 3, cursor: undefined })

      expect(page.books[0]?.progress).toEqual({ positionSeconds: 123.5, isFinished: false })
      expect(page.books[1]?.progress).toEqual({ positionSeconds: 60, isFinished: true })
      // The domain says "no listening history" with an explicit undefined; the contract's absent
      // field is the mapper's doing.
      expect(page.books[2]?.progress).toBeUndefined()
    })

    it('returns an empty page when the cursor points past the last library', async () => {
      stubRoutes([TWO_BOOK_LIBS])
      const cursor = Buffer.from(JSON.stringify({ libraryIndex: 5, page: 0 }), 'utf8').toString('base64url')
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: undefined, limit: 2, cursor })
      expect(page).toEqual({ books: [], nextCursor: null })
    })
  })

  describe('search (query set)', () => {
    it('merges book matches across libraries, capped at limit, with no cursor', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        { match: '/api/libraries/lib1/search', body: { book: [{ libraryItem: absBook('li_1', 'Match One', 'A', 10) }] } },
        { match: '/api/libraries/lib3/search', body: { book: [{ libraryItem: absBook('li_2', 'Match Two', 'B', 20) }] } },
      ])
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: 'match', limit: 50, cursor: undefined })
      expect(page.books.map((book) => book.id)).toEqual(['li_1', 'li_2'])
      expect(page.nextCursor).toBeNull()
    })

    it('joins the user progress into search results', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        ME_WITH_PROGRESS,
        { match: '/api/libraries/lib1/search', body: { book: [{ libraryItem: absBook('li_2', 'Match', 'B', 60) }] } },
        { match: '/api/libraries/lib3/search', body: { book: [{ libraryItem: absBook('li_9', 'Unheard', 'U', 20) }] } },
      ])
      const page = await new AbsClient(BASE).listItems('tok', { searchQuery: 'match', limit: 50, cursor: undefined })

      expect(page.books[0]?.progress).toEqual({ positionSeconds: 60, isFinished: true })
      expect(page.books[1]?.progress).toBeUndefined()
    })
  })

  describe('getItem', () => {
    it('combines item metadata with progress', async () => {
      stubRoutes([
        { match: '/api/items/li_1', body: absBook('li_1', 'Alpha', 'Author A', 3600) },
        { match: '/api/me/progress/li_1', body: { currentTime: 123.5, isFinished: false } },
      ])
      const item = await new AbsClient(BASE).getItem('tok', 'li_1')
      expect(item).toEqual({
        id: 'li_1',
        title: 'Alpha',
        author: 'Author A',
        durationSeconds: 3600,
        hasCover: true,
        description: 'Desc',
        narrator: 'Nar',
        progress: { positionSeconds: 123.5, isFinished: false },
      })
    })

    it('falls back gracefully when ABS metadata fields are missing', async () => {
      stubRoutes([
        { match: '/api/items/li_min', body: { id: 'li_min' } }, // no media/metadata at all
        { match: '/api/me/progress/li_min', status: 404 },
      ])
      const item = await new AbsClient(BASE).getItem('tok', 'li_min')
      expect(item).toEqual({
        id: 'li_min',
        title: '(unknown title)',
        durationSeconds: 0,
        hasCover: false, // no media at all implies no cover art either
        progress: { positionSeconds: 0, isFinished: false },
      })
      expect(item.author).toBeUndefined()
      expect(item.description).toBeUndefined()
      expect(item.narrator).toBeUndefined()
    })

    it('maps a missing item to AbsNotFoundError', async () => {
      stubRoutes([
        { match: '/api/items/ghost', status: 404 },
        { match: '/api/me/progress/ghost', status: 404 },
      ])
      await expect(new AbsClient(BASE).getItem('tok', 'ghost')).rejects.toBeInstanceOf(AbsNotFoundError)
    })
  })

  describe('getProgress', () => {
    it('defaults to zero / not finished when ABS has no progress (404)', async () => {
      stubRoutes([{ match: '/api/me/progress/li_new', status: 404 }])
      expect(await new AbsClient(BASE).getProgress('tok', 'li_new')).toEqual({ positionSeconds: 0, isFinished: false })
    })
  })

  describe('listInProgressItems', () => {
    it('projects the in-progress books via the same book shape, filtering non-books and honoring the limit', async () => {
      stubRoutes([
        {
          match: '/api/me/items-in-progress',
          body: {
            libraryItems: [
              absBook('li_1', 'Alpha', 'Author A', 3600),
              { id: 'pod_1', mediaType: 'podcast', media: { duration: 10, metadata: { title: 'Cast' } } }, // filtered
              absBook('li_2', 'Beta', 'Author B', 60),
            ],
          },
        },
      ])
      const books = await new AbsClient(BASE).listInProgressItems('tok', 25)

      // A bare list of books: the shelf's contract wrapper ({ items: [...] }) is added at the edge.
      expect(books).toEqual([
        { id: 'li_1', title: 'Alpha', author: 'Author A', durationSeconds: 3600, hasCover: true },
        { id: 'li_2', title: 'Beta', author: 'Author B', durationSeconds: 60, hasCover: true },
      ])
    })

    it('caps the shelf at the limit', async () => {
      stubRoutes([
        {
          match: '/api/me/items-in-progress',
          body: { libraryItems: [absBook('li_1', 'A', 'x', 1), absBook('li_2', 'B', 'y', 2), absBook('li_3', 'C', 'z', 3)] },
        },
      ])
      const books = await new AbsClient(BASE).listInProgressItems('tok', 2)
      expect(books.map((book) => book.id)).toEqual(['li_1', 'li_2'])
    })

    it('returns an empty shelf when ABS reports nothing in progress', async () => {
      stubRoutes([{ match: '/api/me/items-in-progress', body: {} }])
      expect(await new AbsClient(BASE).listInProgressItems('tok', 25)).toEqual([])
    })

    it('joins the user progress into the shelf', async () => {
      stubRoutes([
        ME_WITH_PROGRESS,
        { match: '/api/me/items-in-progress', body: { libraryItems: [absBook('li_1', 'Alpha', 'A', 3600)] } },
      ])
      const books = await new AbsClient(BASE).listInProgressItems('tok', 25)
      expect(books[0]?.progress).toEqual({ positionSeconds: 123.5, isFinished: false })
    })

    it('over-fetches a buffer upstream so book-filtering does not truncate below the caller limit', async () => {
      // ABS applies its limit before we filter to books, so the upstream request must ask for more
      // than the caller's small limit (here 100, the buffer) rather than 5.
      stubRoutes([{ match: '/api/me/items-in-progress', body: { libraryItems: [] } }])
      await new AbsClient(BASE).listInProgressItems('tok', 5)
      expect(firstCall(vi.mocked(fetch))[0]).toBe(`${BASE}/api/me/items-in-progress?limit=100`)
    })
  })

  describe('progress join upstream cost', () => {
    // Acceptance (issue #108): the join costs one GET /api/me per list request, never one call per item.
    const meCalls = () => vi.mocked(fetch).mock.calls.filter(([url]) => (url as string).endsWith('/api/me')).length

    it('browse fetches the progress map exactly once regardless of item count', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        ME_WITH_PROGRESS,
        {
          match: '/api/libraries/lib1/items',
          body: { results: [absBook('li_1', 'A', 'a', 1), absBook('li_2', 'B', 'b', 2), absBook('li_3', 'C', 'c', 3)], total: 3 },
        },
      ])
      await new AbsClient(BASE).listItems('tok', { searchQuery: undefined, limit: 3, cursor: undefined })
      expect(meCalls()).toBe(1)
    })

    it('search fetches the progress map exactly once regardless of item count', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        ME_WITH_PROGRESS,
        { match: '/api/libraries/lib1/search', body: { book: [{ libraryItem: absBook('li_1', 'A', 'a', 1) }] } },
        { match: '/api/libraries/lib3/search', body: { book: [{ libraryItem: absBook('li_2', 'B', 'b', 2) }] } },
      ])
      await new AbsClient(BASE).listItems('tok', { searchQuery: 'match', limit: 50, cursor: undefined })
      expect(meCalls()).toBe(1)
    })

    it('the shelf fetches the progress map exactly once regardless of item count', async () => {
      stubRoutes([
        ME_WITH_PROGRESS,
        { match: '/api/me/items-in-progress', body: { libraryItems: [absBook('li_1', 'A', 'a', 1), absBook('li_2', 'B', 'b', 2)] } },
      ])
      await new AbsClient(BASE).listInProgressItems('tok', 25)
      expect(meCalls()).toBe(1)
    })
  })

  describe('progress join degradation', () => {
    it('serves the list without progress and warns when the progress lookup fails', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        { match: '/api/me', status: 500 },
        { match: '/api/libraries/lib1/items', body: { results: [absBook('li_1', 'Alpha', 'A', 3600)], total: 1 } },
      ])
      const logger = { warn: vi.fn() }
      const page = await new AbsClient(BASE, undefined, undefined, logger).listItems('tok', {
        searchQuery: undefined,
        limit: 2,
        cursor: undefined,
      })

      expect(page.books.map((book) => book.id)).toEqual(['li_1'])
      expect(page.books[0]?.progress).toBeUndefined()
      expect(logger.warn).toHaveBeenCalledOnce()
    })

    it('serves search results without progress and warns when the progress lookup fails', async () => {
      stubRoutes([
        TWO_BOOK_LIBS,
        { match: '/api/me', status: 500 },
        { match: '/api/libraries/lib1/search', body: { book: [{ libraryItem: absBook('li_1', 'Match', 'A', 10) }] } },
        { match: '/api/libraries/lib3/search', body: { book: [] } },
      ])
      const logger = { warn: vi.fn() }
      const page = await new AbsClient(BASE, undefined, undefined, logger).listItems('tok', {
        searchQuery: 'match',
        limit: 50,
        cursor: undefined,
      })

      expect(page.books.map((book) => book.id)).toEqual(['li_1'])
      expect(page.books[0]?.progress).toBeUndefined()
      expect(logger.warn).toHaveBeenCalledOnce()
    })

    it('serves the shelf without progress and warns when the progress lookup fails', async () => {
      stubRoutes([
        { match: '/api/me', status: 500 },
        { match: '/api/me/items-in-progress', body: { libraryItems: [absBook('li_1', 'Alpha', 'A', 3600)] } },
      ])
      const logger = { warn: vi.fn() }
      const books = await new AbsClient(BASE, undefined, undefined, logger).listInProgressItems('tok', 25)

      expect(books.map((book) => book.id)).toEqual(['li_1'])
      expect(books[0]?.progress).toBeUndefined()
      expect(logger.warn).toHaveBeenCalledOnce()
    })
  })

  describe('getItemCover', () => {
    // The cover response is binary, not JSON, so it needs its own fetch stub (stubRoutes serves JSON).
    function stubCover(response: Response) {
      const fetchMock = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(response))
      vi.stubGlobal('fetch', fetchMock)
      return fetchMock
    }

    it('returns the bytes and content type, ignoring upstream cache headers, forwarding the token', async () => {
      const bytes = Uint8Array.from([1, 2, 3, 4])
      // Even if ABS ever sent cache headers on this path (today it does not), they are
      // deliberately not part of the CoverImage — the proxy owns its own contract.
      const fetchMock = stubCover(
        new Response(bytes, {
          status: 200,
          headers: {
            'content-type': 'image/png',
            'cache-control': 'private, max-age=3600',
            etag: '"abc"',
            'last-modified': 'Wed, 21 Oct 2026 07:28:00 GMT',
          },
        }),
      )
      const cover = await new AbsClient(BASE).getItemCover('tok', 'li_1', undefined)

      expect(cover.contentType).toBe('image/png')
      expect(cover.body).toBeInstanceOf(Buffer)
      expect(Uint8Array.from(cover.body)).toEqual(bytes)
      expect(cover).not.toHaveProperty('cacheHeaders')
      const init = firstCall(fetchMock)[1] as RequestInit
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok')
    })

    it('asks for no scaling when no height is given and falls back to image/jpeg', async () => {
      const fetchMock = stubCover(new Response(Uint8Array.from([9]), { status: 200 }))
      const cover = await new AbsClient(BASE).getItemCover('tok', 'li_1', undefined)

      expect(firstCall(fetchMock)[0]).toBe(`${BASE}/api/items/li_1/cover`)
      expect(cover.contentType).toBe('image/jpeg')
    })

    // Answers like ABS's scaler: the requested width, and the height that follows from the artwork.
    function stubScaler(original: { width: number; height: number }) {
      const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
        const width = Number(new URL(url).searchParams.get('width'))
        const height = Math.round((width * original.height) / original.width)
        return Promise.resolve(new Response(new Uint8Array(webpHeader({ width, height })), { status: 200 }))
      })
      vi.stubGlobal('fetch', fetchMock)
      return fetchMock
    }

    it.each([
      { shape: 'square', original: { width: 1200, height: 1200 }, widths: [256] },
      // A pixel short at the first attempt, and the width worked out from that is the same again.
      { shape: 'almost square', original: { width: 500, height: 499 }, widths: [256] },
      { shape: 'portrait', original: { width: 800, height: 1200 }, widths: [256, 170] },
      { shape: 'landscape', original: { width: 1200, height: 600 }, widths: [256, 510] },
    ])('asks for the width that makes a $shape cover as tall as requested', async ({ original, widths }) => {
      const fetchMock = stubScaler(original)
      const cover = await new AbsClient(BASE).getItemCover('tok', 'li_1', 256)

      // Never ABS's own `height`, which distorts.
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(
        widths.map((width) => `${BASE}/api/items/li_1/cover?width=${width}&format=webp`),
      )
      expect(cover.body.readUInt16LE(26)).toBe(widths.at(-1))
    })

    it('maps a scaled cover it cannot read to AbsUpstreamError', async () => {
      stubCover(new Response(null, { status: 204 }))
      await expect(new AbsClient(BASE).getItemCover('tok', 'li_1', 256)).rejects.toBeInstanceOf(AbsUpstreamError)
    })

    it('maps a missing cover to AbsNotFoundError', async () => {
      stubCover(new Response(null, { status: 404 }))
      await expect(new AbsClient(BASE).getItemCover('tok', 'ghost', undefined)).rejects.toBeInstanceOf(AbsNotFoundError)
    })

    it('maps a rejected token to AbsAuthError', async () => {
      stubCover(new Response(null, { status: 401 }))
      await expect(new AbsClient(BASE).getItemCover('tok', 'li_1', undefined)).rejects.toBeInstanceOf(AbsAuthError)
    })

    it('maps any other upstream status to AbsUpstreamError', async () => {
      stubCover(new Response(null, { status: 500 }))
      await expect(new AbsClient(BASE).getItemCover('tok', 'li_1', undefined)).rejects.toBeInstanceOf(AbsUpstreamError)
    })
  })
})
