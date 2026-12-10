import test from 'node:test';
import assert from 'node:assert/strict';
import '../kana-core.js';

const { KanaMatcher } = globalThis;

test('KanaMatcher: Basic Hiragana input matching', () => {
    assert.equal(KanaMatcher.classify('あ', 'あ'), 'correct');
    assert.equal(KanaMatcher.classify('か', 'か'), 'correct');
    assert.equal(KanaMatcher.classify('さ', 'さ'), 'correct');
    assert.equal(KanaMatcher.classify('ん', 'ん'), 'correct');
});

test('KanaMatcher: Katakana target with Hiragana input returns correct-kata', () => {
    assert.equal(KanaMatcher.classify('ア', 'あ'), 'correct-kata');
    assert.equal(KanaMatcher.classify('カ', 'か'), 'correct-kata');
    assert.equal(KanaMatcher.classify('サ', 'さ'), 'correct-kata');
    assert.equal(KanaMatcher.classify('ン', 'ん'), 'correct-kata');
});

test('KanaMatcher: Katakana target with Katakana input returns correct', () => {
    assert.equal(KanaMatcher.classify('ア', 'ア'), 'correct');
    assert.equal(KanaMatcher.classify('カ', 'カ'), 'correct');
    assert.equal(KanaMatcher.classify('サ', 'サ'), 'correct');
});

test('KanaMatcher: Prolonged sound mark (ー) variants', () => {
    assert.equal(KanaMatcher.classify('ー', 'ー'), 'correct');
    assert.equal(KanaMatcher.classify('ー', '-'), 'correct');
    assert.equal(KanaMatcher.classify('ー', '－'), 'correct');
    assert.equal(KanaMatcher.classify('ー', 'ｰ'), 'correct');
    
    // In katakana context with hiragana input
    assert.equal(KanaMatcher.classify('ー', 'ー', 'コ', 'こ'), 'correct-kata');
    assert.equal(KanaMatcher.classify('ー', 'ー', 'こ', 'こ'), 'correct');
});

test('KanaMatcher: Voiced and semi-voiced kana pending states', () => {
    // が <- か
    assert.equal(KanaMatcher.classify('が', 'か'), 'pending');
    // ぎ <- き
    assert.equal(KanaMatcher.classify('ぎ', 'き'), 'pending');
    // ば <- は
    assert.equal(KanaMatcher.classify('ば', 'は'), 'pending');
    // ぱ <- は, ば
    assert.equal(KanaMatcher.classify('ぱ', 'は'), 'pending');
    assert.equal(KanaMatcher.classify('ぱ', 'ば'), 'pending');
    // ゔ <- う
    assert.equal(KanaMatcher.classify('ゔ', 'う'), 'pending');
    // だ <- た, で <- て
    assert.equal(KanaMatcher.classify('だ', 'た'), 'pending');
    assert.equal(KanaMatcher.classify('で', 'て'), 'pending');
    // Katakana variants
    assert.equal(KanaMatcher.classify('ガ', 'カ'), 'pending');
    assert.equal(KanaMatcher.classify('デ', 'テ'), 'pending');
    assert.equal(KanaMatcher.classify('ポ', 'ホ'), 'pending');
});

test('stripEmojis: filters standard emojis, flag sequences, and composite emojis', () => {
    const { stripEmojis } = globalThis;
    assert.equal(stripEmojis('日本🇯🇵東京'), '日本東京');
    assert.equal(stripEmojis('アメリカ🇺🇸NY'), 'アメリカNY');
    assert.equal(stripEmojis('イギリス🏴󠁧󠁢󠁥󠁮󠁧󠁿ロンドン'), 'イギリスロンドン');
    assert.equal(stripEmojis('家族👨‍👩‍👧‍👦旅行✨'), '家族旅行');
});

test('KanaMatcher: Small kana (拗音・促音) pending states', () => {
    assert.equal(KanaMatcher.classify('ぁ', 'あ'), 'pending');
    assert.equal(KanaMatcher.classify('っ', 'つ'), 'pending');
    assert.equal(KanaMatcher.classify('ゃ', 'や'), 'pending');
    assert.equal(KanaMatcher.classify('ゅ', 'ゆ'), 'pending');
    assert.equal(KanaMatcher.classify('ょ', 'よ'), 'pending');
    assert.equal(KanaMatcher.classify('ゎ', 'わ'), 'pending');
});

