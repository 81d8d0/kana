import test from 'node:test';
import assert from 'node:assert/strict';
import { createStaticServer, launchHeadlessChrome } from './test-helper.mjs';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function withPage(port, page, fn) {
    const server = await createStaticServer(port);
    let client;
    try {
        client = await launchHeadlessChrome(server.url, page);
        await sleep(600);
        const q = client.evaluate;
        const click = (id) => q(`document.getElementById('${id}').click()`);
        await fn({
            q, click,
            reload: async () => { await client.send('Page.reload'); await sleep(900); },
            ime: (text) => client.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }),
            insert: (text) => client.send('Input.insertText', { text }),
            type: (text) => q(`(() => { const i = document.getElementById('kana-input'); i.value += ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`),
            paste: async (text, openId) => {
                await click(openId); await sleep(250);
                await q(`document.getElementById('paste-textarea').value = ${JSON.stringify(text)}`);
                await click('save-paste-btn'); await sleep(700);
            },
            display: (id) => q(`getComputedStyle(document.getElementById('${id}')).display`)
        });
    } finally {
        await client?.close();
        await server.close();
    }
}

test('E2E 標準モード: 漢字は変換確定まで完了せず、かなは打ち終わってから完了する', () =>
    withPage(8212, '/index.html', async ({ q, paste, ime, insert, display }) => {
        const readOnly = () => q(`document.getElementById('kana-input').readOnly`);
        await paste('わたしは東京', 'paste-btn');
        await insert('わたしは');
        for (const t of ['と', 'とう', 'とうき', 'とうきょ', 'とうきょう']) { await ime(t); await sleep(150); }
        await sleep(800);
        assert.equal(await readOnly(), false, '変換前に完了してはいけない');
        await ime('東京');
        await insert('東京');
        await sleep(500);
        assert.equal(await readOnly(), true);
        assert.equal(await display('stats-message'), 'none', 'ミス 0 で完了する');

        // かなだけなら、確定しなくても入力が止まれば完了する（フリック入力向け）
        await q(`document.getElementById('cancel-save-btn').click()`);
        await sleep(250);
        await paste('さくら', 'paste-btn');
        for (const t of ['さ', 'さく', 'さくら']) { await ime(t); await sleep(100); }
        await sleep(900);
        assert.equal(await readOnly(), true);
        assert.match(await q(`document.getElementById('save-cpm-text').textContent`), /^\d+ 文字数\/分$/);
    }));

test('E2E 標準モード: フォーカス・完了直後の切り替え・モーダル・保存', () =>
    withPage(8213, '/index.html', async ({ q, click, reload, paste, type, display }) => {
        // ウィンドウ復帰直後にモーダルを開いてもフォーカスを奪わない
        await q(`window.dispatchEvent(new Event('focus'))`);
        await click('paste-btn');
        await sleep(450);
        assert.equal(await q('document.activeElement.id'), 'paste-textarea');

        // 閉じてすぐ開き直しても表示されたまま
        await click('cancel-paste-btn'); await sleep(60);
        await click('paste-btn'); await sleep(350);
        assert.equal(await display('paste-modal'), 'flex');

        // 変換中の Esc では閉じず、通常の Esc では閉じる
        const esc = (isComposing) => q(`document.getElementById('paste-textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: ${isComposing}, bubbles: true }))`);
        await esc(true); await sleep(250);
        assert.equal(await display('paste-modal'), 'flex');
        await esc(false); await sleep(250);
        assert.equal(await display('paste-modal'), 'none');

        // 完了直後にシャッフルしても新しい練習は入力できる
        await paste('あいうえお', 'paste-btn');
        await type('あいうえお');
        await click('reset-btn');
        await sleep(500);
        assert.equal(await q(`document.getElementById('kana-input').readOnly`), false);
        assert.equal(await display('save-modal'), 'none');

        // 0.5 秒未満で終わる短文でも速度が出る。保存失敗は成功と表示しない
        await paste('はい', 'paste-btn');
        await type('は'); await sleep(200); await type('い'); await sleep(500);
        const cpm = await q(`document.getElementById('save-cpm-text').textContent`);
        assert.match(cpm, /^\d+ 文字数\/分$/);
        assert.ok(parseInt(cpm, 10) > 100 && parseInt(cpm, 10) <= 600, cpm);
        await q(`window._set = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('quota'); }`);
        await click('confirm-save-btn');
        assert.equal(await q(`document.getElementById('custom-alert').textContent`), '保存できませんでした。');
        await q(`Storage.prototype.setItem = window._set`);
        await click('confirm-save-btn');
        assert.equal(await q(`JSON.parse(localStorage.kana_practice_records).length`), 1);

        // リセット → キャンセルでは消えず、リセット → 保存で初期値に戻る
        await q(`localStorage.setItem('kana_practice_custom_pool', JSON.stringify(['じぶんのぶん']))`);
        await reload();
        await click('edit-btn'); await click('reset-edit-btn'); await click('cancel-edit-btn'); await sleep(250);
        assert.equal(await q(`localStorage.getItem('kana_practice_custom_pool')`), '["じぶんのぶん"]');
        await click('edit-btn');
        assert.equal(await q(`document.getElementById('edit-textarea').value`), 'じぶんのぶん');
        await click('reset-edit-btn'); await click('save-edit-btn'); await sleep(250);
        assert.equal(await q(`localStorage.getItem('kana_practice_custom_pool')`), null);
    }));

