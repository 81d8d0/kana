import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
let failWrites = false;
globalThis.localStorage = {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => { if (failWrites) throw new Error('QuotaExceededError'); store.set(k, String(v)); },
    removeItem: (k) => store.delete(k)
};
await import('../kana-core.js');
const { ImeInput, PhrasePool, DEFAULT_POOL, ALL_KEYS_GROUPS, buildKeySetText } = globalThis;

// 入力欄の代わり。complete は「文字数が揃ったら完了」という最小の判定
function setup(t, target) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const input = Object.assign(new EventTarget(), { value: '', selectionStart: 0 });
    const targetChars = Array.from(target);
    let completed = 0;
    const ime = ImeInput.bind(input, () => {
        const chars = Array.from(input.value);
        if (ime.confirmComplete(chars.length >= targetChars.length, targetChars, chars)) completed++;
    });
    const fire = (type, value) => {
        if (type === 'compositionstart') input.selectionStart = input.value.length;
        if (value !== undefined) input.value = value;
        input.dispatchEvent(new Event(type));
    };
    return { ime, fire, tick: (ms) => t.mock.timers.tick(ms), completed: () => completed };
}

test('ImeInput: 変換中でなければ、揃った時点で完了する', (t) => {
    const s = setup(t, 'さくら');
    s.fire('input', 'さく');
    assert.equal(s.completed(), 0);
    s.fire('input', 'さくら');
    assert.equal(s.completed(), 1);
    s.tick(1000);
    assert.equal(s.completed(), 1, '二重に完了しない');
});

test('ImeInput: 変換中は 500ms 入力が止まってから完了し、入力が続けば待ち直す', (t) => {
    const s = setup(t, 'さくら');
    s.fire('compositionstart');
    s.fire('input', 'さくら');
    s.tick(400);
    s.fire('input', 'さくろ');
    s.tick(400);
    assert.equal(s.completed(), 0);
    s.tick(100);
    assert.equal(s.completed(), 1);
    assert.equal(s.ime.isComposing(), false);
});

test('ImeInput: 字数が足りなくなれば待機を取り消し、確定すればすぐ完了する', (t) => {
    const s = setup(t, 'さくら');
    s.fire('compositionstart');
    s.fire('input', 'さくら');
    s.fire('input', 'さく');
    s.tick(1000);
    assert.equal(s.completed(), 0);
    s.fire('input', 'さくら');
    s.fire('compositionend');
    assert.equal(s.completed(), 1);
    s.tick(1000);
    assert.equal(s.completed(), 1);
});

test('ImeInput: 漢字への変換待ちの間は、いくら止まっても完了しない', (t) => {
    const s = setup(t, 'は東京');
    s.fire('input', 'は');
    s.fire('compositionstart');
    s.fire('compositionupdate', 'はとうきょう');
    s.tick(5000);
    assert.equal(s.completed(), 0);
    s.fire('compositionend', 'は東京');
    assert.equal(s.completed(), 1);
});

test('ImeInput: reset で前の練習の待機と変換状態を捨てる', (t) => {
    const s = setup(t, 'さくら');
    s.fire('compositionstart');
    s.fire('input', 'さくら');
    s.ime.reset();
    s.tick(1000);
    assert.equal(s.completed(), 0);
    assert.equal(s.ime.isComposing(), false);
});

test('PhrasePool: 保存・初期値への復帰・保存失敗', () => {
    const KEY = 'kana_practice_custom_pool';
    assert.deepEqual(PhrasePool.get(), DEFAULT_POOL);
    assert.equal(PhrasePool.pick().length, 6);
    assert.equal(new Set(PhrasePool.pick()).size, 6);

    assert.equal(PhrasePool.set(['ねこ', 'いぬ']), true);
    assert.equal(store.get(KEY), '["ねこ","いぬ"]');
    assert.deepEqual(PhrasePool.pick().sort(), ['いぬ', 'ねこ'].sort());

    failWrites = true;
    assert.equal(PhrasePool.set(['とり']), false);
    failWrites = false;
    assert.deepEqual(PhrasePool.get(), ['とり']);
    assert.equal(store.get(KEY), '["ねこ","いぬ"]');

    assert.equal(PhrasePool.set(DEFAULT_POOL.slice()), true);
    assert.equal(store.has(KEY), false);
});

test('buildKeySetText: 組の文字を過不足なく並べ替える', () => {
    const sorted = (s) => Array.from(s).sort().join('');
    ALL_KEYS_GROUPS.forEach((group, i) => assert.equal(sorted(buildKeySetText(i)), sorted(group.replace(/\s+/g, ''))));
});
