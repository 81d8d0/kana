import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

// sw.js の CORE_ASSETS の内容が変わったのに CACHE_VERSION を上げ忘れると、
// 利用者の端末に古いキャッシュが残り続ける。その上げ忘れをここで検出する。
//
// 資産を変更して CACHE_VERSION を上げたら、記録を更新する：
//   UPDATE_ASSET_HASH=1 node --test tests/10_cache_version.test.mjs

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECORD_PATH = path.join(ROOT_DIR, 'tests', 'asset-hash.json');

function readSw() {
    const sw = fs.readFileSync(path.join(ROOT_DIR, 'sw.js'), 'utf8');
    const version = sw.match(/const CACHE_VERSION = '([^']+)';/)?.[1];
    const list = sw.match(/const CORE_ASSETS = \[([\s\S]*?)\];/)?.[1];
    assert.ok(version, 'sw.js に CACHE_VERSION が見つからない');
    assert.ok(list, 'sw.js に CORE_ASSETS が見つからない');
    const assets = [...list.matchAll(/'([^']+)'/g)].map(m => m[1]);
    return { version, assets };
}

function hashAssets(assets) {
    const h = crypto.createHash('sha256');
    for (const asset of assets) {
        if (asset === './') continue; // index.html と同じ内容
        const file = path.join(ROOT_DIR, asset);
        assert.ok(fs.existsSync(file), `CORE_ASSETS の ${asset} が存在しない`);
        h.update(asset + '\0');
        h.update(fs.readFileSync(file));
        h.update('\0');
    }
    return h.digest('hex');
}

// '26.12.09' のような数字区切りの版番号を比較する
function compareVersion(a, b) {
    const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d !== 0) return d;
    }
    return 0;
}

test('sw.js: CORE_ASSETS を変更したら CACHE_VERSION を上げている', () => {
    const { version, assets } = readSw();
    const hash = hashAssets(assets);

    if (process.env.UPDATE_ASSET_HASH === '1') {
        fs.writeFileSync(RECORD_PATH, JSON.stringify({ cacheVersion: version, hash }, null, 2) + '\n');
        return;
    }

    const record = JSON.parse(fs.readFileSync(RECORD_PATH, 'utf8'));
    const updateHint = 'UPDATE_ASSET_HASH=1 node --test tests/10_cache_version.test.mjs で記録を更新してください。';

    if (hash === record.hash) {
        assert.equal(version, record.cacheVersion,
            `資産は変わっていないのに CACHE_VERSION が ${record.cacheVersion} → ${version} に変わっている。` + updateHint);
        return;
    }

    assert.notEqual(version, record.cacheVersion,
        `CORE_ASSETS の内容が変わったのに CACHE_VERSION が ${version} のまま。sw.js の CACHE_VERSION を上げてから、` + updateHint);
    assert.ok(compareVersion(version, record.cacheVersion) > 0,
        `CACHE_VERSION が ${record.cacheVersion} → ${version} と下がっている。`);
    assert.fail(`CACHE_VERSION は ${version} に上がったが、記録がまだ古い。` + updateHint);
});

// kana-core.js をキャッシュ優先で返す古い sw.js（26.12.10 以前）が残る端末でも、
// 更新後の初回から HTML と同じ版の kana-core.js を読ませるための番号
test('HTML の kana-core.js?v= が CACHE_VERSION と一致する', () => {
    const { version } = readSw();
    for (const page of ['index.html', 'line.html']) {
        const html = fs.readFileSync(path.join(ROOT_DIR, page), 'utf8');
        assert.equal(html.match(/<script src="kana-core\.js\?v=([^"]+)">/)?.[1], version, page);
    }
});