test('KanaMatcher: Romaji input pending state for IME composition', () => {
    assert.equal(KanaMatcher.classify('あ', 'a'), 'pending');
    assert.equal(KanaMatcher.classify('か', 'k'), 'pending');
    assert.equal(KanaMatcher.classify('さ', 's'), 'pending');
});

test('KanaMatcher: Mistakes and invalid inputs return error', () => {
    assert.equal(KanaMatcher.classify('あ', 'い'), 'error');
    assert.equal(KanaMatcher.classify('か', 'さ'), 'error');
    assert.equal(KanaMatcher.classify('ん', 'ま'), 'error');
    assert.equal(KanaMatcher.classify('つ', 'っ'), 'error');
});

// ---- pendingMap invariants（窮舉所有條目，而非挑幾個例子） ----
const SMALL_HIRAGANA = 'ぁぃぅぇぉゃゅょっゎゕゖ';
const SMALL_TO_LARGE = { 'ゕ': 'か', 'ゖ': 'け' }; // 其餘小字的大字 = code + 1
const isHira = (ch) => /^[ぁ-ゖ]$/.test(ch);
const isKata = (ch) => /^[ァ-ヶ]$/.test(ch);
const toHiragana = (ch) => isKata(ch) ? String.fromCharCode(ch.charCodeAt(0) - 0x60) : ch;

test('pendingMap invariant: every value char shares the key script', () => {
    for (const [key, value] of Object.entries(KanaMatcher.pendingMap)) {
        const sameScript = isHira(key) ? isHira : isKata;
        for (const ch of value) assert.ok(sameScript(ch), `${key} → ${value}: '${ch}' is a different script`);
    }
});

test('pendingMap invariant: katakana entries mirror hiragana entries exactly', () => {
    const { pendingMap, toKatakana } = KanaMatcher;
    for (const [key, value] of Object.entries(pendingMap)) {
        if (!isHira(key)) continue;
        assert.equal(pendingMap[toKatakana(key)], toKatakana(value), `mirror of ${key}`);
    }
    const hiraCount = Object.keys(pendingMap).filter(isHira).length;
    assert.equal(Object.keys(pendingMap).length, hiraCount * 2, 'no katakana-only entries');
});

test('pendingMap invariant: values are the real intermediate forms of the key', () => {
    for (const [key, value] of Object.entries(KanaMatcher.pendingMap)) {
        const hKey = toHiragana(key);
        const decomposed = Array.from(hKey.normalize('NFD'));
        const expected = new Set();
        if (decomposed.length > 1) {
            // 濁音／半濁音：清音一定在內；半濁音另外允許從濁音切換（は→ば→ぱ）
            expected.add(decomposed[0]);
            if (decomposed[1] === '゚') expected.add((decomposed[0] + '゙').normalize('NFC'));
        } else {
            assert.ok(SMALL_HIRAGANA.includes(hKey), `${key} is neither voiced nor small kana`);
            expected.add(SMALL_TO_LARGE[hKey] || String.fromCharCode(hKey.charCodeAt(0) + 1));
        }
        const actual = new Set(Array.from(value).map(toHiragana));
        assert.deepEqual(actual, expected, `${key} → ${value}`);
    }
});

test('pendingMap coverage: every voiced/small kana used in practice data has an entry', () => {
    const corpus = [...globalThis.ALL_KEYS_GROUPS, ...globalThis.DEFAULT_POOL].join('');
    for (const ch of new Set(Array.from(corpus))) {
        if (!isHira(ch) && !isKata(ch)) continue;
        const needsPending = ch.normalize('NFD').length > 1 || SMALL_HIRAGANA.includes(toHiragana(ch));
        if (needsPending) assert.ok(KanaMatcher.pendingMap[ch], `missing pending entry for '${ch}'`);
    }
});

test('classify agrees with pendingMap for every entry (incl. hiragana typed toward katakana)', () => {
    for (const [key, value] of Object.entries(KanaMatcher.pendingMap)) {
        for (const ch of value) {
            assert.equal(KanaMatcher.classify(key, ch), 'pending', `${key} ← ${ch}`);
            if (isKata(key)) assert.equal(KanaMatcher.classify(key, toHiragana(ch)), 'pending', `${key} ← ${toHiragana(ch)}`);
        }
    }
});
