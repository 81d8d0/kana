import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';

const store = new Map();
let failWrites = false;
globalThis.localStorage = {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => { if (failWrites) throw new Error('QuotaExceededError'); store.set(k, String(v)); },
    removeItem: (k) => store.delete(k)
};
await import('../kana-core.js');
const { TypingChecker, HistoryStore, SafeStorage, sanitizePracticeText, calcAccuracy, validatePhrasePool } = globalThis;
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('sanitizePracticeText: 分解形の濁点を合成し、見えない文字を除く', () => {
    assert.equal(sanitizePracticeText('か\u3099っこう'), 'がっこう');
    assert.equal(sanitizePracticeText('は\u309Aん'), 'ぱん');
    assert.equal(sanitizePracticeText('あ\u200Bい\u2060う'), 'あいう');
    assert.deepEqual(validatePhrasePool('か\u3099\n\u200B\n').phrases, ['が']);
    store.set('pool', JSON.stringify(['か\u3099', 5]));
    assert.deepEqual(SafeStorage.loadPool('pool', ['x']), ['が']);
});

test('長音・波ダッシュは表記ゆれを同じ文字として扱う', () => {
    for (const target of ['コ-ヒ-', 'コーヒー', 'コ－ヒｰ']) {
        const r = new TypingChecker(target).check('コーヒー');
        assert.equal(r.cumulativeMistakes, 0, target);
        assert.ok(r.isComplete);
    }
    assert.equal(new TypingChecker('ね〜').check('ね～').cumulativeMistakes, 0);
    assert.equal(new TypingChecker('ね〜').check('ねー').cumulativeMistakes, 1);
});

test('calcAccuracy: ミスがあれば 100% にならない', () => {
    assert.equal(calcAccuracy(300, 1), 99);
    assert.equal(calcAccuracy(300, 0), 100);
    assert.equal(calcAccuracy(3, 1), 67);
    assert.equal(calcAccuracy(2, 5), 0);
    assert.equal(calcAccuracy(0, 0), 100);
});

test('isAwaitingConversion: 漢字の位置に読みが残る間だけ true', () => {
    const f = (t, i, s = 0) => TypingChecker.isAwaitingConversion(Array.from(t), Array.from(i), s);
    assert.equal(f('東京', 'とう'), true);
    assert.equal(f('東京', '東京'), false);
    assert.equal(f('東京', '東教'), false);
    assert.equal(f('学校へ行く', '学校へいく', 2), true);
    assert.equal(f('東京です', 'とうです', 2), false, '変換範囲より前は対象外');
    assert.equal(f('とうきょう', 'とうきよう'), false);
});

test('HistoryStore: 書き込み失敗を呼び出し側へ伝える', () => {
    store.clear();
    failWrites = true;
    try {
        assert.equal(HistoryStore.save('100 文字数/分'), false);
        assert.throws(() => HistoryStore.importFromJson(JSON.stringify([{ date: '2026/01/01 10:00', cpm: '1' }])),
            { code: 'STORAGE_FAILED' });
    } finally { failWrites = false; }
    assert.equal(HistoryStore.save('100 文字数/分'), true);
});

test('HistoryStore: 解析できない日付は末尾になり、他の並びを崩さない', () => {
    store.clear();
    const dates = ['2026/01/01 10:00', '???', '2026/03/01 10:00', 'xx', '2026/02/01 10:00'];
    const out = HistoryStore.importFromJson(JSON.stringify(dates.map(date => ({ date, cpm: '1' }))));
    assert.deepEqual(out.map(r => r.date), ['2026/03/01 10:00', '2026/02/01 10:00', '2026/01/01 10:00', '???', 'xx']);
});

function loadSw(fetchImpl, cached) {
    const handlers = {}, puts = [], fetches = [];
    const cache = { match: async () => cached, put: async (req) => { puts.push(req.url); } };
    const context = {
        URL, Promise, console,
        caches: { open: async () => cache, match: async () => cached },
        fetch: (req, init) => { fetches.push(init); return fetchImpl(req); },
        self: { addEventListener: (n, h) => { handlers[n] = h; }, location: { origin: 'https://example.test' } }
    };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT_DIR, 'sw.js'), 'utf8'), context);
    const request = async (url) => {
        let result;
        handlers.fetch({ request: { method: 'GET', url, headers: { get: () => '*/*' } }, respondWith: (p) => { result = p; } });
        const res = await result;
        await new Promise(r => setImmediate(r));
        return res;
    };
    return { request, puts, fetches };
}

test('sw.js: kana-core.js はネットワーク優先、オフライン時はキャッシュ', async () => {
    const url = 'https://example.test/kana/kana-core.js';
    const fresh = { ok: true, clone() { return this; } }, old = { old: true };
    const online = loadSw(async () => fresh, old);
    assert.equal(await online.request(url), fresh);
    assert.equal(online.fetches[0].cache, 'no-cache');
    assert.deepEqual(online.puts, [url]);
    const offline = loadSw(async () => { throw new Error('offline'); }, old);
    assert.equal(await offline.request(url), old);
});

test('sw.js: フォントのエラー応答・不透明応答はキャッシュしない', async () => {
    const url = 'https://fonts.googleapis.com/css2?family=x';
    for (const [ok, count] of [[false, 0], [true, 1]]) {
        const sw = loadSw(async () => ({ ok, clone() { return this; } }), undefined);
        await sw.request(url);
        assert.equal(sw.puts.length, count);
    }
});