test('E2E LINE モード: 切り替え・📊・リセット・漢字', () =>
    withPage(8214, '/line.html', async ({ q, click, reload, paste, type, ime, insert }) => {
        const bubbles = () => q(`document.querySelectorAll('.chat-row.left .chat-bubble').length`);
        const disabled = () => q(`document.getElementById('kana-input').disabled`);
        const labels = () => q(`[...document.querySelectorAll('.quick-reply-btn')].map(b => b.textContent).join()`);
        const press = (label) => q(`[...document.querySelectorAll('.quick-reply-btn')].find(b => b.textContent === '${label}').click()`);

        // 次の会話へ移る 400ms の間にシャッフル
        await type(await q(`document.querySelector('.chat-row.left .chat-bubble').textContent`));
        await click('menu-shuffle'); await sleep(700);
        assert.equal(await bubbles(), 1);

        // 最後の会話の完了直後にシャッフル
        await paste('あいう', 'menu-paste');
        await type('あいう');
        await click('menu-shuffle'); await sleep(800);
        assert.equal(await bubbles(), 1);
        assert.equal(await disabled(), false);

        // 📊 を見たあとも次の操作を選べる
        await paste('あいう', 'menu-paste');
        await type('あ'); await sleep(150); await type('いう'); await sleep(800);
        await press('保存');
        assert.match(await q(`JSON.parse(localStorage.kana_practice_records)[0].cpm`), /^💬 \d+ 文字数\/分$/);
        await press('📊'); await sleep(250);
        await click('close-history-btn'); await sleep(250);
        assert.equal(await labels(), 'もう一度,シャッフル,📊');
        await press('もう一度'); await sleep(200);
        assert.equal(await labels(), '');
        assert.equal(await disabled(), false);

        // 漢字は変換確定まで次へ進まない
        await q(`localStorage.setItem('kana_practice_custom_pool', JSON.stringify(['東京']))`);
        await reload();
        await q(`document.getElementById('kana-input').focus()`);
        for (const t of ['とう', 'とうきょう']) { await ime(t); await sleep(100); }
        await sleep(800);
        assert.equal(await disabled(), false);
        await insert('東京'); await sleep(800);
        assert.equal(await disabled(), true);

        // リセット → キャンセルでは消えない
        await click('menu-phrase'); await click('reset-edit-btn'); await click('cancel-edit-btn');
        assert.equal(await q(`localStorage.getItem('kana_practice_custom_pool')`), '["東京"]');
    }));
