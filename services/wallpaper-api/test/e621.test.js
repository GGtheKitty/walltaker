import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createE621Service } from '../src/e621.js';
import { buildSearch } from '../src/e621-policy.js';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures/e621.json', import.meta.url)));
const policy = { blacklist: '', theme: '', min_score: 0, can_show_videos: false, is_kink_aligned: false, kinks: [] };
const post = (id, ext = 'jpg', url = `https://static1.e621.net/data/test/${id}.${ext}`) =>
  ({ id, files: { meta: { ext, md5: 'test', size: 1000, has_sample: true },
    original: { width: 1200, height: 900, url },
    preview: { width: 256, height: 192, jpg: `https://static1.e621.net/data/preview/${id}.jpg`, webp: `https://static1.e621.net/data/preview/${id}.webp` },
    sample: { width: 850, height: 638, jpg: `https://static1.e621.net/data/sample/${id}.jpg`, webp: null } },
    tags: { general: ['forest'], species: ['canine'], artist: ['example_artist'] }, rating: 's', description: 'A wallpaper' });

function store() {
  return {
    data: new Map(), writes: [], pauses: [], slots: 0,
    async get(key) { return this.data.get(key) ?? null; },
    async set(key, value, ttl) { this.writes.push({ key, value, ttl }); this.data.set(key, value); },
    async takeSlot() { this.slots++; return 0; },
    async pause(wait) { this.pauses.push(wait); },
  };
}

test('Node query construction matches the actual Rails builder across all contract fixtures', () => {
  for (const fixture of fixtures) assert.deepEqual(buildSearch(fixture.input), fixture.expected);
});

test('malformed policies, pagination and limits are rejected before upstream requests', () => {
  for (const input of [null, [], { tags: [] }, { limit: 151 }, { limit: 0 }, { after: '1&tags=bad' },
    { before: '0' }, { policy: {} }, { policy: { ...policy, can_show_videos: 'false' } },
    { policy: { ...policy, min_score: -1 } }, { policy: { ...policy, kinks: [null] } }]) {
    assert.throws(() => buildSearch(input), { status: 422 });
  }
});

test('requests use fixed endpoints, encoded queries, configured identity, and no credentials or redirects', async () => {
  let sent;
  const service = createE621Service({ store: store(), userAgent: 'Walltaker-test', fetchImpl: async (url, options) => {
    sent = { url, options }; return Response.json([post(1)]);
  } });
  await service.search({ tags: 'fox &page=evil', after: '123', limit: 15, policy });
  const url = new URL(sent.url);
  assert.equal(url.origin, 'https://e621.net'); assert.equal(url.pathname, '/posts.json');
  assert.equal(url.searchParams.has('v1'), false); assert.equal(url.searchParams.get('mode'), 'extended');
  assert.equal(url.searchParams.get('page'), 'b123');
  assert.match(url.searchParams.get('tags'), /&page=evil/);
  assert.deepEqual(sent.options.headers, { 'user-agent': 'Walltaker-test', accept: 'application/json' });
  assert.equal(sent.options.redirect, 'error'); assert.ok(sent.options.signal);
});

test('extended search and direct-post responses preserve media, tag categories and metadata for all consumers', async () => {
  const upstream = { ...post(123), stats: { score: { total: 42 } }, flags: { deleted: false } };
  const service = createE621Service({ store: store(), userAgent: 'test', fetchImpl: async url =>
    Response.json(new URL(url).pathname === '/posts.json' ? [upstream] : upstream) });
  const searched = (await service.search({ tags: 'forest', policy }))[0];
  const selected = await service.select({ post_id: 123, policy });
  const direct = (await service.post({ post_id: 123 })).post;
  for (const result of [searched, selected, direct]) {
    assert.equal(result.file.url, upstream.files.original.url);
    assert.equal(result.file.ext, 'jpg'); assert.equal(result.file.width, 1200);
    assert.equal(result.preview.url, upstream.files.preview.jpg);
    assert.equal(result.sample.url, upstream.files.sample.jpg);
    assert.deepEqual(result.tags, upstream.tags);
    assert.equal(result.description, 'A wallpaper'); assert.equal(result.rating, 's');
    assert.deepEqual(result.stats, upstream.stats); assert.deepEqual(result.flags, upstream.flags);
  }
});

