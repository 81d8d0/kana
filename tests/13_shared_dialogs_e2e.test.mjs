import test from 'node:test';
import assert from 'node:assert/strict';
import { createStaticServer, launchHeadlessChrome } from './test-helper.mjs';

// 貼り付け・フレーズ集・全キーのダイアログは標準モードと LINE 風モードで共用。
// 同じ手順を両ページで実行し、挙動がずれないことを確認する。

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const POOL_KEY = 'kana_practice_custom_pool';
const PASTE_KEY = 'kana_practice_last_paste';

const PAGES = [
    {
        name: '標準モード', path: '/index.html', port: 8215,
        open: { paste: 'paste-btn', edit: 'edit-btn', allKeys: 'all-keys-btn', shuffle: 'reset-btn' },
        article: `[...document.querySelectorAll('.char-target')].map(e => e.textContent).join('')`,
        alertFollowsTextarea: true
    },
    {
        name: 'LINE 風モード', path: '/line.html', port: 8216,
        open: { paste: 'menu-paste', edit: 'menu-phrase', allKeys: 'menu-allkeys', shuffle: 'menu-shuffle' },
        article: `document.querySelector('.chat-row.left .chat-bubble').textContent`,
        alertFollowsTextarea: false
    }
];

for (const page of PAGES) {
    test(`E2E ${page.name}: 貼り付け・フレーズ集・全キー`, async () => {
        const server = await createStaticServer(page.port);
        let client;
        try {
            client = await launchHeadlessChrome(server.url, page.path);
            await sleep(600);
            const q = client.evaluate;
            const click = (id) => q(`document.getElementById('${id}').click()`);
            const display = (id) => q(`getComputedStyle(document.getElementById('${id}')).display`);
            const setValue = (id, v) => q(`void (document.getElementById('${id}').value = ${JSON.stringify(v)})`);
            const value = (id) => q(`document.getElementById('${id}').value`);
            const alertText = () => q(`document.getElementById('custom-alert').textContent`);
            const alertPlaced = () => q(`document.getElementById('custom-alert').style.top !== ''`);
            const stored = (key) => q(`localStorage.getItem('${key}')`);
            const article = () => q(page.article);
            const activeId = () => q('document.activeElement.id');

            // --- 貼り付け ---
            if (page.path === '/line.html') await click('hamburger-btn');
            await click(page.open.paste);
            assert.equal(await activeId(), 'paste-textarea');
            if (page.path === '/line.html') assert.equal(await display('hamburger-menu'), 'none', '項目を選ぶとメニューは閉じる');

            await setValue('paste-textarea', 'さくら\nさく ら');
            await click('save-paste-btn'); await sleep(450);
            assert.equal(await display('paste-modal'), 'none');
            assert.equal(await activeId(), 'kana-input');
            assert.equal(await stored(PASTE_KEY), 'さくら\nさく ら', '入力した原文のまま覚える');
            assert.equal(await article(), page.path === '/line.html' ? 'さ' : 'さくらさくら');

            // 始められない内容では、閉じず、前回の貼り付けも上書きしない
            await click(page.open.paste);
            assert.equal(await value('paste-textarea'), 'さくら\nさく ら');
            await setValue('paste-textarea', 'あ'.repeat(1501));
            await click('save-paste-btn');
            assert.equal(await alertText(), '1,500文字以内の文章を入力してください。');
            assert.equal(await alertPlaced(), page.alertFollowsTextarea);
            await setValue('paste-textarea', ' \n ');
            await click('save-paste-btn');
            assert.equal(await alertText(), 'テキストが入力されていません。');
            assert.equal(await alertPlaced(), false);
            await sleep(250);
            assert.equal(await display('paste-modal'), 'flex');
            assert.equal(await stored(PASTE_KEY), 'さくら\nさく ら');

            await click('clear-paste-btn');
            assert.equal(await alertText(), 'クリアしました。');
            assert.equal(await alertPlaced(), page.alertFollowsTextarea);
            assert.equal(await value('paste-textarea'), '');
            assert.equal(await stored(PASTE_KEY), null);

            // ちょうど上限なら始められる
            await setValue('paste-textarea', 'あ'.repeat(1500));
            await click('save-paste-btn'); await sleep(300);
            assert.equal(await display('paste-modal'), 'none');

            // --- フレーズ集 ---
            await click(page.open.edit);
            assert.equal(await activeId(), 'edit-textarea');
            assert.equal(await value('edit-textarea'), await q(`DEFAULT_POOL.join('\\n')`));
            await setValue('edit-textarea', ' \n');
            await click('save-edit-btn');
            assert.equal(await alertText(), 'フレーズ集は空にできません。');
            assert.equal(await alertPlaced(), page.alertFollowsTextarea);
            await sleep(250);
            assert.equal(await display('edit-modal'), 'flex');

            await setValue('edit-textarea', ' ねこ \n\n');
            await click('save-edit-btn'); await sleep(450);
            assert.equal(await display('edit-modal'), 'none');
            assert.equal(await activeId(), 'kana-input');
            assert.equal(await stored(POOL_KEY), '["ねこ"]');
            assert.equal(await article(), 'ねこ');

            // 保存できなくても、その場の練習には反映して知らせる
            await click(page.open.edit);
            await setValue('edit-textarea', 'いぬ');
            await q(`window._set = Storage.prototype.setItem; void (Storage.prototype.setItem = () => { throw new Error('quota'); })`);
            await click('save-edit-btn'); await sleep(250);
            await q(`void (Storage.prototype.setItem = window._set)`);
            assert.equal(await alertText(), '保存できませんでした。');
            assert.equal(await article(), 'いぬ');
            assert.equal(await stored(POOL_KEY), '["ねこ"]');
            await click(page.open.shuffle); await sleep(100);
            assert.equal(await article(), 'いぬ');

            await click(page.open.edit);
            await click('reset-edit-btn');
            assert.equal(await alertText(), '初期値に戻しました。保存すると反映されます。');
            await click('save-edit-btn'); await sleep(250);
            assert.equal(await stored(POOL_KEY), null);

            // --- 全キー ---
            const groups = ['hiragana', 'katakana', 'youon', 'gairai'];
            for (let i = 0; i < groups.length; i++) {
                await click(page.open.allKeys);
                assert.equal(await display('all-keys-modal'), 'flex');
                await click(`all-keys-${groups[i]}-btn`); await sleep(250);
                assert.equal(await display('all-keys-modal'), 'none');
                const sorted = (s) => Array.from(s).sort().join('');
                assert.equal(sorted(await article()), sorted(await q(`ALL_KEYS_GROUPS[${i}].replace(/\\s+/g, '')`)));
            }
            await click(page.open.allKeys); await click('cancel-all-keys-btn'); await sleep(250);
            assert.equal(await display('all-keys-modal'), 'none');

            // --- 確認ダイアログ（履歴の削除） ---
            await q(`void HistoryStore.save('100 文字数/分')`);
            if (page.path === '/line.html') await q(`(HistoryUI.render(), ModalManager.open(document.getElementById('history-modal')))`);
            else await click('history-btn');
            await click('clear-history-btn'); await sleep(200);
            assert.equal(await display('confirm-modal'), page.path === '/line.html' ? 'flex' : 'block');
            await click('confirm-modal-cancel-btn'); await sleep(250);
            assert.equal(await display('confirm-modal'), 'none');
            assert.equal(await q('HistoryStore.load().length'), 1);
            await click('clear-history-btn'); await click('confirm-modal-ok-btn'); await sleep(250);
            assert.equal(await q('HistoryStore.load().length'), 0);
            assert.match(await q(`document.getElementById('history-list').textContent`), /入力履歴はありません/);
            assert.equal(await display('history-modal'), 'flex', '確認だけが閉じる');
        } finally {
            await client?.close();
            await server.close();
        }
    });
}

