/**
 * KanaType Core Logic & Data Module
 * Shared between index.html, line.html, and automated test suites.
 */
(function (global) {
    'use strict';

    // Helper to get localStorage across browser and node test environments
    function getStorage() {
        if (typeof localStorage !== 'undefined') return localStorage;
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
        if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
        return null;
    }

    // 1. SafeStorage: resilient localStorage wrapper
    const SafeStorage = {
        get(key, fallback = null) {
            try {
                const s = getStorage();
                if (!s) return fallback;
                const v = s.getItem(key);
                return v === null ? fallback : v;
            } catch (err) {
                return fallback;
            }
        },
        set(key, value) {
            try {
                const s = getStorage();
                if (!s) return false;
                s.setItem(key, value);
                return true;
            } catch (err) {
                return false;
            }
        },
        remove(key) {
            try {
                const s = getStorage();
                if (!s) return false;
                s.removeItem(key);
                return true;
            } catch (err) {
                return false;
            }
        },
        loadPool(key, fallback = null) {
            try {
                const s = this.get(key);
                if (s) {
                    const parsed = JSON.parse(s);
                    if (Array.isArray(parsed)) {
                        // 旧バージョンで保存された未正規化のフレーズもここで揃える
                        const phrases = parsed.filter(p => typeof p === 'string').map(sanitizePracticeText).filter(p => p.length > 0);
                        if (phrases.length > 0) return phrases;
                    }
                }
            } catch (err) {}
            const defaultPool = fallback || (typeof DEFAULT_POOL !== 'undefined' ? DEFAULT_POOL : []);
            return Array.isArray(defaultPool) ? defaultPool.slice() : [];
        }
    };

    // 2. Utility functions
    function escapeHtml(str) {
        return String(str).replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[ch]);
    }

    function shuffle(arr) {
        const a = arr.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    }

    function retrySequence(fn, delays = [0, 50, 150, 300, 500]) {
        delays.forEach(d => setTimeout(fn, d));
    }

    function isTestableKana(ch) {
        return /[\u3040-\u309F\u30A0-\u30FFー\-－ｰ、。？！…〜（）]/.test(ch);
    }

    function afterNextPaint(fn, delay = 0) {
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    if (delay > 0) {
                        setTimeout(fn, delay);
                    } else {
                        fn();
                    }
                });
            });
        } else {
            setTimeout(fn, delay);
        }
    }

    const EMOJI_REGEX = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{E0020}-\u{E007F}\u200D\uFE0F\u{1F3FB}-\u{1F3FF}]/gu;
    function stripEmojis(str) {
        return String(str || '').replace(EMOJI_REGEX, '');
    }

    // 練習文の前処理：分解形の濁点（か＋U+3099）を合成し、絵文字と見えない文字を除く
    const INVISIBLE_REGEX = /[\u00AD\u200B-\u200F\u2060\uFEFF]/g;
    function sanitizePracticeText(str) {
        return stripEmojis(str).replace(INVISIBLE_REGEX, '').normalize('NFC');
    }

    // 正解率（%）。ミスがあるときは四捨五入で 100 にならないよう 99 を上限とする
    function calcAccuracy(totalCount, errorCount) {
        if (totalCount === 0) return 100;
        const acc = Math.max(0, Math.round(((totalCount - errorCount) / totalCount) * 100));
        return errorCount > 0 ? Math.min(99, acc) : acc;
    }

    const MAX_PRACTICE_CHARS = 1500;

    // フレーズ集の検証（index.html / line.html 共用）
    // 戻り値: { ok: true, phrases } または { ok: false, message }
    function validatePhrasePool(rawText) {
        const phrases = sanitizePracticeText(rawText).split(/\r?\n/).map(w => w.trim()).filter(w => w.length > 0);
        if (phrases.length === 0) return { ok: false, message: 'フレーズ集は空にできません。' };
        const lengths = phrases.map(w => Array.from(w).length);
        if (lengths.some(n => n > MAX_PRACTICE_CHARS)) {
            return { ok: false, message: '1,500文字以内の文章を入力してください。' };
        }
        if (lengths.reduce((a, b) => a + b, 0) > MAX_PRACTICE_CHARS) {
            return { ok: false, message: '合計1,500文字以内で入力してください。' };
        }
        return { ok: true, phrases };
    }

    function setAppHeight() {
        if (typeof document === 'undefined' || typeof window === 'undefined') return;
        document.documentElement.style.setProperty('--app-height', `${window.innerHeight}px`);
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('resize', setAppHeight);
        window.addEventListener('orientationchange', setAppHeight);
        if (typeof document !== 'undefined') {
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', setAppHeight);
            } else {
                setAppHeight();
            }
        }
    }

    // 3. KanaMatcher: Japanese flick input classification engine
    const KanaMatcher = (() => {
        const isKatakana = (ch) => /[\u30A0-\u30FF]/.test(ch);
        const isHiragana = (ch) => /[\u3040-\u309F]/.test(ch);
        // 貼り付けた文章では長音がハイフン類で書かれていることもあるため、目標側も同じ集合で扱う
        const isProlonged = (ch) => ch === 'ー' || ch === '-' || ch === '－' || ch === 'ｰ';
        // 波ダッシュ U+301C と全角チルダ U+FF5E は IME によって出力が異なる
        const isWaveDash = (ch) => ch === '〜' || ch === '～';

        // 平假名的「途中狀態」對照：key 的字可由 value 中任一字經濁點／半濁點／小書き變換而來
        // 片假名部分一律由平假名 +0x60 自動推導，不手寫，避免兩邊不一致或打錯（例：過去的 'デ':'て'）
        const HIRAGANA_PENDING = {
            'ぁ':'あ', 'ぃ':'い', 'ぅ':'う', 'ぇ':'え', 'ぉ':'お',
            'が':'か', 'ぎ':'き', 'ぐ':'く', 'げ':'け', 'ご':'こ',
            'ざ':'さ', 'じ':'し', 'ず':'す', 'ぜ':'せ', 'ぞ':'そ',
            'だ':'た', 'ぢ':'ち', 'づ':'つ', 'で':'て', 'ど':'と',
            'ば':'は', 'ぱ':'はば',
            'び':'ひ', 'ぴ':'ひび',
            'ぶ':'ふ', 'ぷ':'ふぶ',
            'べ':'へ', 'ぺ':'へべ',
            'ぼ':'ほ', 'ぽ':'ほぼ',
            'ゔ':'う',
            'ゃ':'や', 'ゅ':'ゆ', 'ょ':'よ', 'っ':'つ', 'ゎ':'わ',
            'ゕ':'か', 'ゖ':'け'
        };

        const toKatakana = (str) => Array.from(str).map((ch) => {
            const code = ch.charCodeAt(0);
            return (code >= 0x3041 && code <= 0x3096) ? String.fromCharCode(code + 0x60) : ch;
        }).join('');

        const pendingMap = Object.freeze(Object.entries(HIRAGANA_PENDING).reduce((map, [key, value]) => {
            map[key] = value;
            map[toKatakana(key)] = toKatakana(value);
            return map;
        }, {}));

        function classify(targetChar, inputChar, prevTargetChar, prevInputChar) {
            const targetIsKata = isKatakana(targetChar);
            if (targetChar === inputChar || (isProlonged(targetChar) && isProlonged(inputChar)) || (isWaveDash(targetChar) && isWaveDash(inputChar))) {
                if (isProlonged(targetChar) && prevTargetChar && isKatakana(prevTargetChar)) {
                    return prevInputChar && isHiragana(prevInputChar) ? 'correct-kata' : 'correct';
                }
                return 'correct';
            }
            if (targetIsKata) {
                const targetCode = targetChar.charCodeAt(0);
                const inputCode = inputChar.charCodeAt(0);
                if (targetCode >= 0x30A1 && targetCode <= 0x30F6 && inputCode >= 0x3041 && inputCode <= 0x3096 && targetCode === (inputCode + 0x60)) {
                    return 'correct-kata';
                }
            }

            if (pendingMap[targetChar]) {
                // 片假名目標允許以平假名輸入（correct-kata），中間狀態也比照轉成片假名再比對
                let candidate = inputChar;
                const inputCode = inputChar.charCodeAt(0);
                if (targetIsKata && inputCode >= 0x3041 && inputCode <= 0x3096) {
                    candidate = String.fromCharCode(inputCode + 0x60);
                }
                if (pendingMap[targetChar].includes(candidate)) {
                    return 'pending';
                }
            }

            if (/^[a-zA-Z]$/.test(inputChar)) {
                return 'pending';
            }

            return 'error';
        }

        return { classify, pendingMap, toKatakana };
    })();

    // 4. TypingChecker: Unified flick typing assessment & scoring engine
    class TypingChecker {
        constructor(target = '', options = {}) {
            this.reset(target, options);
        }

        reset(target = '', options = {}) {
            this.target = typeof target === 'string' ? target : (Array.isArray(target) ? target.join('') : '');
            this.targetChars = Array.from(this.target);
            this.mode = options.mode || this.mode || 'document';
            this.cumulativeMistakes = 0;
            this.lastStatusArray = [];
            this.lastInputLength = 0;
            this.totalTestableCount = this.targetChars.filter(isTestableKana).length;
        }

        check(input = '', options = {}) {
            const isComposing = !!options.isComposing;
            const inputChars = typeof input === 'string' ? Array.from(input) : (Array.isArray(input) ? input : []);
            const activeMode = options.mode || this.mode;

            const res = TypingChecker.evaluate({
                targetChars: this.targetChars,
                inputChars,
                lastStatusArray: this.lastStatusArray,
                lastInputLength: this.lastInputLength,
                cumulativeMistakes: this.cumulativeMistakes,
                isComposing,
                mode: activeMode
            });

            if (!isComposing) {
                this.cumulativeMistakes = res.cumulativeMistakes;
                this.lastStatusArray = res.lastStatusArray;
                this.lastInputLength = res.lastInputLength;
            }

            return res;
        }

        static isTestableKana(ch) {
            return isTestableKana(ch);
        }

        // 変換中の範囲に「漢字・英数字の位置へ読みが入ったまま」の文字があるか。
        // 読みは漢字より長いので、文字数だけで完了と判定すると変換前に終わってしまう。
        static isAwaitingConversion(targetChars, inputChars, compositionStart = 0) {
            const end = Math.min(targetChars.length, inputChars.length);
            for (let i = Math.max(0, compositionStart); i < end; i++) {
                const target = targetChars[i];
                if (isTestableKana(target) || !/[\p{L}\p{N}]/u.test(target)) continue;
                if (inputChars[i].normalize('NFKC') === target.normalize('NFKC')) continue;
                if (/[\u3040-\u30FFa-zA-Zａ-ｚＡ-Ｚ]/.test(inputChars[i])) return true;
            }
            return false;
        }

        static evaluate({
            targetChars = [],
            inputChars = [],
            lastStatusArray = [],
            lastInputLength = 0,
            cumulativeMistakes = 0,
            isComposing = false,
            mode = 'document'
        } = {}) {
            const tChars = Array.isArray(targetChars) ? targetChars : Array.from(String(targetChars || ''));
            const iChars = Array.isArray(inputChars) ? inputChars : Array.from(String(inputChars || ''));
            const totalTarget = tChars.length;
            const totalInput = iChars.length;

            const nextStatusArray = lastStatusArray.slice();
            let nextCumulativeMistakes = cumulativeMistakes;
            let nextInputLength = lastInputLength;

            const statuses = new Array(totalTarget);
            let hasError = false;
            let allCorrect = true;
            let hasPendingAtEnd = false;

            for (let i = 0; i < totalTarget; i++) {
                if (i >= totalInput) {
                    statuses[i] = undefined;
                    if (!isComposing) {
                        nextStatusArray[i] = undefined;
                    }
                    continue;
                }

                const targetChar = tChars[i];
                const inputChar = iChars[i];
                const isTestable = isTestableKana(targetChar);

                let status;
                if (!isTestable) {
                    status = 'correct';
                } else {
                    status = KanaMatcher.classify(
                        targetChar, inputChar,
                        tChars[i - 1], iChars[i - 1]
                    );

                    if (status === 'pending') {
                        if (i === totalInput - 1) {
                            hasPendingAtEnd = true;
                        } else {
                            status = 'error';
                        }
                    }
                }

                statuses[i] = status;

                if (status === 'error') {
                    if (isTestable) {
                        if (!isComposing && lastStatusArray[i] !== 'error') {
                            nextCumulativeMistakes++;
                        }
                    }
                    hasError = true;
                }

                if (status !== 'correct' && status !== 'correct-kata') {
                    allCorrect = false;
                }

                if (!isComposing) {
                    nextStatusArray[i] = status;
                }
            }

            if (totalInput > totalTarget) {
                hasError = true;
                if (!isComposing && totalInput > lastInputLength) {
                    nextCumulativeMistakes += (totalInput - Math.max(totalTarget, lastInputLength));
                }
            }

            if (!isComposing) {
                nextInputLength = totalInput;
            }

            const currentInputStr = iChars.join('');
            const targetStr = tChars.join('');
            let isComplete = false;

            if (mode === 'line') {
                // 超出長度直接完成；剛好等長時，最後一字仍在濁點／小字途中則不完成
                isComplete = totalInput > totalTarget || (totalInput === totalTarget && !hasPendingAtEnd);
            } else if (mode === 'classic') {
                if (currentInputStr === targetStr) {
                    isComplete = true;
                } else {
                    isComplete = allCorrect && totalInput === totalTarget;
                }
            } else {
                // 'document' mode
                if (currentInputStr === targetStr) {
                    isComplete = true;
                } else if (totalInput > totalTarget) {
                    isComplete = true;
                } else if (totalInput === totalTarget) {
                    isComplete = !hasPendingAtEnd;
                }
            }

            const totalTestableCount = tChars.filter(isTestableKana).length;

            return {
                statuses,
                hasError,
                allCorrect,
                hasPendingAtEnd,
                isComplete,
                cumulativeMistakes: nextCumulativeMistakes,
                lastStatusArray: nextStatusArray,
                lastInputLength: nextInputLength,
                totalTestableCount
            };
        }
    }

    // 5. ImeInput: 入力欄の変換状態の追跡と、変換を考慮した完了判定
    const ImeInput = (() => {
        // フリック入力では最後まで確定しない人もいるため、この時間入力が止まれば完了とみなす
        const SETTLE_DELAY_MS = 500;

        // onInput は入力・変換のたび、および変換中のまま入力が止まったときに呼ばれる
        function bind(inputEl, onInput) {
            let composing = false;
            let compositionStart = 0;
            let settleTimer = null;

            function clearSettleTimer() {
                clearTimeout(settleTimer);
                settleTimer = null;
            }

            inputEl.addEventListener('compositionstart', () => {
                composing = true;
                compositionStart = Array.from(inputEl.value.slice(0, inputEl.selectionStart ?? inputEl.value.length)).length;
            });
            inputEl.addEventListener('compositionupdate', () => onInput());
            inputEl.addEventListener('compositionend', () => {
                composing = false;
                onInput();
            });
            inputEl.addEventListener('input', () => onInput());

            // 判定結果 isComplete を受け取り、本当に完了してよいときだけ true を返す
            function confirmComplete(isComplete, targetChars, inputChars) {
                // 入力が続く間は待ち直す
                clearSettleTimer();
                if (!isComplete) return false;
                if (!composing) return true;
                // 漢字への変換待ちなら確定（compositionend）まで完了させない
                if (TypingChecker.isAwaitingConversion(targetChars, inputChars, compositionStart)) return false;
                settleTimer = setTimeout(() => {
                    settleTimer = null;
                    composing = false;
                    onInput();
                }, SETTLE_DELAY_MS);
                return false;
            }

            function reset() {
                composing = false;
                clearSettleTimer();
            }

            return { isComposing: () => composing, confirmComplete, reset };
        }

        return { bind };
    })();

    // 6. CpmTracker: Characters-Per-Minute calculator & timer
    const CpmTracker = (() => {
        let displayEl = null;
        const IDLE_THRESHOLD_MS = 3000;
        const TICK_INTERVAL_MS = 500;
        // これより短い計測は数値として意味がない（1 文字だけの文章など）
        const MIN_MEASURABLE_MS = 100;
        let totalActiveTimeMs = 0;
        let lastTickTime = 0;
        let lastKeystrokeTime = 0;
        let intervalId = null;
        let getInputLength = () => 0;
        let isReadOnly = () => true;

        function getEl() {
            if (!displayEl && typeof document !== 'undefined') {
                displayEl = document.getElementById('cpm-display');
            }
            return displayEl;
        }

        function configure({ getInputLength: g, isReadOnly: r, displayElement: d } = {}) {
            if (g) getInputLength = g;
            if (r) isReadOnly = r;
            if (d) displayEl = d;
        }

        function tick() {
            if (isReadOnly()) return;
            const now = Date.now();
            const delta = now - lastTickTime;
            lastTickTime = now;
            if (now - lastKeystrokeTime <= IDLE_THRESHOLD_MS) totalActiveTimeMs += delta;
            const el = getEl();
            if (totalActiveTimeMs > 0 && el) {
                const minutes = totalActiveTimeMs / 60000;
                el.textContent = Math.floor(getInputLength() / minutes) + ' 文字数/分';
            }
        }

        function onKeystroke(inputLength) {
            const el = getEl();
            const now = Date.now();
            if (!intervalId && inputLength > 0) {
                lastTickTime = now;
                lastKeystrokeTime = now;
                intervalId = setInterval(tick, TICK_INTERVAL_MS);
                if (el) el.style.display = 'block';
            }
            if (inputLength > 0) {
                lastKeystrokeTime = now;
            } else {
                reset();
            }
        }

        function clearTimer() {
            if (intervalId) {
                clearInterval(intervalId);
                intervalId = null;
            }
        }

        // 計測を終了し、最後の入力時点までの時間で最終値を確定する
        function stop() {
            if (!intervalId) return;
            clearTimer();
            totalActiveTimeMs = Math.max(0, totalActiveTimeMs + (lastKeystrokeTime - lastTickTime));
            lastTickTime = lastKeystrokeTime;
            const el = getEl();
            if (!el) return;
            el.textContent = totalActiveTimeMs >= MIN_MEASURABLE_MS
                ? Math.floor(getInputLength() / (totalActiveTimeMs / 60000)) + ' 文字数/分'
                : '— 文字数/分';
        }

        function reset() {
            totalActiveTimeMs = 0;
            lastTickTime = 0;
            lastKeystrokeTime = 0;
            clearTimer();
            const el = getEl();
            if (el) {
                el.textContent = ' 文字数/分';
                el.style.display = 'none';
            }
        }

        function getDisplayText() {
            const el = getEl();
            return el ? el.textContent : ' 文字数/分';
        }

        return {
            configure,
            onKeystroke,
            stop,
            reset,
            getDisplayText
        };
    })();

    // 7. Practice data pools
    const DEFAULT_POOL = [
        "わたしはきのうふるいパソコンでふゆのさくらをさつえいした",
        "ひこうきにのってみしらぬまちへむかいポストにれんらくする",
        "むずかしいしゅくだいをやっとおわらせてヨーロッパへいく",
        "よなかにあまいチョコレートやプリンをたべながらわらう",
        "ざっしやにほんごのれんしゅうもまいにちつづけています",
        "ぜったいにあきらめないでさいごまでプログラミングをがんばる",
        "るすばんのいぬがへやのなかでゴムのボールをおいかけている",
        "じてんしゃでやまをこえてピンクのうみのみえるばしょへいく",
        "きのうふったあめのおかげでくうきがとてもきれいでほっとした",
        "おなかがすいたのでしょくどうでぎょうざとラーメンをたのむ",
        "ろくじにおきてつめたいみずをコップいっぱいのんでからでかける",
        "わるいかぜをひいてしまいベッドできょうははやくねることにした",
        "あたらしいキーボードとマウスのセットはとてもうちやすい",
        "びじゅつかんでピカソのえをみてすばらしいデザインにかんどうした",
        "しんかんせんのきっぷをかってふゆのおんせんりょこうにいく",
        "どんなにむずかしいプロジェクトでもすこしずつかいけつできる"
    ];

    const ALL_KEYS_GROUPS = [
        "あ い う え お か き く け こ さ し す せ そ た ち つ て と な に ぬ ね の は ひ ふ へ ほ ま み む め も や ゆ よ ら り る れ ろ わ を ん 、 。 ？ ！ ア イ ウ エ オ カ キ ク ケ コ サ シ ス セ ソ タ チ ツ テ ト ナ ニ ヌ ネ ノ ハ ヒ フ ヘ ホ マ ミ ム メ モ ヤ ユ ヨ ラ リ ル レ ロ ワ ヲ ン",
        "が ぎ ぐ げ ご ざ じ ず ぜ ぞ だ ぢ づ で ど ば び ぶ べ ぼ ぱ ぴ ぷ ぺ ぽ ガ ギ グ ゲ ゴ ザ ジ ズ ゼ ゾ ダ ヂ ヅ デ ド バ ビ ブ ベ ボ パ ピ プ ペ ポ",
        "きゃ きゅ きょ しゃ しゅ しょ ちゃ ちゅ ちょ にゃ にゅ にょ ひゃ ひゅ ひょ みゃ みゅ みょ りゃ りゅ りょ ぎゃ ぎゅ ぎょ じゃ じゅ じょ びゃ びゅ びょ ぴゃ ぴゅ ぴょ かった まって やった わかった いって もっと ずっと きっと ちょっと やっぱり きっぷ しっぽ さっき あっち そっち どっち みっか よっか ざっし けっこう すっごい",
        "アー イー ウー エー オー カー キー クー ケー コー サー シー スー セー ソー ター チー ツー テー トー キャー キュー キョー シャー シュー ショー チャー チュー チョー ジャー ジュー ジョー"
    ];

    // 全キー練習の文：指定した組の文字を並べ替えてつなげる
    function buildKeySetText(groupIndex) {
        return shuffle(ALL_KEYS_GROUPS[groupIndex].split(/\s+/)).join('');
    }

    // 8. PhrasePool: 出題に使うフレーズ集（両ページ共通の保存先）
    const PhrasePool = (() => {
        const STORAGE_KEY = 'kana_practice_custom_pool';
        let phrases = null;

        function get() {
            if (!phrases) phrases = SafeStorage.loadPool(STORAGE_KEY, DEFAULT_POOL);
            return phrases;
        }

        // 保存できなかった場合は false を返す（その場の練習には反映される）
        function set(newPhrases) {
            phrases = newPhrases;
            if (newPhrases.join('\n') === DEFAULT_POOL.join('\n')) {
                SafeStorage.remove(STORAGE_KEY); // 初期値のままなら保存しない
                return true;
            }
            return SafeStorage.set(STORAGE_KEY, JSON.stringify(newPhrases));
        }

        // 1 回の練習に出すフレーズを選ぶ
        function pick(count = 6) {
            return shuffle(get()).slice(0, count);
        }

        return { get, set, pick };
    })();

    // 9. HistoryStore: typing session records manager
    const HistoryStore = (() => {
        const STORAGE_KEY = 'kana_practice_records';
        const MAX_RECORDS = 200;

        function load() {
            try {
                const raw = JSON.parse(SafeStorage.get(STORAGE_KEY, '[]'));
                return Array.isArray(raw) ? raw : [];
            } catch (err) {
                return [];
            }
        }

        function persist(records) {
            try {
                return SafeStorage.set(STORAGE_KEY, JSON.stringify(records));
            } catch (err) {
                return false;
            }
        }

        function save(cpmText) {
            const records = load();
            const now = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const dateStr = `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
            records.unshift({ date: dateStr, cpm: cpmText });
            return persist(records.slice(0, MAX_RECORDS));
        }

        function clear() {
            SafeStorage.remove(STORAGE_KEY);
        }

        function isValidRecord(r) {
            return r && typeof r === 'object' && typeof r.date === 'string' && r.date.length <= 40 && typeof r.cpm === 'string' && r.cpm.length <= 40;
        }

        function importFromJson(jsonText) {
            const imported = JSON.parse(jsonText);
            if (!Array.isArray(imported)) throw new Error('Format Invalid');
            const validImported = imported.filter(isValidRecord);
            if (validImported.length === 0) throw new Error('Format Invalid');
            const merged = [...validImported, ...load()];
            const unique = Array.from(new Set(merged.map(r => JSON.stringify(r)))).map(s => JSON.parse(s));
            // 解析できない日付は末尾へ（NaN のまま比較すると全体の並びが崩れる）
            const timeOf = (r) => { const t = Date.parse(r.date); return Number.isNaN(t) ? -Infinity : t; };
            unique.sort((a, b) => { const ta = timeOf(a), tb = timeOf(b); return ta === tb ? 0 : (tb > ta ? 1 : -1); });
            if (!persist(unique.slice(0, MAX_RECORDS))) {
                const err = new Error('Storage Failed');
                err.code = 'STORAGE_FAILED';
                throw err;
            }
            return unique.slice(0, MAX_RECORDS);
        }

        function exportToDataUri() {
            return "data:text/json;charset=utf-8," + encodeURIComponent(SafeStorage.get(STORAGE_KEY, '[]'));
        }

        function getExportFileName(date = new Date()) {
            const yyyy = date.getFullYear();
            const mm = String(date.getMonth() + 1).padStart(2, "0");
            const dd = String(date.getDate()).padStart(2, "0");
            return `kana_record_${yyyy}${mm}${dd}.json`;
        }

        return { load, save, clear, isValidRecord, importFromJson, exportToDataUri, getExportFileName, STORAGE_KEY, MAX_RECORDS };
    })();

    // 10. ModalManager: unified modal dialog stack with animations, Esc key, backdrop & scroll lock
    const ModalManager = (() => {
        const openModals = [];
        const closeCallbacks = new WeakMap();
        const pendingCloses = new WeakMap(); // 閉じるアニメーションの後始末を取り消す関数
        let onAllClosedCallback = null;
        let isInitialized = false;

        function getFocusableElements(container) {
            if (!container) return [];
            const selector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
            return Array.from(container.querySelectorAll(selector)).filter((el) => {
                return !el.hasAttribute('disabled') && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0);
            });
        }

        function handleTabTrap(e) {
            const topModal = openModals[openModals.length - 1];
            if (!topModal) return;

            const focusables = getFocusableElements(topModal);
            if (focusables.length === 0) {
                e.preventDefault();
                return;
            }

            const first = focusables[0];
            const last = focusables[focusables.length - 1];

            if (e.shiftKey) {
                if (document.activeElement === first || !topModal.contains(document.activeElement)) {
                    e.preventDefault();
                    last.focus();
                }
            } else {
                if (document.activeElement === last || !topModal.contains(document.activeElement)) {
                    e.preventDefault();
                    first.focus();
                }
            }
        }

        function init() {
            if (isInitialized || typeof window === 'undefined') return;
            isInitialized = true;

            // Global Escape key & Focus Trap support
            window.addEventListener('keydown', (e) => {
                // IME 変換中のキー（Esc = 変換取り消し等）は IME に任せる。Safari は isComposing が false でも keyCode 229
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === 'Escape' && openModals.length > 0) {
                    e.preventDefault();
                    closeTop();
                } else if (e.key === 'Tab' && openModals.length > 0) {
                    handleTabTrap(e);
                }
            });

            // Set up backdrop click & touchmove protection
            if (typeof document !== 'undefined') {
                document.querySelectorAll('.modal').forEach(setupBackdropListeners);
            }
        }

        function setupBackdropListeners(modal) {
            if (!modal || modal.dataset.modalInit) return;
            modal.dataset.modalInit = 'true';

            let isBackdropDown = false;

            modal.addEventListener('mousedown', (e) => {
                isBackdropDown = (e.target === modal);
            });

            modal.addEventListener('click', (e) => {
                if (isBackdropDown && e.target === modal) {
                    close(modal);
                }
                isBackdropDown = false;
            });

            // Scroll lock: prevent rubber-banding on backdrop without touching body styles
            modal.addEventListener('touchmove', (e) => {
                if (e.target === modal) {
                    e.preventDefault();
                }
            }, { passive: false });
        }

        function open(modal, { display = 'flex', onOpen, onClose } = {}) {
            if (!modal) return;
            init();
            setupBackdropListeners(modal);

            cancelPendingClose(modal);

            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');

            const idx = openModals.indexOf(modal);
            if (idx === -1) {
                openModals.push(modal);
            }

            if (onClose) closeCallbacks.set(modal, onClose);
            else closeCallbacks.delete(modal);

            modal.classList.remove('is-closing');
            modal.style.display = display;

            requestAnimationFrame(() => {
                if (!openModals.includes(modal)) return;
                modal.classList.add('is-open');
                const focusables = getFocusableElements(modal);
                if (focusables.length > 0 && !modal.contains(document.activeElement)) {
                    const autofocusEl = focusables.find(el => el.hasAttribute('autofocus'));
                    (autofocusEl || focusables[0]).focus();
                }
            });

            if (onOpen) onOpen();
        }

        function cancelPendingClose(modal) {
            const cancel = pendingCloses.get(modal);
            if (cancel) cancel();
        }

        function close(modal, { immediate = false } = {}) {
            if (!modal) return;
            const idx = openModals.indexOf(modal);
            if (idx !== -1) {
                openModals.splice(idx, 1);
            }

            const cb = closeCallbacks.get(modal);
            if (cb) {
                closeCallbacks.delete(modal);
                cb();
            }

            const wasOpen = modal.classList.contains('is-open');
            modal.classList.remove('is-open');

            cancelPendingClose(modal);
            const finalize = () => {
                cancelPendingClose(modal);
                modal.classList.remove('is-closing');
                modal.style.display = 'none';
            };

            if (immediate || !wasOpen) {
                finalize();
            } else {
                modal.classList.add('is-closing');
                const onTransitionEnd = (e) => { if (e.target === modal) finalize(); };
                modal.addEventListener('transitionend', onTransitionEnd);
                const timer = setTimeout(finalize, 180);
                pendingCloses.set(modal, () => {
                    clearTimeout(timer);
                    modal.removeEventListener('transitionend', onTransitionEnd);
                    pendingCloses.delete(modal);
                });
            }

            // If all modals closed, trigger focus restoration
            if (openModals.length === 0 && onAllClosedCallback) {
                onAllClosedCallback();
            }
        }

        function closeTop() {
            if (openModals.length === 0) return;
            const top = openModals[openModals.length - 1];
            close(top);
        }

        function isAnyOpen() {
            return openModals.length > 0;
        }

        function bindClose(btn, modal) {
            if (btn) btn.addEventListener('click', () => close(modal));
        }

        function setAllClosedCallback(fn) {
            onAllClosedCallback = fn;
        }

        return { init, open, close, isAnyOpen, bindClose, setAllClosedCallback };
    })();

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => ModalManager.init());
        } else {
            ModalManager.init();
        }
    }

    // 11. UiFeedback: unified toast alert & modal confirmation dialog
    const UiFeedback = (() => {
        let alertTimeout = null;

        function alert(message, centerOnEl) {
            if (typeof document === 'undefined') return;
            const customAlert = document.getElementById('custom-alert');
            if (!customAlert) return;

            customAlert.textContent = message;
            if (centerOnEl && typeof centerOnEl.getBoundingClientRect === 'function') {
                const rect = centerOnEl.getBoundingClientRect();
                customAlert.style.top = `${rect.top + rect.height / 2}px`;
            } else {
                customAlert.style.top = '';
            }
            customAlert.style.display = 'block';
            customAlert.classList.remove('is-closing');
            requestAnimationFrame(() => customAlert.classList.add('is-open'));

            if (alertTimeout) clearTimeout(alertTimeout);
            alertTimeout = setTimeout(() => {
                customAlert.classList.remove('is-open');
                customAlert.classList.add('is-closing');
                alertTimeout = setTimeout(() => {
                    customAlert.style.display = 'none';
                    customAlert.classList.remove('is-closing');
                }, 160);
            }, 2000);
        }

        function confirm(message, onConfirm, okLabel = '削除') {
            return new Promise((resolve) => {
                if (typeof document === 'undefined') {
                    resolve(false);
                    return;
                }

                const modal = document.getElementById('confirm-modal');
                const textEl = document.getElementById('confirm-modal-text');
                const okBtn = document.getElementById('confirm-modal-ok-btn');
                const cancelBtn = document.getElementById('confirm-modal-cancel-btn');

                if (!modal || !textEl || !okBtn || !cancelBtn) {
                    resolve(false);
                    return;
                }

                textEl.textContent = message;
                if (okLabel) okBtn.textContent = okLabel;

                let resolved = false;
                const cleanup = (confirmed) => {
                    if (resolved) return;
                    resolved = true;
                    okBtn.removeEventListener('click', onOk);
                    cancelBtn.removeEventListener('click', onCancel);
                    ModalManager.close(modal);
                    if (confirmed && typeof onConfirm === 'function') {
                        onConfirm();
                    }
                    resolve(confirmed);
                };
                const onOk = () => cleanup(true);
                const onCancel = () => cleanup(false);

                okBtn.addEventListener('click', onOk);
                cancelBtn.addEventListener('click', onCancel);

                ModalManager.open(modal, {
                    // 標準モードの確認ダイアログは全画面の .modal ではなく、単独の小さな箱
                    display: modal.classList.contains('modal') ? 'flex' : 'block',
                    onClose: () => cleanup(false)
                });
            });
        }

        return { alert, confirm };
    })();

    // 12. ThemeManager: unified dark mode sync across pages
    const ThemeManager = (() => {
        const STORAGE_KEY = 'kana_practice_theme';
        const LINE_STORAGE_KEY = 'kana_line_theme';

        function getSavedTheme() {
            return SafeStorage.get(STORAGE_KEY) || SafeStorage.get(LINE_STORAGE_KEY);
        }

        function isDark() {
            if (typeof document === 'undefined') return false;
            return document.body.classList.contains('dark-mode');
        }

        function apply(theme) {
            if (typeof document === 'undefined') return;
            document.body.classList.toggle('dark-mode', theme === 'dark');
        }

        function toggle() {
            if (typeof document === 'undefined') return;
            document.body.classList.toggle('dark-mode');
            const theme = isDark() ? 'dark' : 'light';
            SafeStorage.set(STORAGE_KEY, theme);
            SafeStorage.set(LINE_STORAGE_KEY, theme);
            return theme;
        }

        function init(btn) {
            if (typeof document === 'undefined') return;
            const saved = getSavedTheme();
            if (saved === 'dark') {
                document.body.classList.add('dark-mode');
            }
            const toggleBtn = btn || document.getElementById('theme-toggle-btn');
            if (toggleBtn && !toggleBtn._themeBound) {
                toggleBtn._themeBound = true;
                toggleBtn.addEventListener('click', toggle);
            }
        }

        return { init, toggle, isDark, apply };
    })();

    // 13. HistoryUI: unified history modal rendering, export, import, and clearing
    const HistoryUI = (() => {
        function render(listEl) {
            if (typeof document === 'undefined') return;
            const target = listEl || document.getElementById('history-list');
            if (!target) return;
            const records = HistoryStore.load();
            if (records.length === 0) {
                target.innerHTML = '<div style="text-align:center; color:var(--text-secondary); padding: 20px 0;">入力履歴はありません</div>';
                return;
            }
            target.innerHTML = records.map(r =>
                `<div class="history-item"><span class="history-date">${escapeHtml(r.date)}</span><span class="history-cpm">${escapeHtml(r.cpm)}</span></div>`
            ).join('');
        }

        function downloadExport() {
            if (typeof document === 'undefined') return;
            const recordsJson = SafeStorage.get(HistoryStore.STORAGE_KEY, '[]');
            const fileName = HistoryStore.getExportFileName();
            try {
                const blob = new Blob([recordsJson], { type: 'application/json;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = fileName;
                document.body.appendChild(a);
                a.click();
                setTimeout(() => {
                    a.remove();
                    URL.revokeObjectURL(url);
                }, 100);
            } catch (e) {
                const a = document.createElement('a');
                a.setAttribute('href', HistoryStore.exportToDataUri());
                a.setAttribute('download', fileName);
                document.body.appendChild(a);
                a.click();
                a.remove();
            }
        }

        function bind({
            modal = (typeof document !== 'undefined' ? document.getElementById('history-modal') : null),
            list = (typeof document !== 'undefined' ? document.getElementById('history-list') : null),
            openBtn = (typeof document !== 'undefined' ? document.getElementById('history-btn') : null),
            closeBtn = (typeof document !== 'undefined' ? document.getElementById('close-history-btn') : null),
            clearBtn = (typeof document !== 'undefined' ? document.getElementById('clear-history-btn') : null),
            exportBtn = (typeof document !== 'undefined' ? document.getElementById('export-btn') : null),
            importBtn = (typeof document !== 'undefined' ? document.getElementById('import-btn') : null),
            importFile = (typeof document !== 'undefined' ? document.getElementById('import-file') : null)
        } = {}) {
            if (openBtn && modal) {
                openBtn.addEventListener('click', () => {
                    render(list);
                    ModalManager.open(modal);
                });
            }

            if (closeBtn && modal) {
                ModalManager.bindClose(closeBtn, modal);
            }

            if (clearBtn) {
                clearBtn.addEventListener('click', async () => {
                    if (await UiFeedback.confirm('すべての入力履歴を削除しますか？この操作は元に戻せません。')) {
                        HistoryStore.clear();
                        render(list);
                    }
                });
            }

            if (exportBtn) {
                exportBtn.addEventListener('click', downloadExport);
            }

            if (importBtn && importFile) {
                importBtn.addEventListener('click', () => importFile.click());
                importFile.addEventListener('change', (e) => {
                    const file = e.target.files && e.target.files[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = (evt) => {
                        try {
                            HistoryStore.importFromJson(evt.target.result);
                            render(list);
                            UiFeedback.alert('入力履歴をインポートしました。');
                        } catch (err) {
                            UiFeedback.alert(err && err.code === 'STORAGE_FAILED' ? '保存できませんでした。' : '対応していないファイル形式です。');
                        }
                        importFile.value = '';
                    };
                    reader.readAsText(file);
                });
            }
        }

        return { render, downloadExport, bind };
    })();

    // 14. PracticeDialogs: 貼り付け・フレーズ集・全キーのダイアログ（両ページ共通）
    // どれも閉じてから、選ばれた内容で onStart を呼ぶ
    const PracticeDialogs = (() => {
        const byId = (id) => document.getElementById(id);
        const KEY_SET_BUTTON_IDS = ['all-keys-hiragana-btn', 'all-keys-katakana-btn', 'all-keys-youon-btn', 'all-keys-gairai-btn'];

        // alertNearTextarea: 通知を編集欄の高さに出す。false なら画面の既定位置
        function bindPaste({ openBtn, onStart, alertNearTextarea = false }) {
            const STORAGE_KEY = 'kana_practice_last_paste';
            const modal = byId('paste-modal');
            const textarea = byId('paste-textarea');
            const alertAnchor = alertNearTextarea ? textarea : undefined;

            openBtn.addEventListener('click', () => {
                textarea.value = SafeStorage.get(STORAGE_KEY, '');
                ModalManager.open(modal, { onOpen: () => textarea.focus() });
            });
            ModalManager.bindClose(byId('cancel-paste-btn'), modal);

            byId('clear-paste-btn').addEventListener('click', () => {
                textarea.value = '';
                SafeStorage.remove(STORAGE_KEY);
                UiFeedback.alert('クリアしました。', alertAnchor);
            });

            byId('save-paste-btn').addEventListener('click', () => {
                const text = sanitizePracticeText(textarea.value.replace(/\s+/g, ''));
                if (text.length === 0) {
                    UiFeedback.alert('テキストが入力されていません。');
                    return;
                }
                if (Array.from(text).length > MAX_PRACTICE_CHARS) {
                    UiFeedback.alert('1,500文字以内の文章を入力してください。', alertAnchor);
                    return;
                }
                // 始められる内容だけを覚える（前回の貼り付けを使えない文で上書きしない）
                SafeStorage.set(STORAGE_KEY, textarea.value);
                textarea.blur();
                ModalManager.close(modal);
                onStart(text);
            });
        }

        function bindPhrases({ openBtn, onStart, alertNearTextarea = false }) {
            const modal = byId('edit-modal');
            const textarea = byId('edit-textarea');
            const alertAnchor = alertNearTextarea ? textarea : undefined;

            openBtn.addEventListener('click', () => {
                textarea.value = PhrasePool.get().join('\n');
                ModalManager.open(modal, { onOpen: () => textarea.focus() });
            });
            ModalManager.bindClose(byId('cancel-edit-btn'), modal);

            byId('reset-edit-btn').addEventListener('click', () => {
                // 編集欄だけを初期値に戻す。保存するまで元のフレーズ集は消さない
                textarea.value = DEFAULT_POOL.join('\n');
                UiFeedback.alert('初期値に戻しました。保存すると反映されます。', alertAnchor);
            });

            byId('save-edit-btn').addEventListener('click', () => {
                const result = validatePhrasePool(textarea.value);
                if (!result.ok) {
                    UiFeedback.alert(result.message, alertAnchor);
                    return;
                }
                if (!PhrasePool.set(result.phrases)) UiFeedback.alert('保存できませんでした。', alertAnchor);
                textarea.blur();
                ModalManager.close(modal);
                onStart();
            });
        }

        function bindKeySets({ openBtn, onStart }) {
            const modal = byId('all-keys-modal');
            openBtn.addEventListener('click', () => ModalManager.open(modal));
            ModalManager.bindClose(byId('cancel-all-keys-btn'), modal);
            KEY_SET_BUTTON_IDS.forEach((id, groupIndex) => {
                byId(id).addEventListener('click', () => {
                    ModalManager.close(modal);
                    onStart(buildKeySetText(groupIndex));
                });
            });
        }

        return { bindPaste, bindPhrases, bindKeySets };
    })();

    // Export to global scope (Browser window / worker / node globalThis)
    global.SafeStorage = SafeStorage;
    global.escapeHtml = escapeHtml;
    global.shuffle = shuffle;
    global.retrySequence = retrySequence;
    global.isTestableKana = isTestableKana;
    global.afterNextPaint = afterNextPaint;
    global.KanaMatcher = KanaMatcher;
    global.TypingChecker = TypingChecker;
    global.CpmTracker = CpmTracker;
    global.DEFAULT_POOL = DEFAULT_POOL;
    global.ALL_KEYS_GROUPS = ALL_KEYS_GROUPS;
    global.HistoryStore = HistoryStore;
    global.ModalManager = ModalManager;
    global.UiFeedback = UiFeedback;
    global.stripEmojis = stripEmojis;
    global.sanitizePracticeText = sanitizePracticeText;
    global.calcAccuracy = calcAccuracy;
    global.validatePhrasePool = validatePhrasePool;
    global.MAX_PRACTICE_CHARS = MAX_PRACTICE_CHARS;
    global.setAppHeight = setAppHeight;
    global.ThemeManager = ThemeManager;
    global.HistoryUI = HistoryUI;
    global.ImeInput = ImeInput;
    global.PhrasePool = PhrasePool;
    global.buildKeySetText = buildKeySetText;
    global.PracticeDialogs = PracticeDialogs;

    // Export to CommonJS / Node.js if present
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            SafeStorage,
            escapeHtml,
            shuffle,
            retrySequence,
            isTestableKana,
            afterNextPaint,
            stripEmojis,
            sanitizePracticeText,
            calcAccuracy,
            validatePhrasePool,
            MAX_PRACTICE_CHARS,
            setAppHeight,
            KanaMatcher,
            TypingChecker,
            CpmTracker,
            DEFAULT_POOL,
            ALL_KEYS_GROUPS,
            HistoryStore,
            ModalManager,
            UiFeedback,
            ThemeManager,
            HistoryUI,
            ImeInput,
            PhrasePool,
            buildKeySetText,
            PracticeDialogs
        };
    }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));