test('WebP-only previews work and hidden media remains unavailable for selection and chat', async () => {
  const webp = post(123); webp.files.preview.jpg = null; webp.files.sample.jpg = null;
  webp.files.sample.webp = 'https://static1.e621.net/data/sample/123.webp';
  const hidden = post(456, 'jpg', null);
  hidden.files.preview = { jpg: null, webp: null }; hidden.files.sample = { jpg: null, webp: null };
  const service = createE621Service({ store: store(), userAgent: 'test', fetchImpl: async url =>
    Response.json(new URL(url).pathname === '/posts.json' ? [webp, hidden] : hidden) });
  const results = await service.search({ tags: 'forest', policy });
  assert.equal(results[0].preview.url, webp.files.preview.webp);
  assert.equal(results[0].sample.url, webp.files.sample.webp);
  assert.equal(results[1].file.url, null); assert.equal(results[1].preview.url, null); assert.equal(results[1].sample.url, null);
  assert.equal(await service.select({ post_id: 456, policy }), null);
  assert.equal((await service.post({ post_id: 456 })).post.file.url, null);
});

test('new response caches cannot reuse legacy positive or negative cache entries', async () => {
  const cache = store(), query = buildSearch({ tags: 'forest', policy });
  const oldKey = value => 'e621:v1:' + createHash('sha256').update(JSON.stringify(value)).digest('hex');
  cache.data.set(oldKey(['search', query.tags, query.page, query.limit, query.videos]), []);
  cache.data.set(oldKey(['post', '123']), { post: null });
  let calls = 0;
  const service = createE621Service({ store: cache, userAgent: 'test', fetchImpl: async url => {
    calls++; return Response.json(new URL(url).pathname === '/posts.json' ? [post(123)] : post(123));
  } });
  assert.equal((await service.search({ tags: 'forest', policy }))[0].id, 123);
  assert.equal((await service.post({ post_id: 123 })).post.id, 123);
  assert.equal(calls, 2); assert.ok(cache.writes.every(row => row.key.startsWith('e621:v2:')));
});

test('legacy wrappers, flat basic tags and malformed extended media fail without caching results', async () => {
  const missingOriginal = post(123); delete missingOriginal.files.original;
  const malformedPreview = post(123); malformedPreview.files.preview.jpg = {};
  const malformedTags = post(123); malformedTags.tags.general = [null];
  for (const body of [{ posts: [post(123)] }, [{ id: 123, file: { ext: 'jpg', url: 'legacy' } }],
    [{ ...post(123), tags: ['forest'] }], [missingOriginal], [malformedPreview], [malformedTags]]) {
    const cache = store();
    const service = createE621Service({ store: cache, userAgent: 'test', fetchImpl: async () => Response.json(body) });
    await assert.rejects(service.search({ tags: 'forest', policy }), { status: 503 });
    assert.equal(cache.writes.length, 0);
  }
  for (const body of [{ post: post(123) }, post(456)]) {
    const cache = store();
    const service = createE621Service({ store: cache, userAgent: 'test', fetchImpl: async () => Response.json(body) });
    await assert.rejects(service.post({ post_id: 123 }), { status: 503 });
    assert.equal(cache.writes.length, 0);
  }
});

test('image-only links stay filtered on cache hits and cannot share caches with video-enabled searches', async () => {
  const cache = store(); let calls = 0;
  const service = createE621Service({ store: cache, userAgent: 'test', fetchImpl: async () => {
    calls++; return Response.json([post(1), post(2, 'mp4'), post(3, 'gif'), post(4, 'webp')]);
  } });
  for (let i = 0; i < 2; i++) assert.deepEqual((await service.search({ tags: 'fox', policy })).map((p) => p.id), [1, 4]);
  assert.equal(calls, 1);
  assert.deepEqual((await service.search({ tags: 'fox', policy: { ...policy, can_show_videos: true } })).map((p) => p.id), [1, 2, 3, 4]);
  assert.equal(calls, 2);
  assert.equal(cache.writes[0].ttl, 2700);
  assert.deepEqual(cache.writes[0].value.map((p) => p.id), [1, 4]);
});

test('random, empty and paginated searches have appropriate cache lifetimes and separate keys', async () => {
  const cache = store(); let calls = 0;
  const service = createE621Service({ store: cache, userAgent: 'test', fetchImpl: async () => {
    calls++; return Response.json(calls === 2 ? [] : [post(1)]);
  } });
  await service.search({ tags: 'order:random', policy });
  await service.search({ tags: 'empty', policy });
  await service.search({ tags: 'empty', policy });
  await service.search({ tags: 'order:random', after: '100', policy });
  assert.equal(calls, 3); assert.deepEqual(cache.writes.map((row) => row.ttl), [60, 60, 60]);
  assert.equal(new Set(cache.writes.map((row) => row.key)).size, 3);
});