test('E2E LINE 風モード: 6 つの会話・もう一度・吹き出しの構造', async () => {
    const server = await createStaticServer(8217);
    let client;
    try {
        client = await launchHeadlessChrome(server.url, '/line.html');
        await sleep(600);
        const q = client.evaluate;
        const click = (id) => q(`document.getElementById('${id}').click()`);
        const type = (text) => q(`(() => { const i = document.getElementById('kana-input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        const press = (label) => q(`[...document.querySelectorAll('.quick-reply-btn')].find(b => b.textContent === '${label}').click()`);
        // 時刻は変わるので伏せて構造だけを見る
        const chat = () => q(`[...document.querySelectorAll('.chat-row')].map(r =>
            [r.className, r.style.display, [...r.children].map(c => c.tagName + '.' + c.className + '(' + [...c.children].map(g => g.className + '=' + (g.className === 'chat-time' ? /^\\d\\d:\\d\\d$/.test(g.textContent) : g.innerText.replace(/\\n/g, '|'))).join(',') + ')').join('+')].join(' / '))`);

        await click('menu-paste');
        await q(`void (document.getElementById('paste-textarea').value = 'あいうえおかきくけこさしす')`);
        await click('save-paste-btn'); await sleep(250);

        const turns = ['あい', 'うえ', 'おか', 'きく', 'けこ', 'さしす'];
        const left = (t) => `chat-row left /  / IMG.chat-avatar()+DIV.chat-message-group(chat-bubble=${t},chat-time=true)`;
        const right = (t, d = 'flex') => `chat-row right / ${d} / DIV.chat-message-group(chat-time=true,chat-bubble=${t})`;
        assert.equal((await chat())[0], left('あい'));
        assert.match((await chat())[1], /^chat-row right \/ none \//);

        for (const [i, t] of turns.entries()) {
            // 3 つ目だけ 1 文字間違える
            await type(i === 2 ? 'おき' : t);
            await sleep(i < 5 ? 550 : 800);
        }
        const expected = turns.flatMap((t, i) => [left(t), right(i === 2 ? 'おき' : t)]);
        const done = await chat();
        assert.deepEqual(done.slice(0, 12), expected);
        assert.equal(done[12], left('練習完了！お疲れ様でした。'));
        assert.equal(done[13], left('ミス数：1 / 正解率：92%|入力履歴を保存しますか？'));

        await press('キャンセル');
        const after = await chat();
        assert.equal(after[14], right('キャンセル', ''));
        assert.equal(after[15], left('キャンセルしました！'));

        // もう一度：同じ 6 つを最初から。ミスも CPM も持ち越さない
        await press('もう一度'); await sleep(200);
        assert.equal((await chat()).length, 2);
        assert.equal(await q(`document.getElementById('cpm-display').style.display`), 'none');
        for (const [i, t] of turns.entries()) { await type(t); await sleep(i < 5 ? 550 : 800); }
        assert.equal((await chat())[13], left('入力履歴を保存しますか？'));
    } finally {
        await client?.close();
        await server.close();
    }
});