test('concurrent identical requests share one upstream request', async () => {
  const cache = store(); let calls = 0;
  const service = createE621Service({ store: cache, userAgent: 'test', fetchImpl: async () => {
    calls++; return Response.json([post(1)]);
  } });
  const results = await Promise.all(Array.from({ length: 10 }, () => service.search({ tags: 'fox', policy })));
  assert.equal(calls, 1); assert.equal(cache.slots, 1); assert.equal(results.length, 10);
});

test('post selection reapplies the full policy and refuses mismatched IDs and unavailable media', async () => {
  const urls = [];
  const service = createE621Service({ store: store(), userAgent: 'test', fetchImpl: async (url) => {
    urls.push(new URL(url)); return Response.json([post(123), post(456, 'jpg', null), post(789, 'mp4')]);
  } });
  assert.equal((await service.select({ post_id: 123, policy: { ...policy, theme: 'forest', blacklist: 'gore', min_score: 50 } })).id, 123);
  assert.match(urls[0].searchParams.get('tags'), /id:123 -flash forest -gore score:>50 -animated/);
  assert.equal(urls[0].searchParams.get('limit'), '1');
  assert.equal(await service.select({ post_id: 456, policy }), null);
  assert.equal(await service.select({ post_id: 789, policy }), null);
  assert.equal(await service.select({ post_id: 999, policy }), null);
  await assert.rejects(service.select({ post_id: '123 order:random', policy }), { status: 422 });
});

test('post metadata is cached in Node and missing IDs use a short negative cache', async () => {
  const cache = store(); const urls = [];
  const service = createE621Service({ store: cache, userAgent: 'test', fetchImpl: async (url) => {
    urls.push(url); return url.includes('/404.json') ? new Response(null, { status: 404 }) : Response.json(post(123));
  } });
  for (let i = 0; i < 2; i++) assert.equal((await service.post({ post_id: 123 })).post.id, 123);
  for (let i = 0; i < 2; i++) assert.deepEqual(await service.post({ post_id: 404 }), { post: null });
  assert.deepEqual(urls, ['https://e621.net/posts/123.json?mode=extended', 'https://e621.net/posts/404.json?mode=extended']);
  assert.deepEqual(cache.writes.map((row) => row.ttl), [2700, 60]);
});

test('shared request gate waits without exceeding the queue deadline', async () => {
  let time = 1000; let calls = 0;
  const waits = [400, 300, 0, 9000]; const cache = store();
  cache.takeSlot = async () => waits.shift();
  const service = createE621Service({ store: cache, userAgent: 'test', now: () => time, sleep: async (wait) => { time += wait; },
    fetchImpl: async () => { calls++; return Response.json([]); } });
  await service.search({ tags: 'a' }); assert.equal(time, 1700); assert.equal(calls, 1);
  await assert.rejects(service.search({ tags: 'b' }), { status: 503 }); assert.equal(calls, 1);
});

test('upstream throttling pauses other consumers, does not retry, and is not cached as an empty result', async () => {
  const cache = store(); let calls = 0;
  const service = createE621Service({ store: cache, userAgent: 'test', fetchImpl: async () => {
    calls++; return calls === 1 ? new Response(null, { status: 429, headers: { 'retry-after': '2' } }) : Response.json([post(1)]);
  } });
  await assert.rejects(service.search({ tags: 'fox' }), { status: 503 });
  assert.equal(calls, 1); assert.deepEqual(cache.pauses, [2000]); assert.equal(cache.data.size, 0);
  assert.equal((await service.search({ tags: 'fox' }))[0].id, 1);
});

test('malformed, oversized, redirected and failed upstream responses fail without unsafe results', async () => {
  for (const [response, maxBytes] of [[() => new Response('not JSON'), 1024], [() => Response.json({ error: 'bad' }), 1024],
    [() => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }), 1024],
    [() => new Response('too big for four bytes'), 4], [() => { throw new Error('private network detail'); }, 1024]]) {
    const cache = store();
    const service = createE621Service({ store: cache, userAgent: 'test', maxBytes, fetchImpl: async () => response() });
    await assert.rejects(service.search({ tags: 'fox' }), { status: 503, message: 'e621 search temporarily unavailable.' });
    assert.equal(cache.writes.length, 0);
  }
});

test('Redis failures fail closed and never bypass the shared request gate', async () => {
  const cache = store(); cache.takeSlot = async () => { throw new Error('Redis down'); };
  const service = createE621Service({ store: cache, userAgent: 'test', fetchImpl: async () => assert.fail('Gate bypassed') });
  await assert.rejects(service.search({ tags: 'fox' }), { status: 503 });
});
