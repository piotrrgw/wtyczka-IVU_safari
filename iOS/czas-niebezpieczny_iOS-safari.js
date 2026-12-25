// ==UserScript==
// @name         Czas Niebezpieczny (Mobile v3.18.1)
// @namespace    http://tampermonkey.net/
// @version      3.18.1
// @description  Czytelna nakładka IVU.pad (mobile-first) + inteligentny mostek do HARMO (harmo-ic): cicha synchronizacja listy miesięcy z HARMO (bez ikony na harmo-ic), wykrywanie nadgodzin, dodatkowych czynności i szablonu służby.
// @author       Piotr M 🚂, Thundo, Gemini
// @icon         data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🚂</text></svg>
// @match        *://irena1.intercity.pl/*
// @match        *://portal.intercity.pl/*
// @match        *://harmo-ic.web.app/*
// @match        *://harmo-ic.firebaseapp.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM.getValue
// @grant        GM.setValue
// @updateURL    https://raw.githubusercontent.com/piotrrgw/wtyczka-IVU_safari/main/iOS/czas-niebezpieczny_iOS-safari.js
// @downloadURL  https://raw.githubusercontent.com/piotrrgw/wtyczka-IVU_safari/main/iOS/czas-niebezpieczny_iOS-safari.js
// ==/UserScript==

(function() {
    'use strict';

    if (window.top !== window.self) return;

    const CURRENT_VERSION = '3.18.1';
    const DEFAULT_COMMENT_MAX_LENGTH = 255;
    const HARMO_BASE_URL = 'https://harmo-ic.web.app/';
    const HARMO_EDITOR_URL = 'https://harmo-ic.web.app/edytor.html';
    const HARMO_BASELINE_STORAGE_PREFIX = 'cn_ivu_baseline_v1:';
    const HARMO_SYNCED_MONTHS_KEY = 'cn_harmo_synced_months_v1';
    const HARMO_DISMISSED_TOASTS_KEY = 'cn_harmo_dismissed_toasts_v1';
    const HARMO_CLOUD_MONTHS_GM_KEY = 'cn_harmo_cloud_months_v1';
    const HARMO_PLAN_TIMES_KEY = 'cn_harmo_plan_times_v1';
    const SCRIPT_URL = 'https://raw.githubusercontent.com/piotrrgw/wtyczka-IVU_safari/main/iOS/czas-niebezpieczny_iOS-safari.js';

    // --- WSPÓLNA PAMIĘĆ MIĘDZYDOMENOWA (Safari Userscripts + Tampermonkey) ---
    const gmGet = async (key, fallback = null) => {
        try {
            if (typeof GM !== 'undefined' && typeof GM.getValue === 'function') {
                const v = await GM.getValue(key, fallback);
                return v === undefined ? fallback : v;
            }
            if (typeof GM_getValue === 'function') {
                const v = GM_getValue(key, fallback);
                return v === undefined ? fallback : v;
            }
        } catch(e) {}
        try {
            const raw = localStorage.getItem(key);
            return raw !== null ? raw : fallback;
        } catch(e) {
            return fallback;
        }
    };

    const gmSet = async (key, value) => {
        const serialized = typeof value === 'string' ? value : JSON.stringify(value);
        try {
            if (typeof GM !== 'undefined' && typeof GM.setValue === 'function') {
                await GM.setValue(key, serialized);
                return true;
            }
            if (typeof GM_setValue === 'function') {
                GM_setValue(key, serialized);
                return true;
            }
        } catch(e) {}
        try {
            localStorage.setItem(key, serialized);
        } catch(e) {}
        return false;
    };

    const computeHarmoEventFingerprint = (events) => {
        if (!Array.isArray(events) || events.length === 0) return '';
        const items = [];
        for (const ev of events) {
            if (!ev || typeof ev !== 'object') continue;
            // Format IVU ({ d, s, st, et, n })
            if (typeof ev.d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ev.d)) {
                items.push(`${ev.d}|${String(ev.s || '').trim()}|${ev.st || ''}|${ev.et || ''}|${ev.n ? 1 : 0}`);
                continue;
            }
            // Format HARMO ({ s, dS, dE })
            if (typeof ev.dS === 'string' && ev.dS.length >= 8) {
                const d = `${ev.dS.substring(0, 4)}-${ev.dS.substring(4, 6)}-${ev.dS.substring(6, 8)}`;
                const s = String(ev.s || '').trim();
                let st = '';
                let et = '';
                let n = 0;
                if (ev.dS.includes('T') && ev.dS.length >= 13 && typeof ev.dE === 'string' && ev.dE.includes('T') && ev.dE.length >= 13) {
                    st = `${ev.dS.substring(9, 11)}:${ev.dS.substring(11, 13)}`;
                    et = `${ev.dE.substring(9, 11)}:${ev.dE.substring(11, 13)}`;
                    if (ev.dE.substring(0, 8) > ev.dS.substring(0, 8)) n = 1;
                }
                items.push(`${d}|${s}|${st}|${et}|${n}`);
            }
        }
        return items.sort().join(';');
    };

    // --- TRYB CICHY NA HARMO-IC (ZERO UI, BEZ IKONY — TYLKO ODCZYT ZAPISANYCH MIESIĘCY) ---
    const isHarmoHost = /(^|\.)harmo-ic\.(web\.app|firebaseapp\.com)$/i.test(window.location.hostname || '');
    if (isHarmoHost) {
        const readHarmoMonthsFromIdb = () => new Promise(async (resolve) => {
            if (typeof indexedDB === 'undefined') { resolve(null); return; }
            try {
                // Nigdy nie twórz bazy przed HARMO — odczytuj tylko, gdy brutus_shared_v1 już istnieje
                if (typeof indexedDB.databases === 'function') {
                    const dbs = await indexedDB.databases();
                    if (!dbs.some(d => d && d.name === 'brutus_shared_v1')) {
                        resolve(null);
                        return;
                    }
                }
                const req = indexedDB.open('brutus_shared_v1');
                req.onupgradeneeded = (e) => {
                    try { e.target.transaction.abort(); } catch(_) {}
                    resolve(null);
                };
                req.onerror = () => resolve(null);
                req.onsuccess = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains('schedules')) {
                        try { db.close(); } catch(_) {}
                        resolve(null);
                        return;
                    }
                    try {
                        const tx = db.transaction('schedules', 'readonly');
                        const store = tx.objectStore('schedules');
                        const allReq = store.getAll();
                        allReq.onsuccess = () => {
                            const records = Array.isArray(allReq.result) ? allReq.result : [];
                            try { db.close(); } catch(_) {}
                            resolve(records);
                        };
                        allReq.onerror = () => {
                            try { db.close(); } catch(_) {}
                            resolve(null);
                        };
                    } catch(_) {
                        try { db.close(); } catch(__) {}
                        resolve(null);
                    }
                };
            } catch(_) {
                resolve(null);
            }
        });

        const syncHarmoMonthsSilently = async () => {
            const fingerprints = {};
            const monthKeySet = new Set();

            // 1. Odczyt pełnych miesięcznych grafików z pamięci lokalnej HARMO (IndexedDB brutus_shared_v1/schedules)
            const idbRecords = await readHarmoMonthsFromIdb();
            if (Array.isArray(idbRecords)) {
                for (const savedMonths of idbRecords) {
                    if (!savedMonths || typeof savedMonths !== 'object') continue;
                    for (const [mKey, mData] of Object.entries(savedMonths)) {
                        if (!/^\d{6}$/.test(mKey)) continue;
                        const evs = Array.isArray(mData?.events) ? mData.events : [];
                        if (evs.length > 0) {
                            monthKeySet.add(mKey);
                            const fp = computeHarmoEventFingerprint(evs);
                            if (fp) fingerprints[mKey] = fp;
                        }
                    }
                }
            }

            // 2. Uzupełnienie z listy miesięcy w DOM (#monthSelector)
            const monthSel = document.getElementById('monthSelector');
            if (monthSel) {
                Array.from(monthSel.options || []).forEach(opt => {
                    const val = String(opt.value || '').trim();
                    if (/^\d{6}$/.test(val)) monthKeySet.add(val);
                });
            }

            const monthKeys = Array.from(monthKeySet).sort();
            if (monthKeys.length === 0) return;

            await gmSet(HARMO_CLOUD_MONTHS_GM_KEY, {
                fingerprints,
                monthKeys,
                updatedAt: Date.now()
            });
        };

        // Ciche, bezinwazyjne odświeżanie listy miesięcy po starcie HARMO i po synchronizacji z chmurą
        setTimeout(syncHarmoMonthsSilently, 1200);
        setTimeout(syncHarmoMonthsSilently, 4000);
        setTimeout(syncHarmoMonthsSilently, 9000);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') syncHarmoMonthsSilently();
        });
        window.addEventListener('change', (e) => {
            if (e.target && e.target.id === 'monthSelector') {
                setTimeout(syncHarmoMonthsSilently, 300);
            }
        }, true);
        return;
    }

    // === POMOCNICY CZASU ===
    const timeToMin = (t) => {
        if (!t || !t.includes(':')) return 0;
        const [h, m] = t.trim().split(':').map(Number);
        return h * 60 + m;
    };

    const minToTime = (m) => {
        let normalizedMin = ((m % 1440) + 1440) % 1440;
        const h = Math.floor(normalizedMin / 60);
        const min = normalizedMin % 60;
        return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    };

    // --- BLOKADA POBIERANIA PLIKU 'logout' ---
    const blockLogoutDownload = new MutationObserver((mutations) => {
        mutations.forEach((mutation) => {
            mutation.addedNodes.forEach((node) => {
                if (node.tagName === 'IFRAME' && node.src && node.src.toLowerCase().includes('logout')) node.remove();
                if (node.tagName === 'A' && node.href && node.href.toLowerCase().includes('logout') && node.hasAttribute('download')) node.remove();
            });
        });
    });
    blockLogoutDownload.observe(document.documentElement, { childList: true, subtree: true });

    // --- PRZYCISK PŁYWAJĄCY W PRAWYM DOLNYM ROGU (FAB) ---
    const floatingBtnHTML = `
        <div id="userscripts-cn-float-btn" role="button" aria-label="Otwórz Czas Niebezpieczny" title="Czas Niebezpieczny">
            <span class="cn-float-icon">🚂</span>
            <span class="cn-float-text">Czas Niebezpieczny</span>
            <span id="cn-float-badge" aria-hidden="true"></span>
        </div>`;

    setInterval(function() {
        if (!document.getElementById('userscripts-cn-float-btn')) {
            const container = document.body || document.documentElement;
            if (container) {
                container.insertAdjacentHTML('beforeend', floatingBtnHTML);
                const btn = document.getElementById('userscripts-cn-float-btn');
                if (btn) btn.addEventListener('click', toggleBoxOpen);
            }
        }
    }, 500);

    // --- 1. KONFIGURACJA I MAPOWANIE ---
    const COMPONENT_RULES = {
        // Standardowe / nowe oznaczenia IVU
        "11239": { name: "DK Objęcie pociągu", limit: 20 },
        "11240": { name: "DK Przekazanie pociągu", limit: 10 },
        "11245": { name: "DK Próba hamulca", limit: null },
        "11322": { name: "DK Kierownik manewrów", limit: null },
        "11276": { name: "Objęcie pociągu / Przyjęcie pojazdu", limit: 20 },
        "11275": { name: "Przekazanie pociągu / Zdanie pojazdu", limit: 10 },
        // Zachowane starsze oznaczenia (w razie powrotu do użytku)
        "11243": { name: "DK Prace Manewrowe KP", limit: null },
        "11297": { name: "DK Kierownik manewrów", limit: null }
    };
    const REASONS_JSON_URL = 'https://raw.githubusercontent.com/piotrrgw/wtyczka-IVU_safari/main/iOS/przyczyny.json';

    // --- 2. STYLE (ZMODERNIZOWANY LAYOUT MOBILE-FIRST 320-440px + BOTTOM SHEET + SAFE AREA) ---
    const style = document.createElement('style');
    style.innerHTML = `
        #userscripts-cn-float-btn {
            position: fixed !important;
            bottom: calc(18px + env(safe-area-inset-bottom, 0px)) !important;
            right: calc(16px + env(safe-area-inset-right, 0px)) !important;
            z-index: 999990 !important;
            display: flex !important;
            align-items: center !important;
            gap: 7px !important;
            background: linear-gradient(135deg, #004494 0%, #002b66 100%) !important;
            color: #ffffff !important;
            padding: 11px 16px !important;
            min-height: 44px !important;
            box-sizing: border-box !important;
            border-radius: 50px !important;
            border: 2px solid #f59e0b !important;
            box-shadow: 0 4px 18px rgba(0, 36, 94, 0.45), 0 2px 8px rgba(0, 0, 0, 0.3) !important;
            cursor: pointer !important;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif !important;
            font-size: 14px !important;
            font-weight: 800 !important;
            letter-spacing: -0.2px !important;
            user-select: none !important;
            -webkit-user-select: none !important;
            -webkit-tap-highlight-color: transparent !important;
            touch-action: manipulation !important;
            transition: transform 0.15s ease, box-shadow 0.15s ease !important;
        }
        #userscripts-cn-float-btn:active {
            transform: scale(0.95) !important;
            box-shadow: 0 2px 10px rgba(0, 36, 94, 0.3) !important;
        }
        .cn-float-icon {
            font-size: 18px !important;
            line-height: 1 !important;
            display: inline-block !important;
        }
        .cn-float-text {
            color: #ffffff !important;
            white-space: nowrap !important;
            display: inline-block !important;
        }
        #cn-float-badge {
            display: none !important;
            align-items: center !important;
            justify-content: center !important;
            background: #f59e0b !important;
            color: #0f172a !important;
            font-size: 11px !important;
            font-weight: 800 !important;
            padding: 2px 6px !important;
            border-radius: 999px !important;
            line-height: 1.2 !important;
            white-space: nowrap !important;
        }
        #cn-float-badge.visible { display: inline-flex !important; }
        #cn-float-badge.has-ot { background: #22c55e !important; color: #052e16 !important; }

        /* Karta mostu do HARMO (harmo-ic) */
        #cn-harmo-card {
            margin-top: 8px;
            margin-bottom: 10px;
            padding: 11px 12px;
            border-radius: 12px;
            background: linear-gradient(135deg, #eff6ff 0%, #f0f9ff 100%);
            border: 1.5px solid #93c5fd;
            color: #0f172a;
        }
        .cn-harmo-title {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            font-size: 13px;
            font-weight: 800;
            color: #1e3a8a;
            margin-bottom: 6px;
        }
        .cn-harmo-meta {
            font-size: 12px;
            color: #334155;
            margin-bottom: 7px;
            font-weight: 600;
        }
        .cn-harmo-pills {
            display: flex;
            flex-wrap: wrap;
            gap: 5px;
            margin-bottom: 8px;
        }
        .cn-harmo-pill {
            display: inline-flex;
            align-items: center;
            gap: 3px;
            padding: 3px 8px;
            border-radius: 999px;
            font-size: 11px;
            font-weight: 700;
            background: #ffffff;
            border: 1px solid #cbd5e1;
            color: #1e293b;
        }
        .cn-harmo-pill.ot { background: #dcfce7; border-color: #86efac; color: #14532d; }
        .cn-harmo-pill.danger { background: #fef3c7; border-color: #fcd34d; color: #78350f; }
        .cn-harmo-pill.added { background: #e0e7ff; border-color: #a5b4fc; color: #312e81; }
        .cn-harmo-changes {
            margin: 0 0 8px 16px;
            padding: 0;
            font-size: 11.5px;
            color: #334155;
            line-height: 1.4;
        }
        #cn-btn-harmo-send {
            background: linear-gradient(135deg, #2563eb, #1d4ed8);
            box-shadow: 0 3px 10px rgba(37, 99, 235, 0.28);
            margin-bottom: 0;
            font-size: 13px;
            padding: 11px 12px;
        }
        #cn-btn-harmo-send:disabled {
            opacity: 0.55;
            cursor: not-allowed;
        }
        #cn-btn-harmo-template {
            display: none;
            background: #ffffff;
            color: #1e3a8a;
            border: 1.5px solid #93c5fd;
            margin-top: 7px;
            margin-bottom: 0;
            font-size: 12px;
            padding: 9px 10px;
            box-shadow: none;
            text-transform: none;
        }
        #cn-btn-harmo-template:active { background: #dbeafe; }
        #cn-btn-harmo-mark-synced {
            display: none;
            background: #f8fafc;
            color: #475569;
            border: 1px solid #cbd5e1;
            margin-top: 7px;
            margin-bottom: 0;
            font-size: 12px;
            padding: 8px 10px;
            min-height: 38px;
            box-shadow: none;
            text-transform: none;
        }
        #cn-btn-harmo-mark-synced:active { background: #e2e8f0; }

        /* Nieblokujący toast po wysłaniu wykazu w IVU */
        #cn-harmo-toast {
            display: none;
            position: fixed;
            bottom: calc(70px + env(safe-area-inset-bottom, 0px));
            right: calc(12px + env(safe-area-inset-right, 0px));
            left: calc(12px + env(safe-area-inset-left, 0px));
            max-width: 400px;
            margin-left: auto;
            z-index: 999995;
            background: #0f172a;
            color: #f8fafc;
            border: 2px solid #3b82f6;
            border-radius: 14px;
            padding: 12px 14px;
            box-shadow: 0 10px 30px rgba(0, 0, 0, 0.4);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            box-sizing: border-box;
        }
        #cn-harmo-toast.open { display: block; }
        .cn-harmo-toast-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
        .cn-harmo-toast-text { font-size: 12.5px; line-height: 1.35; }
        .cn-harmo-toast-actions { display: flex; gap: 8px; margin-top: 10px; }
        .cn-harmo-toast-btn {
            flex: 1;
            min-height: 38px;
            border: none;
            border-radius: 8px;
            font-size: 13px;
            font-weight: 700;
            cursor: pointer;
            touch-action: manipulation;
        }
        .cn-harmo-toast-btn.primary { background: #2563eb; color: #ffffff; }
        .cn-harmo-toast-btn.close { flex: 0 0 auto; padding: 0 12px; background: #334155; color: #e2e8f0; }

        #cn-backdrop {
            display: none;
            position: fixed;
            inset: 0;
            background: rgba(15, 23, 42, 0.55);
            backdrop-filter: blur(2px);
            -webkit-backdrop-filter: blur(2px);
            z-index: 999998;
        }
        #cn-backdrop.open { display: block; }

        #cn-box {
            display: none;
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            width: min(92vw, 440px);
            max-height: 88vh;
            max-height: 88dvh;
            overflow-y: auto;
            -webkit-overflow-scrolling: touch;
            overscroll-behavior: contain;
            background: #ffffff;
            color: #0f172a;
            border-radius: 18px;
            border: none;
            box-shadow: 0 12px 44px rgba(0, 36, 94, 0.35);
            z-index: 1000000;
            padding: 0 16px 18px 16px;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            box-sizing: border-box;
        }
        #cn-box.open { display: block; }

        .cn-sheet-handle {
            display: none;
            width: 38px;
            height: 4px;
            border-radius: 999px;
            background: #cbd5e1;
            margin: 8px auto 2px auto;
        }
        .cn-head {
            position: sticky;
            top: 0;
            z-index: 5;
            background: #ffffff;
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin: 0 -16px 12px -16px;
            padding: 12px 14px 10px 16px;
            border-bottom: 2px solid #f59e0b;
        }
        .cn-t { font-weight: 800; font-size: 18px; color: #004494; letter-spacing: -0.4px; }
        .cn-x {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 40px;
            height: 40px;
            font-size: 28px;
            color: #64748b;
            background: #f1f5f9;
            border-radius: 50%;
            cursor: pointer;
            line-height: 1;
            touch-action: manipulation;
            -webkit-tap-highlight-color: transparent;
            transition: color 0.15s, background 0.15s;
        }
        .cn-x:active { color: #e11d48; background: #ffe4e6; }

        .cn-action-row {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 8px;
            margin-bottom: 10px;
        }
        .cn-b {
            width: 100%;
            min-height: 44px;
            padding: 11px 10px;
            border: none;
            border-radius: 10px;
            color: white;
            font-weight: 700;
            cursor: pointer;
            text-transform: uppercase;
            font-size: 13px;
            line-height: 1.2;
            margin-bottom: 10px;
            box-sizing: border-box;
            touch-action: manipulation;
            -webkit-tap-highlight-color: transparent;
            transition: transform 0.1s, filter 0.2s;
        }
        .cn-action-row .cn-b { margin-bottom: 0; }
        .cn-b:active { transform: scale(0.98); }
        #cn-c { background: linear-gradient(135deg, #004494, #003377); box-shadow: 0 3px 8px rgba(0, 68, 148, 0.28); }
        #cn-btn-smart-shift { background: linear-gradient(135deg, #f59e0b, #d97706); box-shadow: 0 3px 8px rgba(245, 158, 11, 0.28); }
        #cn-btn-insert-all { background: linear-gradient(135deg, #16a34a, #15803d); margin-top: 6px; margin-bottom: 10px; box-shadow: 0 3px 10px rgba(22, 163, 74, 0.3); letter-spacing: 0.4px; font-size: 14px; padding: 13px 12px; }

        #cn-btn-add-to-list { background: #f0f9ff; color: #0284c7; border: 2px dashed #7dd3fc; text-transform: none; font-size: 14px; padding: 10px; box-shadow: none; font-weight: 600; margin-top: 2px; margin-bottom: 0; }
        #cn-btn-add-to-list:active { background: #e0f2fe; border-color: #38bdf8; }

        .cn-stat-box { padding: 9px 8px; border-radius: 10px; font-weight: 700; text-align: center; border: 1px solid; box-sizing: border-box; }
        #cn-res-n { background: #f8fafc; border-color: #e2e8f0; color: #0f172a; font-size: 16px; margin-bottom: 8px; }
        .cn-stat-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px; }
        #cn-res-work { background: #eff6ff; border-color: #bfdbfe; color: #1e3a8a; font-size: 13px; }
        #cn-res-break { background: #f0fdf4; border-color: #bbf7d0; color: #166534; font-size: 13px; }

        #cn-update-notice { background: #f59e0b; color: #fff; padding: 9px 10px; text-align: center; font-size: 13px; font-weight: bold; border-radius: 8px; margin-bottom: 10px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px; touch-action: manipulation; }
        .cn-btn-outline {
            width: 100%;
            min-height: 44px;
            padding: 10px 12px;
            border: 2px solid #004494;
            background: #fff;
            color: #004494;
            border-radius: 10px;
            font-weight: 700;
            cursor: pointer;
            font-size: 14px;
            text-align: center;
            margin-bottom: 10px;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            box-sizing: border-box;
            touch-action: manipulation;
            -webkit-tap-highlight-color: transparent;
            transition: all 0.2s;
        }
        .cn-btn-outline:hover, .cn-btn-outline[aria-expanded="true"] { background: #eff6ff; }

        #cn-delay-container { display: none; flex-direction: column; gap: 10px; margin-bottom: 10px; padding: 12px; background: #f8fafc; border-radius: 12px; border: 1px solid #e2e8f0; }
        .cn-delay-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        .cn-label { display: block; font-size: 12px; color: #475569; font-weight: 700; margin-bottom: 4px; }

        /* font-size: 16px zapobiega automatycznemu przybliżaniu (auto-zoom) w iOS Safari */
        .cn-input, .cn-select {
            width: 100%;
            padding: 10px 12px;
            border: 1px solid #cbd5e1;
            border-radius: 8px;
            box-sizing: border-box;
            font-size: 16px !important;
            line-height: 1.3;
            background-color: #fff !important;
            color: #0f172a !important;
            transition: all 0.2s;
            box-shadow: inset 0 1px 2px rgba(0,0,0,0.03);
        }
        .cn-select { appearance: auto; -webkit-appearance: auto; min-height: 44px; }
        .cn-input:focus, .cn-select:focus { outline: none; border-color: #f59e0b; box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.15); }

        #cn-del-preview { background: #f1f5f9; border: 1px dashed #cbd5e1; padding: 10px; border-radius: 8px; font-family: monospace; font-size: 12px; color: #475569; min-height: 18px; word-break: break-word; }
        #cn-comment-counter { font-size: 12px; font-weight: 700; text-align: center; padding: 7px 10px; border-radius: 8px; margin-top: 2px; margin-bottom: 4px; background: #f8fafc; border: 1px solid #e2e8f0; color: #475569; }
        #cn-comment-counter.warn { background: #fffbeb; border-color: #fcd34d; color: #92400e; }
        #cn-comment-counter.over { background: #fef2f2; border-color: #fca5a5; color: #991b1b; }

        #cn-l { max-height: 180px; overflow-y: auto; -webkit-overflow-scrolling: touch; font-size: 13px; color: #334155; margin-top: 8px; padding-right: 4px; }
        .cn-item { margin-bottom: 7px; padding: 9px 10px; background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; border-left: 4px solid #004494; box-shadow: 0 1px 2px rgba(0,0,0,0.02); }
        .cn-ft { font-size: 11px; color: #94a3b8; text-align: center; margin-top: 14px; border-top: 1px solid #f1f5f9; padding-top: 10px; line-height: 1.45; }

        /* Modal Przesunięcia Zmiany — z-index WYŻSZY niż #cn-box (1000000) */
        #cn-overlay {
            position: fixed;
            inset: 0;
            background: rgba(15, 23, 42, 0.72);
            z-index: 1000001;
            backdrop-filter: blur(4px);
            -webkit-backdrop-filter: blur(4px);
        }
        #cn-modal {
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            background: #ffffff;
            padding: 16px 16px calc(16px + env(safe-area-inset-bottom, 0px)) 16px;
            border: none;
            z-index: 1000002;
            box-shadow: 0 12px 44px rgba(0, 0, 0, 0.35);
            border-radius: 16px;
            width: min(calc(100vw - 24px), 380px);
            max-height: 88vh;
            max-height: 88dvh;
            overflow-y: auto;
            -webkit-overflow-scrolling: touch;
            overscroll-behavior: contain;
            box-sizing: border-box;
            color: #0f172a;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .cn-shift-chips {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            margin-top: -8px;
            margin-bottom: 14px;
        }
        .cn-shift-chip {
            flex: 1 1 auto;
            min-width: 44px;
            min-height: 36px;
            padding: 6px 8px;
            border: 1px solid #cbd5e1;
            border-radius: 8px;
            background: #f8fafc;
            color: #0f172a;
            font-size: 13px;
            font-weight: 700;
            cursor: pointer;
            touch-action: manipulation;
        }
        .cn-shift-chip:active { background: #fef3c7; border-color: #f59e0b; color: #92400e; }

        /* Widok mobilny (smartfony 320px – 600px, m.in. 360x800, 384x832, 393x852, 402x874, 432x960) */
        @media (max-width: 600px) {
            #userscripts-cn-float-btn {
                bottom: calc(14px + env(safe-area-inset-bottom, 0px)) !important;
                right: calc(12px + env(safe-area-inset-right, 0px)) !important;
                padding: 10px 14px !important;
                font-size: 13px !important;
            }
            #cn-box {
                top: auto;
                left: 0;
                right: 0;
                bottom: 0;
                transform: none;
                width: 100%;
                max-width: 100%;
                max-height: 88vh;
                max-height: 88dvh;
                border-radius: 18px 18px 0 0;
                padding: 0 14px calc(16px + env(safe-area-inset-bottom, 0px)) 14px;
            }
            .cn-sheet-handle { display: block; }
            .cn-head {
                margin: 0 -14px 10px -14px;
                padding: 6px 12px 10px 14px;
            }
            #cn-modal {
                width: calc(100vw - 20px);
                max-width: 400px;
                padding: 14px 14px calc(14px + env(safe-area-inset-bottom, 0px)) 14px;
            }
        }

        /* Bardzo wąskie ekrany (320px – 365px, np. 320x693, 339x735, 360x780) */
        @media (max-width: 365px) {
            #userscripts-cn-float-btn {
                padding: 8px 12px !important;
                font-size: 12px !important;
                min-height: 40px !important;
                gap: 5px !important;
            }
            .cn-float-icon { font-size: 16px !important; }
            .cn-t { font-size: 16px; }
            .cn-action-row .cn-b { font-size: 11.5px; padding: 10px 6px; }
            #cn-res-n { font-size: 15px; }
            #cn-res-work, #cn-res-break { font-size: 12px; padding: 8px 4px; }
            .cn-delay-grid { grid-template-columns: 1fr; }
        }
    `;
    document.head.appendChild(style);

    // --- 3. INTERFEJS GŁÓWNY ---
    const backdrop = document.createElement('div');
    backdrop.id = 'cn-backdrop';
    document.body.appendChild(backdrop);

    const box = document.createElement('div');
    box.id = 'cn-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Panel Czas Niebezpieczny');
    box.innerHTML = `
        <div class="cn-head">
            <div style="width:100%;">
                <div class="cn-sheet-handle" aria-hidden="true"></div>
                <div style="display:flex; justify-content:space-between; align-items:center;">
                    <span class="cn-t">🚂 Czas Niebezpieczny</span>
                    <span class="cn-x" role="button" tabindex="0" aria-label="Zamknij">×</span>
                </div>
            </div>
        </div>

        <div class="cn-action-row">
            <button class="cn-b" id="cn-c">Przelicz Wykaz</button>
            <button class="cn-b" id="cn-btn-smart-shift">Przesuń Zmianę</button>
        </div>

        <div id="cn-res-n" class="cn-stat-box" aria-live="polite">Czas Niebezp.: -</div>
        <div class="cn-stat-row" aria-live="polite">
            <div id="cn-res-work" class="cn-stat-box" title="Czas od rozpoczęcia pierwszej do zakończenia ostatniej czynności">Czas pracy: -</div>
            <div id="cn-res-break" class="cn-stat-box" title="Łączny czas wszystkich przerw">Przerwa: -</div>
        </div>

        <button id="cn-btn-delay" class="cn-btn-outline" aria-expanded="false">
            <span style="font-size:18px;">🚆</span> Zgłoś opóźnienie pociągu
        </button>

        <div id="cn-delay-container" aria-live="polite">
            <div class="cn-delay-grid">
                <div>
                    <label class="cn-label" for="cn-del-nr">Nr pociągu <span style="color:#e11d48;">*</span></label>
                    <input type="text" inputmode="numeric" pattern="[0-9]*" id="cn-del-nr" placeholder="np. 18114" class="cn-input">
                </div>
                <div>
                    <label class="cn-label" for="cn-del-tm">Opóźnienie [min]</label>
                    <input type="text" inputmode="numeric" pattern="[0-9]*" id="cn-del-tm" placeholder="np. 20" class="cn-input">
                </div>
            </div>

            <div>
                <label class="cn-label" for="cn-del-st">Stacja (opcjonalnie)</label>
                <input type="text" id="cn-del-st" placeholder="np. Łódź Fabryczna" class="cn-input">
            </div>

            <div>
                <label class="cn-label" for="cn-del-rs">Przyczyna</label>
                <select id="cn-del-rs" class="cn-select">
                    <option value="">-- Wybierz z listy --</option>
                </select>
            </div>

            <div id="cn-del-custom-container" style="display: none;">
                <label class="cn-label" for="cn-del-rs-custom">Wpisz własną przyczynę</label>
                <input type="text" id="cn-del-rs-custom" placeholder="np. Uderzenie w drzewo" class="cn-input">
            </div>

            <div id="cn-del-preview">Podgląd: (wypełnij formularz)</div>

            <button id="cn-btn-add-to-list" class="cn-b">➕ Dodaj pociąg do listy</button>
            <div id="cn-pending-delays"></div>
        </div>

        <div id="cn-comment-counter" aria-live="polite">Komentarz służby: 0 / 255 znaków</div>
        <button id="cn-btn-insert-all" class="cn-b">WSTAW KOMENTARZ</button>

        <div id="cn-harmo-card" aria-live="polite">
            <div class="cn-harmo-title">
                <span>🔗 Most do HARMO (harmo-ic)</span>
                <span id="cn-harmo-status" style="font-size: 11px; font-weight: 700; color: #1d4ed8;">Auto-detekcja</span>
            </div>
            <div id="cn-harmo-meta" class="cn-harmo-meta">Otwórz Plan służby lub kartę pracy, aby wykryć dane dla HARMO.</div>
            <div id="cn-harmo-month-row" style="display:none; margin-bottom: 8px;">
                <label class="cn-label" for="cn-harmo-month-select">Wykryty harmonogram miesiąca:</label>
                <select id="cn-harmo-month-select" class="cn-select" style="min-height: 40px; padding: 8px 10px;"></select>
            </div>
            <div id="cn-harmo-pills" class="cn-harmo-pills"></div>
            <ul id="cn-harmo-changes" class="cn-harmo-changes" style="display:none;"></ul>
            <button id="cn-btn-harmo-send" class="cn-b" type="button">🚀 Wyślij zmiany do HARMO</button>
            <button id="cn-btn-harmo-mark-synced" class="cn-b" type="button">✓ Już mam ten miesiąc w HARMO</button>
            <button id="cn-btn-harmo-template" class="cn-b" type="button">🛠️ Szablon służby → Edytor HARMO</button>
        </div>

        <div id="cn-l">Gotowy do pracy...</div>

        <button id="cn-btn-diag" class="cn-btn-outline" style="border-color: #64748b; color: #475569; margin-top: 12px; margin-bottom: 6px; font-size: 13px; padding: 9px 10px;">
            🔍 Diagnoza DOM (Rozwiązywanie problemów)
        </button>
        <div id="cn-diag-container" style="display: none; background: #0f172a; color: #e2e8f0; padding: 10px; border-radius: 10px; font-family: ui-monospace, Menlo, Monaco, monospace; font-size: 11px; max-height: 200px; overflow-y: auto; margin-bottom: 8px; word-break: break-all; white-space: pre-wrap;"></div>
        <button id="cn-btn-copy-diag" class="cn-b" style="display: none; background: #334155; font-size: 12px; padding: 10px; margin-bottom: 10px;">📋 Kopiuj raport diagnozy do schowka</button>

        <div class="cn-ft">
            Współautorzy: Piotr M 🚂, Thundo, Gemini<br>
            Wersja aplikacji: v${CURRENT_VERSION}
        </div>
    `;
    document.body.appendChild(box);

    // --- 4. LOGIKA APLIKACJI ---
    let totalMinutes = 0, totalBreakMinutes = 0, totalWorkMinutes = 0;
    let reasonsLoaded = false, checkedForUpdate = false;
    let pendingDelays = [];

    const isNewerVersion = (remote, current) => {
        const r = String(remote).split('.').map(Number);
        const c = String(current).split('.').map(Number);
        for (let i = 0; i < Math.max(r.length, c.length); i++) {
            const rVal = r[i] || 0;
            const cVal = c[i] || 0;
            if (rVal > cVal) return true;
            if (rVal < cVal) return false;
        }
        return false;
    };

    const checkForUpdates = async () => {
        try {
            const response = await fetch(SCRIPT_URL + '?t=' + new Date().getTime());
            if (!response.ok) return;
            const text = await response.text();
            const versionMatch = text.match(/@version\s+([0-9.]+)/);
            if (versionMatch && versionMatch[1]) {
                const remoteVersion = versionMatch[1];
                if (isNewerVersion(remoteVersion, CURRENT_VERSION)) {
                    const head = document.querySelector('.cn-head');
                    if (head && !document.getElementById('cn-update-notice')) {
                        const notice = document.createElement('div');
                        notice.id = 'cn-update-notice';
                        notice.innerHTML = `<span class="material-icons" style="font-size: 18px;">system_update</span> Dostępna aktualizacja (v${remoteVersion})! Kliknij tutaj.`;
                        notice.onclick = () => window.open(SCRIPT_URL, '_blank');
                        head.insertAdjacentElement('afterend', notice);
                    }
                }
            }
        } catch (error) {}
    };

    const closeBox = () => {
        box.classList.remove('open');
        backdrop.classList.remove('open');
    };
    function toggleBoxOpen() {
        const willOpen = !box.classList.contains('open');
        box.classList.toggle('open', willOpen);
        backdrop.classList.toggle('open', willOpen);
        if (willOpen) {
            updateCommentCounter();
            refreshHarmoBridgeUI();
        }
        if (!checkedForUpdate) { checkForUpdates(); checkedForUpdate = true; }
    }
    const closeBtn = box.querySelector('.cn-x');
    if (closeBtn) {
        closeBtn.onclick = closeBox;
        closeBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); closeBox(); } });
    }
    backdrop.onclick = closeBox;

    // Pobranie wszystkich dostępnych dokumentów (w tym z ramek iframe)
    const getAllDocuments = () => {
        const docs = [document];
        const visit = (doc) => {
            try {
                const iframes = doc.querySelectorAll('iframe');
                iframes.forEach(iframe => {
                    try {
                        const iDoc = iframe.contentDocument;
                        if (iDoc && iDoc.body && !docs.includes(iDoc)) {
                            docs.push(iDoc);
                            visit(iDoc);
                        }
                    } catch (e) {}
                });
            } catch (e) {}
        };
        visit(document);
        return docs;
    };

    const getActualTime = (container) => {
        if (!container) return null;
        const timeInput = container.querySelector('input[type="time"].actual-duty-time-field-input, input[type="time"]');
        if (timeInput && timeInput.value) return timeInput.value;
        const textInput = container.querySelector('input.actual-duty-time-field-input:not([type="hidden"]), input:not([type="hidden"])');
        if (textInput && textInput.value) { const match = textInput.value.match(/\d{1,2}:\d{2}/); if (match) return match[0]; }
        const valEl = container.querySelector('[data-cy="ivu-labeled-text-value"]');
        if (valEl) {
            const vInput = valEl.querySelector('input:not([type="hidden"])');
            if (vInput && vInput.value) { const match = vInput.value.match(/\d{1,2}:\d{2}/); if (match) return match[0]; }
            const match = valEl.textContent.match(/\d{1,2}:\d{2}/);
            if (match) return match[0];
        }
        const changedLabel = container.querySelector('.changed-label');
        if (changedLabel && changedLabel.textContent) { const match = changedLabel.textContent.match(/\d{1,2}:\d{2}/); if (match) return match[0]; }
        const anyMatch = container.textContent.match(/\d{1,2}:\d{2}/);
        if (anyMatch) return anyMatch[0];
        return null;
    };

    // Ekstrakcja prawidłowych godzin kolejowych z tekstu (godziny 00-29, minuty 00-59)
    const extractTimesFromText = (text) => {
        if (!text) return null;
        const rangeMatch = text.match(/([01]?\d|2[0-9]):([0-5]\d)\s*[-–—/]\s*([01]?\d|2[0-9]):([0-5]\d)/);
        if (rangeMatch) return { start: rangeMatch[1] + ":" + rangeMatch[2], end: rangeMatch[3] + ":" + rangeMatch[4] };
        const matches = text.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/g);
        if (matches && matches.length >= 2) {
            return { start: matches[0], end: matches[1] };
        }
        return null;
    };

    // Oczyszczanie tekstu nazwy czynności z etykiet i ikon IVU
    const cleanActivityTypeName = (rawText) => {
        if (!rawText) return "";
        return rawText
            .replace(/\bTyp\s*\*?:?/gi, '')
            .replace(/\bexpand_more\b/gi, '')
            .replace(/\bexpand_less\b/gi, '')
            .replace(/\barrow_drop_down\b/gi, '')
            .replace(/\bselect-input\b/gi, '')
            .replace(/\bmaterial-icons\b/gi, '')
            .replace(/^[*\s:.-]+/, '')
            .replace(/[\n\r\t]+/g, ' ')
            .trim();
    };

    // Rozpoznanie reguły czynności z tekstu (nagłówek, etykieta lub treść kafelka)
    const detectActivityRuleFromText = (text) => {
        if (!text) return null;
        const norm = text.toLowerCase();
        for (const key of Object.keys(COMPONENT_RULES)) {
            const ruleName = COMPONENT_RULES[key].name.toLowerCase();
            if (norm.includes(ruleName) || (norm.includes(key) && key.length >= 4)) {
                return { rule: COMPONENT_RULES[key], id: key, name: COMPONENT_RULES[key].name };
            }
        }
        if (norm.includes('objęcie pociągu') || norm.includes('przyjęcie pojazdu') || norm.includes('objecie')) {
            return { rule: { name: "DK Objęcie pociągu", limit: 20 }, id: "11239", name: "DK Objęcie pociągu" };
        }
        if (norm.includes('przekazanie pociągu') || norm.includes('zdanie pojazdu') || norm.includes('przekazanie')) {
            return { rule: { name: "DK Przekazanie pociągu", limit: 10 }, id: "11240", name: "DK Przekazanie pociągu" };
        }
        if (norm.includes('próba hamulca') || norm.includes('proba hamulca')) {
            return { rule: { name: "DK Próba hamulca", limit: null }, id: "11245", name: "DK Próba hamulca" };
        }
        if (norm.includes('kierownik manewrów') || norm.includes('prace manewrowe') || norm.includes('manewry')) {
            return { rule: { name: "DK Kierownik manewrów", limit: null }, id: "11322", name: "DK Kierownik manewrów" };
        }
        if (norm.includes('przerwa')) {
            return { rule: null, id: null, name: "Przerwa" };
        }
        return null;
    };

    // --- PARSER CZYNNOŚCI (OBSŁUGA STAREGO I NOWEGO UKŁADU IVU Z data-cy) ---
    const parseFieldContainer = (container) => {
        if (!container) return null;
        const labelEl = container.querySelector('[data-cy="ivu-labeled-text-label"]');
        const valueEl = container.querySelector('[data-cy="ivu-labeled-text-value"]') || container;

        const label = labelEl ? labelEl.textContent.trim() : "";
        const labelLower = label.toLowerCase();

        let value = "";
        let input = valueEl.querySelector('input, select');
        if (input && input.getAttribute('type') === 'hidden') {
            input = null;
        }
        if (input && input.value !== undefined && input.value !== "") {
            value = input.value.trim();
        } else {
            const changed = valueEl.querySelector('.changed-label');
            value = changed ? changed.textContent.trim() : valueEl.textContent.trim();
        }

        const id = input?.getAttribute('data-val') || input?.getAttribute('data-id') || container.getAttribute('data-id') || null;

        return {
            container,
            label,
            labelLower,
            value,
            input: input || null,
            id
        };
    };

    const isStartTimeField = (f) => {
        if (!f || !f.value) return false;
        const hasTime = /\b([01]?\d|2[0-9]):[0-5]\d\b/.test(f.value);
        if (!hasTime) return false;
        const l = f.labelLower;
        if (l.includes('koniec') || l.includes('zakończ') || l.includes('stop') || l.includes('czas do') || l === 'do' || l === 'do:') {
            return false;
        }
        return l.includes('początek') || l.includes('rozpoczęcie') || l.includes('start') ||
               l.includes('czas od') || l === 'od' || l === 'od:' || l.includes('od godz') ||
               l.includes('rozp.') || l.includes('godz') || l.includes('czas') || l.includes('plan') ||
               l.includes('rzecz') || l.includes('wyk');
    };

    const isEndTimeField = (f) => {
        if (!f || !f.value) return false;
        const hasTime = /\b([01]?\d|2[0-9]):[0-5]\d\b/.test(f.value);
        if (!hasTime) return false;
        const l = f.labelLower;
        if (l.includes('początek') || l.includes('rozpoczęcie') || l.includes('start') || l.includes('czas od') || l === 'od' || l === 'od:') {
            return false;
        }
        return l.includes('koniec') || l.includes('zakończenie') || l.includes('stop') ||
               l.includes('czas do') || l === 'do' || l === 'do:' || l.includes('do godz') ||
               l.includes('zakończ.');
    };

    const isTimeRangeField = (f) => {
        if (!f || !f.value) return false;
        return /([01]?\d|2[0-9]):[0-5]\d\s*[-–—/]\s*([01]?\d|2[0-9]):[0-5]\d/.test(f.value);
    };

    const isActivityTypeField = (f) => {
        if (!f || !f.value) return false;
        const l = f.labelLower;
        if (l.includes('typ załogi') && !f.value.toLowerCase().includes('manewrowe')) return false;
        if (l.includes('czynność') || l.includes('zadanie') || l.includes('rodzaj') ||
            l.includes('element') || l === 'typ' || l.includes('nazwa')) {
            return true;
        }
        const v = f.value.toLowerCase();
        return Object.keys(COMPONENT_RULES).some(k => v.includes(COMPONENT_RULES[k].name.toLowerCase())) ||
               v.includes('objęcie pociągu') || v.includes('przyjęcie pojazdu') ||
               v.includes('przekazanie pociągu') || v.includes('zdanie pojazdu') ||
               v.includes('próba hamulca') || v.includes('kierownik manewrów') ||
               v.includes('prace manewrowe') || v.includes('przerwa');
    };

    const parseAllActivities = () => {
        const activities = [];
        const docs = getAllDocuments();

        // 1. Nowoczesna architektura IVU.pad (Angular/Tailwind): [data-cy="actual-duty-detail-component-container"]
        docs.forEach(doc => {
            const compContainers = Array.from(doc.querySelectorAll(
                '[data-cy="actual-duty-detail-component-container"], [data-cy*="component-container"]'
            )).filter(el => !el.closest('#cn-box, #userscripts-cn-float-btn'));

            if (compContainers.length === 0) return;

            compContainers.forEach((comp, idx) => {
                const typeContainer = comp.querySelector('[data-cy="actual-duty-detail-component-type"], [data-cy*="component-type"]');
                const startContainer = comp.querySelector('[data-cy="actual-duty-detail-component-start-time"], [data-cy*="component-start-time"], [data-cy*="start-time"]');
                const endContainer = comp.querySelector('[data-cy="actual-duty-detail-component-end-time"], [data-cy*="component-end-time"], [data-cy*="end-time"]');

                let name = "";
                let id = null;

                // Odczyt nazwy/typu czynności (Angular 21 IVU.pad: button[data-cy="select-input"] lub tryb podglądu ivu-labeled-text-value)
                let rawTypeName = "";
                if (typeContainer) {
                    const selectBtn = typeContainer.querySelector('button[data-cy="select-input"], [data-cy="select-input"]:not(select):not(input)');
                    if (selectBtn && selectBtn.textContent.trim()) {
                        rawTypeName = selectBtn.textContent.trim();
                        id = selectBtn.getAttribute('data-val') || selectBtn.getAttribute('data-id') || null;
                    }
                    if (!rawTypeName) {
                        const sel = typeContainer.querySelector('select, [data-cy="select-input"] select');
                        if (sel) {
                            const opt = sel.options && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
                            const optText = opt ? (opt.text || opt.innerText || "").trim() : "";
                            rawTypeName = optText || sel.value || "";
                            id = sel.value || null;
                        }
                    }
                    if (!rawTypeName) {
                        const inp = typeContainer.querySelector('input:not([type="hidden"]), [data-cy="select-input"] input');
                        if (inp) {
                            rawTypeName = (inp.value || inp.getAttribute('placeholder') || "").trim();
                            id = inp.getAttribute('data-val') || inp.getAttribute('data-id') || null;
                        }
                    }
                    if (!rawTypeName) {
                        const labeledVal = typeContainer.querySelector('[data-cy="ivu-labeled-text-value"]');
                        if (labeledVal && labeledVal.textContent.trim()) {
                            rawTypeName = labeledVal.textContent.trim();
                        }
                    }
                    if (!rawTypeName) {
                        let clone = null;
                        try { clone = typeContainer.cloneNode(true); } catch(e){}
                        if (clone) {
                            clone.querySelectorAll('label, [data-cy*="label"], [class*="label"], [data-cy="ivu-select-input-error"], [data-cy*="error"], mat-icon, i, .material-icons, [class*="icon"]').forEach(el => el.remove());
                            rawTypeName = clone.textContent.trim();
                        } else {
                            rawTypeName = typeContainer.textContent.trim();
                        }
                    }
                }

                name = cleanActivityTypeName(rawTypeName);

                // Dopasowanie reguły kolejowej (najpierw z czystej nazwy czynności, fallback na kontener bez komentarza)
                if (id && COMPONENT_RULES[id]) {
                    name = COMPONENT_RULES[id].name;
                } else {
                    let detected = detectActivityRuleFromText(name);
                    if (!detected && !name) {
                        let compClone = null;
                        try { compClone = comp.cloneNode(true); } catch(e){}
                        if (compClone) {
                            compClone.querySelectorAll('[data-cy*="comment"], textarea, [data-cy*="error"]').forEach(el => el.remove());
                            detected = detectActivityRuleFromText(compClone.textContent);
                        }
                    }
                    if (detected) {
                        if (!detected.rule && detected.name === "Przerwa") {
                            if (!name) name = detected.name;
                        } else if (detected.name) {
                            name = detected.name;
                        }
                        id = detected.id;
                    }
                }

                if (!name || name === "Typ *" || name === "Typ") {
                    name = `Czynność ${activities.length + 1}`;
                }

                // Odczyt czasu rozpoczęcia (start)
                let startStr = null;
                let startEl = null;
                if (startContainer) {
                    const inp = startContainer.querySelector('input:not([type="hidden"]), [data-cy="time-input"] input, input[type="time"]');
                    if (inp) {
                        startEl = inp;
                        const v = String(inp.value || '').trim();
                        if (v) {
                            const m = v.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                            if (m) startStr = m[0];
                        }
                    }
                    if (!startStr) {
                        const m = startContainer.textContent.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                        if (m) startStr = m[0];
                    }
                }

                // Odczyt czasu zakończenia (end)
                let endStr = null;
                let endEl = null;
                if (endContainer) {
                    const inp = endContainer.querySelector('input:not([type="hidden"]), [data-cy="time-input"] input, input[type="time"]');
                    if (inp) {
                        endEl = inp;
                        const v = String(inp.value || '').trim();
                        if (v) {
                            const m = v.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                            if (m) endStr = m[0];
                        }
                    }
                    if (!endStr) {
                        const m = endContainer.textContent.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                        if (m) endStr = m[0];
                    }
                }

                // Fallback na godziny wewnątrz kontenera czynności (np. zakres 06:00 - 06:20)
                if (!startStr || !endStr) {
                    const times = extractTimesFromText(comp.textContent);
                    if (times) {
                        if (!startStr) startStr = times.start;
                        if (!endStr) endStr = times.end;
                    }
                }

                if (startStr && endStr) {
                    if (/^\d:\d{2}$/.test(startStr)) startStr = "0" + startStr;
                    if (/^\d:\d{2}$/.test(endStr)) endStr = "0" + endStr;

                    activities.push({
                        index: activities.length,
                        name: name || `Czynność ${activities.length + 1}`,
                        id: id || null,
                        startStr,
                        endStr,
                        startEl,
                        endEl,
                        element: comp
                    });
                }
            });
        });

        if (activities.length > 0) return activities;

        // 1b. Widok szczegółów służby z Planu służby (/mbweb/duty-detail/*): [data-cy="allocation-detail-row-frame-container"]
        docs.forEach(doc => {
            const detailRows = Array.from(doc.querySelectorAll('[data-cy="allocation-detail-row-frame-container"]'))
                .filter(el => !el.closest('#cn-box, #userscripts-cn-float-btn'));
            if (detailRows.length === 0) return;

            detailRows.forEach((row, idx) => {
                const typeEl = row.querySelector('[data-cy="allocation-detail-row-frame-values-display-type"]');
                const startElNode = row.querySelector('[data-cy="allocation-detail-row-frame-start-time"]');
                const endElNode = row.querySelector('[data-cy="allocation-detail-row-frame-end-time"]');

                let name = typeEl ? cleanActivityTypeName(typeEl.textContent) : "";
                let id = null;

                const detected = detectActivityRuleFromText(name);
                if (detected) {
                    if (detected.rule && detected.name) {
                        name = detected.name;
                        id = detected.id;
                    } else if (!name && detected.name) {
                        name = detected.name;
                    }
                }

                const startMatch = startElNode?.textContent?.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                const endMatch = endElNode?.textContent?.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                let startStr = startMatch ? startMatch[0] : null;
                let endStr = endMatch ? endMatch[0] : null;

                if (startStr && endStr) {
                    if (/^\d:\d{2}$/.test(startStr)) startStr = "0" + startStr;
                    if (/^\d:\d{2}$/.test(endStr)) endStr = "0" + endStr;

                    activities.push({
                        index: activities.length,
                        name: name || `Czynność ${idx + 1}`,
                        id: id || null,
                        startStr,
                        endStr,
                        startEl: null,
                        endEl: null,
                        element: row
                    });
                }
            });
        });

        if (activities.length > 0) return activities;

        // 2. Tradycyjna struktura: .component-info.list-item lub .component-info
        docs.forEach(doc => {
            const oldItems = Array.from(doc.querySelectorAll(".component-info.list-item, .component-info"))
                .filter(el => !el.closest('#cn-box, #userscripts-cn-float-btn'));
            if (oldItems && oldItems.length > 0) {
                oldItems.forEach((item, idx) => {
                    const inputType = item.querySelector('.actual-duty-component-type input');
                    const labelType = item.querySelector('.actual-duty-component-type .changed-label');
                    let id = inputType?.getAttribute('data-val');
                    let name = labelType ? labelType.textContent.trim() : (inputType ? inputType.value : "");

                    const startContainer = item.querySelector('.actual-duty-time-field-start');
                    const endContainer = item.querySelector('.actual-duty-time-field-end');

                    let startStr = getActualTime(startContainer);
                    let endStr = getActualTime(endContainer);

                    let startEl = startContainer?.querySelector('input[type="time"], input:not([type="hidden"])') || null;
                    let endEl = endContainer?.querySelector('input[type="time"], input:not([type="hidden"])') || null;

                    // Fallback na treść kafelka
                    if (!name) {
                        const detected = detectActivityRuleFromText(item.textContent);
                        if (detected) { name = detected.name; id = detected.id; }
                    }
                    if (!startStr || !endStr) {
                        const times = extractTimesFromText(item.textContent);
                        if (times) {
                            if (!startStr) startStr = times.start;
                            if (!endStr) endStr = times.end;
                        }
                    }

                    if (startStr && endStr) {
                        if (/^\d:\d{2}$/.test(startStr)) startStr = "0" + startStr;
                        if (/^\d:\d{2}$/.test(endStr)) endStr = "0" + endStr;

                        activities.push({
                            index: activities.length,
                            name: name || `Czynność ${idx + 1}`,
                            id: id || null,
                            startStr,
                            endStr,
                            startEl,
                            endEl,
                            element: item
                        });
                    }
                });
            }
        });

        if (activities.length > 0) return activities;

        // 3. Układ kart siatki Tailwind z [data-cy="ivu-labeled-text-container"]
        docs.forEach(doc => {
            const allContainers = Array.from(doc.querySelectorAll('[data-cy="ivu-labeled-text-container"]'))
                .filter(el => !el.closest('#cn-box, #userscripts-cn-float-btn'));
            if (allContainers.length === 0) return;

            const allFields = allContainers.map(parseFieldContainer).filter(Boolean);
            const cards = [];

            // Zgromadzenie unikalnych kart nadrzędnych
            allFields.forEach(f => {
                let card = f.container.closest('[data-cy*="component"], [data-cy*="duty-item"], [data-cy*="activity"], [data-cy*="card"], [data-cy*="item"], [role="listitem"], tr, li') ||
                           f.container.parentElement;
                while (card && card.parentElement && card.parentElement !== doc.body && card.parentElement.tagName !== 'HTML') {
                    if (card.querySelectorAll('[data-cy="ivu-labeled-text-container"]').length >= 2) {
                        break;
                    }
                    card = card.parentElement;
                }
                if (card && card !== doc.body && !cards.includes(card) && !card.closest('#cn-box, #userscripts-cn-float-btn')) {
                    cards.push(card);
                }
            });

            cards.forEach(card => {
                const cardContainers = Array.from(card.querySelectorAll('[data-cy="ivu-labeled-text-container"]')).map(parseFieldContainer).filter(Boolean);
                let name = "";
                let id = null;
                let startStr = null;
                let endStr = null;
                let startEl = null;
                let endEl = null;

                cardContainers.forEach(f => {
                    if (isActivityTypeField(f)) {
                        if (!name || Object.keys(COMPONENT_RULES).some(k => f.value.toLowerCase().includes(COMPONENT_RULES[k].name.toLowerCase()))) {
                            name = f.value;
                            if (f.id) id = f.id;
                        }
                    }
                    if (isStartTimeField(f)) {
                        const m = f.value.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                        if (m) {
                            if (!startStr) startStr = m[0];
                            if (f.input) startEl = f.input;
                        }
                    }
                    if (isEndTimeField(f)) {
                        const m = f.value.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                        if (m) {
                            if (!endStr) endStr = m[0];
                            if (f.input) endEl = f.input;
                        }
                    }
                    if (isTimeRangeField(f)) {
                        const m = f.value.match(/([01]?\d|2[0-9]):[0-5]\d\s*[-–—/]\s*([01]?\d|2[0-9]:[0-5]\d)/);
                        if (m) {
                            if (!startStr) startStr = m[1];
                            if (!endStr) endStr = m[2];
                        }
                    }
                });

                // Fallback na nazwę czynności z nagłówka lub pełnego tekstu kafelka
                if (!name) {
                    const detected = detectActivityRuleFromText(card.textContent);
                    if (detected) {
                        name = detected.name;
                        id = detected.id;
                    } else {
                        const headerEl = card.querySelector('h1, h2, h3, h4, h5, h6, strong, b, [class*="title"], [class*="name"], [data-cy*="title"], [data-cy*="name"]');
                        if (headerEl && headerEl.textContent.trim()) {
                            name = headerEl.textContent.trim();
                        }
                    }
                }

                // Fallback na godziny z tekstu kafelka
                if (!startStr || !endStr) {
                    const times = extractTimesFromText(card.textContent);
                    if (times) {
                        if (!startStr) startStr = times.start;
                        if (!endStr) endStr = times.end;
                    }
                }

                if (startStr && endStr) {
                    if (/^\d:\d{2}$/.test(startStr)) startStr = "0" + startStr;
                    if (/^\d:\d{2}$/.test(endStr)) endStr = "0" + endStr;

                    activities.push({
                        index: activities.length,
                        name: name || `Czynność ${activities.length + 1}`,
                        id: id || null,
                        startStr,
                        endStr,
                        startEl,
                        endEl,
                        element: card
                    });
                }
            });
        });

        if (activities.length > 0) return activities;

        // 4. Uniwersalny skaner słów kluczowych i godzin (dla dowolnej innej struktury HTML w IVU)
        docs.forEach(doc => {
            const allElements = doc.querySelectorAll('div, tr, li, article, section');
            const matchedCards = [];

            allElements.forEach(el => {
                if (el.closest('#cn-box, #userscripts-cn-float-btn')) return;
                if (el.children.length > 15) return;

                const text = el.textContent;
                const detected = detectActivityRuleFromText(text);
                if (detected) {
                    const times = extractTimesFromText(text);
                    if (times) {
                        const hasDeeperMatch = Array.from(el.querySelectorAll('*')).some(child => {
                            if (child.closest('#cn-box, #userscripts-cn-float-btn')) return false;
                            return detectActivityRuleFromText(child.textContent) && extractTimesFromText(child.textContent);
                        });
                        if (!hasDeeperMatch && !matchedCards.includes(el)) {
                            matchedCards.push(el);
                            let startStr = times.start;
                            let endStr = times.end;
                            if (/^\d:\d{2}$/.test(startStr)) startStr = "0" + startStr;
                            if (/^\d:\d{2}$/.test(endStr)) endStr = "0" + endStr;

                            activities.push({
                                index: activities.length,
                                name: detected.name,
                                id: detected.id,
                                startStr,
                                endStr,
                                startEl: el.querySelector('input[type="time"], input:not([type="hidden"])') || null,
                                endEl: null,
                                element: el
                            });
                        }
                    }
                }
            });
        });

        return activities;
    };

    const isComponentElement = (el) => {
        if (!el) return false;
        return !!el.closest(
            '[data-cy="actual-duty-detail-component-comment"], ' +
            '[data-cy*="component-comment"], ' +
            '[data-cy*="component-container"], ' +
            '[data-cy*="actual-duty-detail-component"], ' +
            '.component-info, ' +
            '#cn-box, ' +
            '#userscripts-cn-float-btn'
        );
    };

    const findDutyCommentArea = (allowAutoExpand = false) => {
        const docs = getAllDocuments();
        for (const doc of docs) {
            // 1. Priorytet: Główny kontener komentarza całej służby IVU.pad: [data-cy="actual-duty-detail-comment"]
            const dutyContainer = doc.querySelector('[data-cy="actual-duty-detail-comment"]');
            if (dutyContainer) {
                if (dutyContainer.tagName === 'TEXTAREA' || (dutyContainer.tagName === 'INPUT' && dutyContainer.type !== 'hidden')) {
                    return dutyContainer;
                }
                const innerArea = dutyContainer.querySelector('textarea, [data-cy="text-area-input"] textarea, input:not([type="hidden"]), [contenteditable="true"]');
                if (innerArea) return innerArea;
            }

            // 2. Jeśli kontener nie został odnaleziony bo karta jest zwinięta, rozwiń kartę klikając wewnętrzny <button> (tylko przy akcji wstawiania i gdy ikona to expand_more)
            if (allowAutoExpand) {
                const expandWrappers = doc.querySelectorAll(
                    '[data-cy="allocation-item-card-header-expand-button"], [data-cy="allocation-item-card-footer-expand-button"], [data-cy*="footer-expand-button"], [data-cy*="footer-expand"]'
                );
                for (const wrapper of expandWrappers) {
                    const btn = wrapper.tagName === 'BUTTON' ? wrapper : wrapper.querySelector('button[data-cy="ivu-button"], button');
                    if (!btn) continue;
                    const iconTxt = (btn.querySelector('mat-icon, [data-cy="ivu-button-icon"], .material-icons')?.textContent || "").trim().toLowerCase();
                    const ariaExpanded = btn.getAttribute('aria-expanded') || wrapper.getAttribute('aria-expanded');
                    // Nigdy nie klikaj, gdy karta jest już rozwinięta (expand_less lub aria-expanded="true")
                    if (iconTxt === 'expand_less' || ariaExpanded === 'true') continue;
                    if (iconTxt === 'expand_more' || ariaExpanded === 'false') {
                        try {
                            btn.click();
                            const afterExpand = doc.querySelector('[data-cy="actual-duty-detail-comment"] textarea, [data-cy="actual-duty-detail-comment"] input:not([type="hidden"])');
                            if (afterExpand) return afterExpand;
                        } catch(e) {}
                    }
                }
            }

            // 3. Wyszukiwanie kontenerów komentarza służby z wykluczeniem pól pojedynczych czynności
            const candidateContainers = Array.from(doc.querySelectorAll(
                '[data-cy="actual-duty-detail-comment"], [data-cy*="duty-detail-comment"], [data-cy*="allocation-comment"], [data-cy="actual-duty-comment"]'
            )).filter(el => !isComponentElement(el));

            for (const cont of candidateContainers) {
                if (cont.tagName === 'TEXTAREA' || (cont.tagName === 'INPUT' && cont.getAttribute('type') !== 'hidden')) {
                    return cont;
                }
                const inner = cont.querySelector('textarea, input:not([type="hidden"]), [contenteditable="true"]');
                if (inner) return inner;
            }

            // 4. Szukanie w kontenerach typu Labeled Text (z etykietą Komentarz / Uwagi), wykluczając czynności
            const labeledContainers = doc.querySelectorAll('[data-cy="ivu-labeled-text-container"]');
            for (const container of labeledContainers) {
                if (isComponentElement(container)) continue;
                const label = container.querySelector('[data-cy="ivu-labeled-text-label"]');
                if (label) {
                    const txt = label.textContent.trim().toLowerCase();
                    if (txt.includes('komentarz') || txt.includes('uwagi') || txt.includes('opis')) {
                        const area = container.querySelector('textarea, input:not([type="hidden"]), [data-cy="ivu-labeled-text-value"] textarea, [data-cy="ivu-labeled-text-value"] input');
                        if (area) return area;
                    }
                }
            }

            // 5. Bezpośrednie selektory CSS (np. klasyczne IVU) z gwarancją, że pole nie należy do pojedynczej czynności
            const directSelectors = [
                'textarea[data-cy="actual-duty-detail-comment"]',
                '[data-cy="actual-duty-detail-comment"] textarea',
                'textarea#comment',
                'textarea[name*="comment"]',
                'textarea[id*="comment"]',
                '#comment',
                '[name="comment"]'
            ];
            for (const sel of directSelectors) {
                try {
                    const el = doc.querySelector(sel);
                    if (el && !isComponentElement(el)) return el;
                } catch(e) {}
            }

            // 6. Ostatnia deska ratunku: dowolny <textarea> w dokumencie NIE należący do czynności (bierzemy ostatni - na dole służby)
            const allTextareas = Array.from(doc.querySelectorAll('textarea, [contenteditable="true"]'))
                .filter(t => !isComponentElement(t));
            if (allTextareas.length > 0) {
                return allTextareas[allTextareas.length - 1];
            }
        }
        return null;
    };

    const runDiagnostics = () => {
        const diagContainer = document.getElementById('cn-diag-container');
        const copyBtn = document.getElementById('cn-btn-copy-diag');
        if (!diagContainer) return "";

        const docs = getAllDocuments();
        const report = {
            wersjaSkryptu: CURRENT_VERSION,
            dataRaportu: new Date().toISOString(),
            url: window.location.href,
            tytulStrony: document.title,
            liczbaDokumentow: docs.length,
            ramkiIframe: Array.from(document.querySelectorAll('iframe')).map((f, i) => {
                let dostepna = false;
                try { dostepna = !!(f.contentDocument && f.contentDocument.body); } catch(e){}
                return { nr: i + 1, id: f.id || null, src: f.src || null, dostepna };
            }),
            liczbaElementowActualDutyComponentContainer: 0,
            liczbaElementowDutyDetailRow: 0,
            liczbaElementowComponentInfo: 0,
            liczbaElementowDataCyContainer: 0,
            wykryteAtrybutyDataCy: [],
            probkaWykrytychPolDataCy: [],
            probkaKomponentowActualDuty: [],
            diagnozaPolaKomentarza: [],
            wykryteSlowaKluczowe: [],
            probkaGodzin: [],
            wynikParseraCzynnosci: []
        };

        const dataCySet = new Set();
        const timeSet = new Set();
        const keywordSet = new Set();

        docs.forEach(doc => {
            report.liczbaElementowComponentInfo += doc.querySelectorAll('.component-info').length;
            report.liczbaElementowDutyDetailRow += doc.querySelectorAll('[data-cy="allocation-detail-row-frame-container"]').length;

            doc.querySelectorAll('[data-cy]').forEach(el => {
                if (el.closest('#cn-box, #userscripts-cn-float-btn')) return;
                const a = el.getAttribute('data-cy');
                if (a) dataCySet.add(a);
            });

            // Komponenty nowej architektury IVU.pad
            const compContainers = Array.from(doc.querySelectorAll(
                '[data-cy="actual-duty-detail-component-container"], [data-cy*="component-container"]'
            )).filter(el => !el.closest('#cn-box, #userscripts-cn-float-btn'));

            report.liczbaElementowActualDutyComponentContainer += compContainers.length;
            compContainers.forEach((comp, idx) => {
                if (idx < 25) {
                    const typeEl = comp.querySelector('[data-cy*="component-type"]');
                    const startEl = comp.querySelector('[data-cy*="component-start-time"], [data-cy*="start-time"]');
                    const endEl = comp.querySelector('[data-cy*="component-end-time"], [data-cy*="end-time"]');

                    let typ = null;
                    if (typeEl) {
                        const selBtn = typeEl.querySelector('button[data-cy="select-input"]');
                        const labeledVal = typeEl.querySelector('[data-cy="ivu-labeled-text-value"]');
                        const rawT = selBtn?.textContent?.trim() || typeEl.querySelector('select, input')?.value || labeledVal?.textContent?.trim() || cleanActivityTypeName(typeEl.textContent);
                        typ = cleanActivityTypeName(rawT);
                    }
                    let start = startEl ? (startEl.querySelector('input')?.value || startEl.textContent.trim()) : null;
                    let end = endEl ? (endEl.querySelector('input')?.value || endEl.textContent.trim()) : null;

                    report.probkaKomponentowActualDuty.push({
                        nr: idx + 1,
                        typ,
                        start,
                        end,
                        czyJestStartInput: !!startEl?.querySelector('input'),
                        czyJestEndInput: !!endEl?.querySelector('input')
                    });
                }
            });

            // Kontenery z etykietami
            const containers = Array.from(doc.querySelectorAll('[data-cy="ivu-labeled-text-container"]'))
                .filter(el => !el.closest('#cn-box, #userscripts-cn-float-btn'));
            report.liczbaElementowDataCyContainer += containers.length;
            containers.forEach((c, i) => {
                if (i < 25) {
                    const l = c.querySelector('[data-cy="ivu-labeled-text-label"]')?.textContent?.trim() || "(brak label)";
                    const v = c.querySelector('[data-cy="ivu-labeled-text-value"]')?.textContent?.trim() || "(brak value)";
                    report.probkaWykrytychPolDataCy.push({ etykieta: l, wartosc: v });
                }
            });

            // Wyciąganie słów kluczowych i godzin z czystego tekstu (bez #cn-box)
            if (doc.body) {
                const clone = doc.body.cloneNode(true);
                const ignoreEls = clone.querySelectorAll('#cn-box, #userscripts-cn-float-btn, script, style');
                ignoreEls.forEach(e => e.remove());
                const cleanTxt = clone.textContent.toLowerCase();

                ['objęcie', 'przekazanie', 'próba hamulca', 'kierownik manewrów', 'prace manewrowe', 'przerwa', 'załoga', 'kp', 'kd', 'pociąg'].forEach(kw => {
                    if (cleanTxt.includes(kw)) keywordSet.add(kw);
                });

                const times = cleanTxt.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/g) || [];
                times.slice(0, 20).forEach(t => timeSet.add(t));
            }

            // Diagnostyka pól komentarza
            const commentCandidates = Array.from(doc.querySelectorAll(
                '[data-cy*="comment"], [data-cy="text-area-input"], textarea'
            )).filter(el => !el.closest('#cn-box, #userscripts-cn-float-btn'));

            commentCandidates.slice(0, 10).forEach((el, idx) => {
                report.diagnozaPolaKomentarza.push({
                    nr: idx + 1,
                    tagName: el.tagName,
                    dataCy: el.getAttribute('data-cy'),
                    id: el.id || null,
                    name: el.getAttribute('name') || null,
                    placeholder: el.getAttribute('placeholder') || null,
                    dzieciTextareaLubInput: el.querySelectorAll('textarea, input').length
                });
            });
        });

        report.wykryteAtrybutyDataCy = Array.from(dataCySet);
        report.wykryteSlowaKluczowe = Array.from(keywordSet);
        report.probkaGodzin = Array.from(timeSet);
        report.wynikParseraCzynnosci = parseAllActivities().map(a => ({
            nazwa: a.name,
            id: a.id,
            start: a.startStr,
            end: a.endStr,
            czyMaInputyDoEdycji: !!(a.startEl && a.endEl)
        }));

        const foundDutyComment = findDutyCommentArea();
        report.znalezioneDocelowePoleKomentarza = foundDutyComment ? {
            tagName: foundDutyComment.tagName,
            dataCy: foundDutyComment.getAttribute('data-cy'),
            rodzicDataCy: foundDutyComment.parentElement ? foundDutyComment.parentElement.getAttribute('data-cy') : null,
            dziadekDataCy: foundDutyComment.parentElement?.parentElement ? foundDutyComment.parentElement.parentElement.getAttribute('data-cy') : null,
            czyWewnatrzCzynnosci: isComponentElement(foundDutyComment),
            aktualnaWartosc: (foundDutyComment.value || foundDutyComment.textContent || "").slice(0, 80)
        } : "Brak (nie wykryto pola komentarza służby)";

        const jsonFormatted = JSON.stringify(report, null, 2);
        diagContainer.textContent = jsonFormatted;
        diagContainer.style.display = 'block';
        if (copyBtn) copyBtn.style.display = 'block';
        return jsonFormatted;
    };

    const calculate = () => {
        const activities = parseAllActivities();
        const listContainer = document.getElementById('cn-l');
        listContainer.innerHTML = "";

        totalMinutes = 0; totalBreakMinutes = 0; totalWorkMinutes = 0;
        let firstStartTime = null, currentShiftEnd = null;

        if (activities.length === 0) {
            listContainer.innerHTML = `
                <div class="cn-item" style="border-left-color: #ef4444; background: #fef2f2;">
                    <b style="color: #991b1b;">⚠️ Nie wykryto czynności na stronie</b><br>
                    <small style="color: #7f1d1d;">Upewnij się, że wykaz lub karta pracy jest otwarta. Kliknij poniżej <b>„🔍 Diagnoza DOM”</b>, aby zobaczyć i skopiować raport struktury strony.</small>
                </div>`;
            document.getElementById('cn-res-n').innerText = `Czas Niebezp.: 0 min`;
            document.getElementById('cn-res-work').innerText = `Czas pracy: 0:00`;
            document.getElementById('cn-res-break').innerText = `Przerwa: 0 min`;
            runDiagnostics();
            return;
        }

        activities.forEach(act => {
            const currentName = act.name;
            const id = act.id;
            const startStr = act.startStr;
            const endStr = act.endStr;

            const s = timeToMin(startStr);
            let e = timeToMin(endStr);
            let duration = e - s;
            if (duration < 0) { duration += 1440; e += 1440; }

            if (firstStartTime === null) {
                firstStartTime = s; currentShiftEnd = s + duration;
            } else {
                let adjustedStart = s;
                while (adjustedStart < currentShiftEnd - 1440) adjustedStart += 1440;
                if (adjustedStart < firstStartTime) adjustedStart += 1440;
                let adjustedEnd = adjustedStart + duration;
                if (adjustedEnd > currentShiftEnd) currentShiftEnd = adjustedEnd;
            }

            if (currentName.toLowerCase().includes('przerwa')) totalBreakMinutes += duration;

            let rule = COMPONENT_RULES[id];
            if (!rule) {
                const normCurrent = currentName.toLowerCase().trim();
                const foundKey = Object.keys(COMPONENT_RULES).find(key => {
                    const ruleName = COMPONENT_RULES[key].name.toLowerCase().trim();
                    return normCurrent && normCurrent.includes(ruleName);
                });
                if (foundKey) {
                    rule = COMPONENT_RULES[foundKey];
                } else if (normCurrent.includes('objęcie pociągu') || normCurrent.includes('przyjęcie pojazdu') || normCurrent.includes('objecie')) {
                    rule = { name: currentName || "Objęcie pociągu / Przyjęcie pojazdu", limit: 20 };
                } else if (normCurrent.includes('przekazanie pociągu') || normCurrent.includes('zdanie pojazdu') || normCurrent.includes('przekazanie')) {
                    rule = { name: currentName || "Przekazanie pociągu / Zdanie pojazdu", limit: 10 };
                } else if (normCurrent.includes('próba hamulca') || normCurrent.includes('proba hamulca')) {
                    rule = { name: currentName || "DK Próba hamulca", limit: null };
                } else if (normCurrent.includes('kierownik manewrów') || normCurrent.includes('prace manewrowe') || normCurrent.includes('manewry')) {
                    rule = { name: currentName || "DK Kierownik manewrów", limit: null };
                }
            }

            if (rule) {
                const counted = rule.limit ? Math.min(duration, rule.limit) : duration;
                totalMinutes += counted;
                listContainer.innerHTML += `<div class="cn-item"><b>${startStr} - ${endStr}</b>: ${counted} min<br><small>${rule.name}</small></div>`;
            } else {
                listContainer.innerHTML += `<div class="cn-item" style="border-left-color: #94a3b8; opacity: 0.85;"><b>${startStr} - ${endStr}</b>: ${duration} min<br><small>${currentName}</small></div>`;
            }
        });

        if (firstStartTime !== null && currentShiftEnd !== null) totalWorkMinutes = currentShiftEnd - firstStartTime;

        const formatHM = (mins) => {
            const h = Math.floor(mins / 60);
            return `${h}:${(mins % 60).toString().padStart(2, '0')}`;
        };

        document.getElementById('cn-res-n').innerText = `Czas Niebezp.: ${totalMinutes} min`;
        document.getElementById('cn-res-work').innerText = `Czas pracy: ${formatHM(totalWorkMinutes)}`;
        document.getElementById('cn-res-break').innerText = `Przerwa: ${totalBreakMinutes} min`;
        updateCommentCounter();
        refreshHarmoBridgeUI();

        if (totalMinutes === 0 && activities.length > 0) {
            listContainer.innerHTML += `
                <div class="cn-item" style="border-left-color: #f59e0b; background: #fffbeb;">
                    <b>⚠️ Naliczono 0 min niebezpiecznych</b><br>
                    <small>Wykryto ${activities.length} czynności, ale żadna nie pasowała do reguł Czasu Niebezpiecznego. Sprawdź <b>„🔍 Diagnoza DOM”</b> poniżej.</small>
                </div>`;
            runDiagnostics();
        }
    };

    // --- 5. LOGIKA FORMULARZA OPÓŹNIEŃ I KOMENTARZY ---
    const loadReasons = async () => {
        const select = document.getElementById('cn-del-rs');
        try {
            const response = await fetch(REASONS_JSON_URL + '?t=' + new Date().getTime());
            if (!response.ok) return;
            const data = await response.json();
            data.forEach(reason => {
                const opt = document.createElement('option');
                opt.value = reason;
                opt.innerText = reason;
                select.appendChild(opt);
            });
            const customOpt = document.createElement('option');
            customOpt.value = "CUSTOM";
            customOpt.innerText = "➕ Inna (wpisz ręcznie)...";
            select.appendChild(customOpt);
        } catch (error) {}
    };

    // Ustawienie wartości kompatybilne z Angular Reactive Forms / React / Plain DOM
    const setNativeFormValue = (element, value) => {
        if (!element) return;
        if (element.tagName === 'TEXTAREA' || element.tagName === 'INPUT') {
            try {
                let proto = element;
                let desc = null;
                while (proto) {
                    desc = Object.getOwnPropertyDescriptor(proto, 'value');
                    if (desc && desc.set) break;
                    proto = Object.getPrototypeOf(proto);
                }
                if (desc && desc.set) {
                    desc.set.call(element, value);
                } else {
                    element.value = value;
                }
            } catch(e) {
                element.value = value;
            }
        } else if (element.isContentEditable) {
            element.innerText = value;
        } else {
            element.value = value;
        }
    };

    const getCommentMaxLength = (commentArea) => {
        const attrVal = commentArea ? parseInt(commentArea.getAttribute('maxlength'), 10) : NaN;
        return (!isNaN(attrVal) && attrVal > 0) ? attrVal : DEFAULT_COMMENT_MAX_LENGTH;
    };

    const buildUpdatedComment = (commentArea, delaysList) => {
        const currentText = commentArea ? (commentArea.value || commentArea.textContent || "").trim() : "";
        let textWithoutN = currentText.replace(/N:\s*\d+m/g, "").trim();

        delaysList.forEach(d => {
            if (d && !textWithoutN.includes(d)) {
                textWithoutN = textWithoutN ? `${textWithoutN}\n${d}` : d;
            }
        });

        const finalN = `N: ${totalMinutes}m`;
        return textWithoutN ? `${finalN}\n${textWithoutN}` : finalN;
    };

    const updateCommentCounter = () => {
        const counterEl = document.getElementById('cn-comment-counter');
        if (!counterEl) return;

        const commentArea = findDutyCommentArea(false);
        const maxLen = getCommentMaxLength(commentArea);
        const nr = document.getElementById('cn-del-nr')?.value?.trim() || "";
        const previewDelays = [...pendingDelays];
        if (nr) {
            const draftTxt = getCurrentDelayDraft();
            if (draftTxt) previewDelays.push(draftTxt);
        }

        const planned = buildUpdatedComment(commentArea, previewDelays);
        const len = planned.length;
        counterEl.classList.remove('warn', 'over');
        if (len > maxLen) {
            counterEl.classList.add('over');
            counterEl.innerText = `⚠️ Komentarz służby: ${len} / ${maxLen} znaków (przekroczono limit IVU!)`;
        } else if (len >= Math.floor(maxLen * 0.85)) {
            counterEl.classList.add('warn');
            counterEl.innerText = `Komentarz służby: ${len} / ${maxLen} znaków (blisko limitu)`;
        } else {
            counterEl.innerText = `Komentarz służby: ${len} / ${maxLen} znaków`;
        }
    };

    const renderPendingDelays = () => {
        const container = document.getElementById('cn-pending-delays');
        if (pendingDelays.length === 0) {
            container.innerHTML = '';
            updateCommentCounter();
            return;
        }
        let html = '<div style="font-size:12px; font-weight:700; color:#0f172a; margin-top:8px; margin-bottom:8px;">Oczekujące wpisy na liście:</div>';
        pendingDelays.forEach((d, i) => {
            html += `<div style="display:flex; justify-content:space-between; align-items:center; background:#ffffff; border: 1px solid #cbd5e1; padding:10px 12px; border-radius:10px; margin-bottom:8px; font-size:13px; color:#1e293b; box-shadow: 0 1px 2px rgba(0,0,0,0.04);">
                        <span style="font-family: monospace; font-size: 13px; font-weight: 500;">${d}</span>
                        <span class="remove-delay" data-index="${i}" style="color:#ef4444; cursor:pointer; font-weight:bold; font-size:20px; line-height:1; padding:0 5px;">×</span>
                     </div>`;
        });
        container.innerHTML = html;
        updateCommentCounter();
    };

    document.getElementById('cn-delay-container').addEventListener('click', (e) => {
        if(e.target && e.target.classList.contains('remove-delay')) {
            const idx = parseInt(e.target.getAttribute('data-index'));
            pendingDelays.splice(idx, 1);
            renderPendingDelays();
        }
    });

    const btnDelay = document.getElementById('cn-btn-delay');
    const contDelay = document.getElementById('cn-delay-container');
    const selectReason = document.getElementById('cn-del-rs');
    const customReasonCont = document.getElementById('cn-del-custom-container');
    const customReasonInput = document.getElementById('cn-del-rs-custom');

    btnDelay.onclick = function() {
        const isExpanded = this.getAttribute('aria-expanded') === 'true';
        this.setAttribute('aria-expanded', !isExpanded);
        contDelay.style.display = !isExpanded ? 'flex' : 'none';
        if (!isExpanded && !reasonsLoaded) {
            loadReasons();
            reasonsLoaded = true;
        }
    };

    selectReason.addEventListener('change', (e) => {
        if (e.target.value === "CUSTOM") {
            customReasonCont.style.display = 'block';
            customReasonInput.focus();
        } else {
            customReasonCont.style.display = 'none';
            customReasonInput.value = '';
        }
        updatePreview();
    });

    const getCurrentDelayDraft = () => {
        const nr = document.getElementById('cn-del-nr').value.trim();
        const st = document.getElementById('cn-del-st').value.trim();
        let rs = selectReason.value;
        if (rs === 'CUSTOM') rs = customReasonInput.value.trim();
        const tm = document.getElementById('cn-del-tm').value.trim();

        let txt = '';
        if (nr) txt += `*${nr}`;
        if (st) txt += ` < ${st}>`;
        if (rs) txt += ` ${rs}`;
        if (tm) txt += ` +${tm} min`;
        return txt;
    };

    const updatePreview = () => {
        const txt = getCurrentDelayDraft();
        document.getElementById('cn-del-preview').innerText = txt ? `Podgląd: ${txt}` : 'Podgląd: (wypełnij formularz)';
        updateCommentCounter();
        return txt;
    };

    document.getElementById('cn-del-nr').addEventListener('input', updatePreview);
    document.getElementById('cn-del-st').addEventListener('input', updatePreview);
    customReasonInput.addEventListener('input', updatePreview);
    document.getElementById('cn-del-tm').addEventListener('input', updatePreview);

    document.getElementById('cn-btn-add-to-list').onclick = (e) => {
        e.preventDefault();
        const txt = updatePreview();
        const nr = document.getElementById('cn-del-nr').value.trim();
        if(!nr) {
            alert('Wpisz numer pociągu, aby dodać do listy!');
            document.getElementById('cn-del-nr').focus();
            return;
        }

        pendingDelays.push(txt.replace('Podgląd: ', ''));

        document.getElementById('cn-del-nr').value = '';
        document.getElementById('cn-del-st').value = '';
        selectReason.value = '';
        customReasonInput.value = '';
        customReasonCont.style.display = 'none';
        document.getElementById('cn-del-tm').value = '';

        updatePreview();
        renderPendingDelays();
    };

    document.getElementById('cn-btn-insert-all').onclick = function() {
        calculate();

        const delayTxt = updatePreview().replace('Podgląd: ', '');
        const isDelayFormOpen = document.getElementById('cn-delay-container').style.display === 'flex';
        const nr = document.getElementById('cn-del-nr').value.trim();

        if (nr) {
            pendingDelays.push(delayTxt);
        } else if (isDelayFormOpen && pendingDelays.length === 0 && (document.getElementById('cn-del-st').value.trim() || selectReason.value || document.getElementById('cn-del-tm').value.trim())) {
            alert('Wypełniasz formularz opóźnienia – wpisz numer pociągu (lub wyczyść formularz)!');
            document.getElementById('cn-del-nr').focus();
            return;
        }

        const commentArea = findDutyCommentArea(true);
        const maxLen = getCommentMaxLength(commentArea);
        const updatedComment = buildUpdatedComment(commentArea, pendingDelays);

        if (updatedComment.length > maxLen) {
            const proceed = window.confirm(
                `⚠️ Uwaga: Komentarz ma ${updatedComment.length} znaków, a limit pola w IVU wynosi ${maxLen} znaków.\n\n` +
                `IVU może odrzucić lub przyciąć nadmiarowy tekst przy wysyłce.\n\n` +
                `Kliknij „Anuluj”, aby skrócić wpisy, lub „OK”, aby mimo to wstawić tekst.`
            );
            if (!proceed) return;
        }

        if (!commentArea) {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(updatedComment);
            }
            prompt("Nie wykryto pola komentarza służby (rozwiń kartę służby przed kliknięciem).\n\nSkopiowano tekst do schowka, możesz wkleić go ręcznie:", updatedComment);
            return;
        }

        // Ustawienie wartości kompatybilne z Angular Reactive Forms / React / Plain DOM
        setNativeFormValue(commentArea, updatedComment);

        // Zdarzenia wejścia dla Angular Reactive Forms
        commentArea.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        commentArea.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
        commentArea.dispatchEvent(new Event('blur', { bubbles: true, cancelable: true }));

        // Płynne przewinięcie do pola komentarza i żółte wyróżnienie wizualne (czytelne także w dark-theme)
        try {
            commentArea.scrollIntoView({ behavior: 'smooth', block: 'center' });
            commentArea.focus();

            const origTransition = commentArea.style.transition;
            const origBg = commentArea.style.backgroundColor;
            const origColor = commentArea.style.color;
            const origBorder = commentArea.style.border;
            const origBoxShadow = commentArea.style.boxShadow;

            commentArea.style.transition = 'all 0.4s ease';
            commentArea.style.setProperty('background-color', '#fef08a', 'important');
            commentArea.style.setProperty('color', '#0f172a', 'important');
            commentArea.style.setProperty('border', '2px solid #f59e0b', 'important');
            commentArea.style.setProperty('box-shadow', '0 0 15px rgba(245, 158, 11, 0.6)', 'important');

            setTimeout(() => {
                commentArea.style.backgroundColor = origBg;
                commentArea.style.color = origColor;
                commentArea.style.border = origBorder;
                commentArea.style.boxShadow = origBoxShadow;
                commentArea.style.transition = origTransition;
            }, 4000);
        } catch(e) {}

        pendingDelays = [];
        renderPendingDelays();

        document.getElementById('cn-del-nr').value = '';
        document.getElementById('cn-del-st').value = '';
        selectReason.value = '';
        customReasonInput.value = '';
        customReasonCont.style.display = 'none';
        document.getElementById('cn-del-tm').value = '';
        updatePreview();

        if (btnDelay.getAttribute('aria-expanded') === 'true') {
            btnDelay.click();
        }

        setTimeout(() => {
            alert(`✅ Komentarz służby pomyślnie zaktualizowany!\n\nWpisano:\n${updatedComment}\n\nPole komentarza na dole strony zostało podświetlone na żółto.`);
        }, 150);
    };

    document.getElementById('cn-c').onclick = calculate;

    const btnDiag = document.getElementById('cn-btn-diag');
    if (btnDiag) {
        btnDiag.onclick = () => {
            const diagContainer = document.getElementById('cn-diag-container');
            const copyBtn = document.getElementById('cn-btn-copy-diag');
            if (diagContainer && diagContainer.style.display === 'block') {
                diagContainer.style.display = 'none';
                if (copyBtn) copyBtn.style.display = 'none';
            } else {
                runDiagnostics();
            }
        };
    }

    const btnCopyDiag = document.getElementById('cn-btn-copy-diag');
    if (btnCopyDiag) {
        btnCopyDiag.onclick = function() {
            const diagContainer = document.getElementById('cn-diag-container');
            const text = diagContainer ? (diagContainer.innerText || diagContainer.textContent) : runDiagnostics();
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(() => {
                    const origText = this.innerText;
                    this.innerText = '✅ Skopiowano do schowka!';
                    setTimeout(() => { this.innerText = origText; }, 2000);
                }).catch(() => {
                    prompt('Skopiuj raport diagnostyczny ręcznie:', text);
                });
            } else {
                prompt('Skopiuj raport diagnostyczny ręcznie:', text);
            }
        };
    }

    // --- 6. LOGIKA INTELIGENTNEGO PRZESUNIĘCIA (Z WYRÓŻNIENIEM WIZUALNYM) ---
    document.getElementById('cn-btn-smart-shift').onclick = function() {
        const components = [];
        let i = 0;

        while (i < 200 && document.getElementById(`components_${i}_startTime`)) {
            const typeEl = document.getElementById(`components_${i}_type`);
            const startEl = document.getElementById(`components_${i}_startTime`);
            const endEl = document.getElementById(`components_${i}_endTime`);

            if (startEl && endEl && startEl.value && endEl.value) {
                components.push({
                    index: i,
                    type: typeEl ? typeEl.value : `Czynność ${i+1}`,
                    start: startEl.value,
                    end: endEl.value,
                    startEl: startEl,
                    endEl: endEl
                });
            }
            i++;
        }

        // Jeśli brak tradycyjnych pól po ID, spróbuj pobrać czynności z nowego parsera DOM
        if (components.length === 0) {
            const parsedActivities = parseAllActivities();
            parsedActivities.forEach((act, idx) => {
                if (act.startEl && act.endEl && act.startStr && act.endStr) {
                    components.push({
                        index: idx,
                        type: act.name || `Czynność ${idx + 1}`,
                        start: act.startStr,
                        end: act.endStr,
                        startEl: act.startEl,
                        endEl: act.endEl,
                        element: act.element
                    });
                }
            });
        }

        if (components.length === 0) {
            alert("Nie znaleziono czynności. Upewnij się, że wykaz pracy jest rozwinięty i widoczny na ekranie (w trybie edycji dla przesunięcia czasów).");
            return;
        }

        let optionsHtmlStart = components.map(c => `<option value="${c.index}" style="color: #000;">${c.index + 1}. ${c.type} (${c.start} - ${c.end})</option>`).join('');
        let optionsHtmlEnd = components.map(c => `<option value="${c.index}" ${c.index === components.length - 1 ? 'selected' : ''} style="color: #000;">${c.index + 1}. ${c.type} (${c.start} - ${c.end})</option>`).join('');

        let modal = document.createElement('div');
        modal.innerHTML = `
            <div id="cn-overlay"></div>
            <div id="cn-modal" role="dialog" aria-modal="true" aria-label="Przesuń Zmianę">

                <h4 style="margin-top:0; margin-bottom:12px; font-size:17px; color:#004494; font-weight:800;">Przesuń Zmianę (Globalnie)</h4>

                <label style="font-size:12px; font-weight:700; display:block; margin-bottom:4px; color:#475569;">1. Od której czynności zacząć?</label>
                <select id="cn-shift-start-index" class="cn-select" style="margin-bottom:10px;">
                    ${optionsHtmlStart}
                </select>

                <label style="font-size:12px; font-weight:700; display:block; margin-bottom:4px; color:#475569;">2. Na której zakończyć blok?</label>
                <select id="cn-shift-end-index" class="cn-select" style="margin-bottom:10px;">
                    ${optionsHtmlEnd}
                </select>

                <label style="font-size:12px; font-weight:700; display:block; margin-bottom:4px; color:#475569;">3. O ile minut? (ujemne = wcześniej)</label>
                <input type="text" inputmode="text" id="cn-shift-minutes" placeholder="np. 15 lub -10" class="cn-input" style="margin-bottom:12px;">
                <div class="cn-shift-chips" aria-label="Szybki wybór minut">
                    <button type="button" class="cn-shift-chip" data-val="-15">-15</button>
                    <button type="button" class="cn-shift-chip" data-val="-10">-10</button>
                    <button type="button" class="cn-shift-chip" data-val="-5">-5</button>
                    <button type="button" class="cn-shift-chip" data-val="5">+5</button>
                    <button type="button" class="cn-shift-chip" data-val="10">+10</button>
                    <button type="button" class="cn-shift-chip" data-val="15">+15</button>
                    <button type="button" class="cn-shift-chip" data-val="30">+30</button>
                </div>

                <div style="background: #f8fafc; padding: 11px; border-radius: 10px; border: 1px solid #e2e8f0; margin-bottom: 14px;">
                    <label style="font-size:12px; font-weight:800; display:block; margin-bottom:6px; color:#004494;">Opcje dla PIERWSZEJ czynności w bloku:</label>
                    <label style="display:flex; align-items:center; gap:10px; cursor:pointer; font-size:14px; min-height:36px; color:#334155;">
                        <input type="checkbox" id="cn-shift-first-start" style="width:20px;height:20px;"> Przesuń start
                    </label>
                    <label style="display:flex; align-items:center; gap:10px; cursor:pointer; font-size:14px; min-height:36px; color:#334155;">
                        <input type="checkbox" id="cn-shift-first-end" checked style="width:20px;height:20px;"> Przesuń koniec
                    </label>

                    <div id="cn-last-action-options" style="margin-top: 8px; padding-top: 8px; border-top: 1px solid #cbd5e1;">
                        <label style="font-size:12px; font-weight:800; display:block; margin-bottom:6px; color:#004494;">Opcje dla OSTATNIEJ czynności w bloku:</label>
                        <label style="display:flex; align-items:center; gap:10px; cursor:pointer; font-size:14px; min-height:36px; color:#334155;">
                            <input type="checkbox" id="cn-shift-last-start" checked style="width:20px;height:20px;"> Przesuń start
                        </label>
                        <label style="display:flex; align-items:center; gap:10px; cursor:pointer; font-size:14px; min-height:36px; color:#334155;">
                            <input type="checkbox" id="cn-shift-last-end" checked style="width:20px;height:20px;"> Przesuń koniec
                        </label>
                    </div>
                </div>

                <div style="display:flex; gap:10px; margin-bottom: 4px;">
                    <button id="cn-modal-ok" style="flex:1; min-height:46px; background:linear-gradient(135deg, #f59e0b, #d97706); color:white; font-weight:bold; border:none; border-radius:10px; padding:12px; font-size:15px; cursor:pointer; touch-action:manipulation; box-shadow: 0 4px 10px rgba(245, 158, 11, 0.3);">Zastosuj</button>
                    <button id="cn-modal-cancel" style="flex:1; min-height:46px; background:#e2e8f0; color:#334155; font-weight:bold; border:none; border-radius:10px; padding:12px; font-size:15px; cursor:pointer; touch-action:manipulation;">Anuluj</button>
                </div>

                <div class="cn-ft" style="margin-top: 12px; font-size: 10px; border-top: 1px solid #f1f5f9; padding-top: 8px; color:#94a3b8;">
                    Współautorzy: Piotr M 🚂, Thundo, Gemini | v${CURRENT_VERSION}
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        modal.querySelectorAll('.cn-shift-chip').forEach(chip => {
            chip.onclick = () => {
                const inp = document.getElementById('cn-shift-minutes');
                if (inp) inp.value = chip.getAttribute('data-val');
            };
        });
        const overlayEl = modal.querySelector('#cn-overlay');
        if (overlayEl) overlayEl.onclick = () => modal.remove();

        const checkRange = () => {
            const s = parseInt(document.getElementById('cn-shift-start-index').value);
            const e = parseInt(document.getElementById('cn-shift-end-index').value);
            document.getElementById('cn-last-action-options').style.display = (e > s) ? 'block' : 'none';
        };
        document.getElementById('cn-shift-start-index').addEventListener('change', checkRange);
        document.getElementById('cn-shift-end-index').addEventListener('change', checkRange);
        checkRange();

        document.getElementById('cn-modal-ok').onclick = function() {
            const startIndex = parseInt(document.getElementById('cn-shift-start-index').value);
            const endIndex = parseInt(document.getElementById('cn-shift-end-index').value);
            const shiftMinutes = parseInt(document.getElementById('cn-shift-minutes').value);

            if (isNaN(shiftMinutes) || shiftMinutes === 0) {
                alert("Podaj poprawną wartość minut (np. 15 lub -10).");
                return;
            }
            if (endIndex < startIndex) {
                alert("Czynność końcowa nie może być wcześniej niż początkowa!");
                return;
            }

            const sFirstStart = document.getElementById('cn-shift-first-start').checked;
            const sFirstEnd = document.getElementById('cn-shift-first-end').checked;
            const sLastStart = document.getElementById('cn-shift-last-start').checked;
            const sLastEnd = document.getElementById('cn-shift-last-end').checked;

            const updateField = (element, originalTimeStr, addMinutes, nIndex, fieldType) => {
                if (!element || !originalTimeStr) return;

                const newTotalMinutes = timeToMin(originalTimeStr) + addMinutes;
                const newTime = minToTime(newTotalMinutes);

                setNativeFormValue(element, newTime);

                // --- WIZUALNE WYRÓŻNIENIE EDYTOWANEGO POLA (czytelne także w natywnym dark-theme Angular 21) ---
                element.style.transition = "all 0.3s ease";
                element.style.setProperty("background-color", "#fef08a", "important");
                element.style.setProperty("color", "#b91c1c", "important");
                element.style.setProperty("font-weight", "900", "important");
                element.style.setProperty("color-scheme", "light", "important");
                element.style.setProperty("box-shadow", "inset 0 0 5px rgba(245,158,11,0.3)", "important");

                element.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
                element.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
                element.dispatchEvent(new Event('blur', { bubbles: true, cancelable: true }));
                if (element.parentElement) element.parentElement.classList.add('is-dirty');

                // Aktualizacja sekund dla bazy danych (IVU)
                let normalizedMin = ((newTotalMinutes % 1440) + 1440) % 1440;
                const newSeconds = normalizedMin * 60;

                const hiddenIdsPattern = [
                    `components_${nIndex}_${fieldType}Seconds`,
                    `components_${nIndex}__${fieldType}Seconds_`,
                    `components_${nIndex}_${fieldType}Seconds_`
                ];

                let hiddenField = null;
                for (let id of hiddenIdsPattern) {
                    hiddenField = document.getElementById(id);
                    if (hiddenField) break;
                }

                if (!hiddenField && element.parentElement) {
                    const cardParent = element.closest('.component-info, [data-cy*="component"], [data-cy="ivu-labeled-text-container"], div.grid, tr, li');
                    hiddenField = element.parentElement.querySelector(`input[type="hidden"][id*="${fieldType}Seconds"]`) ||
                                  (cardParent ? cardParent.querySelector(`input[type="hidden"][id*="${fieldType}Seconds"]`) : null);
                }

                if (hiddenField && hiddenField !== element) {
                    hiddenField.value = newSeconds;
                    hiddenField.dispatchEvent(new Event('input', { bubbles: true }));
                    hiddenField.dispatchEvent(new Event('change', { bubbles: true }));
                }
            };

            for (let c of components) {
                const n = c.index;
                if (n < startIndex || n > endIndex) continue;

                const startEl = c.startEl || document.getElementById(`components_${n}_startTime`);
                const endEl = c.endEl || document.getElementById(`components_${n}_endTime`);

                if (startIndex === endIndex) {
                    if (sFirstStart) updateField(startEl, c.start, shiftMinutes, n, 'startTime');
                    if (sFirstEnd) updateField(endEl, c.end, shiftMinutes, n, 'endTime');
                } else {
                    if (n === startIndex) {
                        if (sFirstStart) updateField(startEl, c.start, shiftMinutes, n, 'startTime');
                        if (sFirstEnd) updateField(endEl, c.end, shiftMinutes, n, 'endTime');
                    } else if (n === endIndex) {
                        if (sLastStart) updateField(startEl, c.start, shiftMinutes, n, 'startTime');
                        if (sLastEnd) updateField(endEl, c.end, shiftMinutes, n, 'endTime');
                    } else {
                        updateField(startEl, c.start, shiftMinutes, n, 'startTime');
                        updateField(endEl, c.end, shiftMinutes, n, 'endTime');
                    }
                }
            }

            modal.remove();
            calculate();
            refreshHarmoBridgeUI();
            alert(`Sukces! Zaktualizowano czasy w interfejsie i bazie o ${shiftMinutes} min. Spójrz na podświetlone na żółto pola formularza przed kliknięciem "Zapisz".`);
        };

        document.getElementById('cn-modal-cancel').onclick = () => modal.remove();
    };

    // --- 7. MOSTEK DO HARMO-IC Z AUTOMATYCZNYM WYKRYWANIEM NADGODZIN I ZMIAN DODATKOWYCH ---
    const escapeHarmoHtml = (str) => String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const encodeHarmoPayload = (payload) => {
        const json = JSON.stringify(payload || {});
        const bytes = new TextEncoder().encode(json);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    };

    const parsePolishDateToISO = (raw) => {
        if (!raw) return '';
        const isoMatch = String(raw).match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
        if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
        const plMatch = String(raw).match(/\b(\d{2})\.(\d{2})\.(\d{4})\b/);
        if (plMatch) return `${plMatch[3]}-${plMatch[2]}-${plMatch[1]}`;
        return '';
    };

    const extractDutyMetadata = () => {
        const docs = getAllDocuments();
        let date = '';
        let shiftCode = '';
        let isEditable = false;

        // 1. Próba z URL (/mbweb/duty-detail/YYYY-MM-DD)
        date = parsePolishDateToISO(window.location.pathname);

        for (const doc of docs) {
            if (!isEditable && doc.querySelector('[data-cy="actual-duty-detail-component-start-time"] input[type="time"]')) {
                isEditable = true;
            }

            if (!date) {
                const dateEl = doc.querySelector('[data-cy="actual-duty-detail-header-attribute-date"] [data-cy="ivu-labeled-text-value"], [data-cy="view-bar-sub-title"]');
                if (dateEl) date = parsePolishDateToISO(dateEl.textContent);
            }

            if (!shiftCode) {
                const abbrEl = doc.querySelector('[data-cy="actual-duty-detail-header-attribute-abbreviation"] [data-cy="ivu-labeled-text-value"]');
                if (abbrEl && abbrEl.textContent.trim()) {
                    shiftCode = abbrEl.textContent.trim();
                } else {
                    const nameEl = doc.querySelector('[data-cy="actual-duty-detail-name"]');
                    if (nameEl && nameEl.textContent.trim()) {
                        shiftCode = nameEl.textContent.replace(/\s*\([^)]*\)\s*/g, '').trim();
                    }
                }
            }

            // Fallback z etykiet ivu-labeled-text-container (np. widok /mbweb/duty-detail/*)
            if (!date || !shiftCode) {
                const labeled = doc.querySelectorAll('[data-cy="ivu-labeled-text-container"]');
                for (const cont of labeled) {
                    if (cont.closest('#cn-box, #userscripts-cn-float-btn')) continue;
                    const l = (cont.querySelector('[data-cy="ivu-labeled-text-label"]')?.textContent || '').trim().toLowerCase();
                    const v = (cont.querySelector('[data-cy="ivu-labeled-text-value"]')?.textContent || '').trim();
                    if (!date && l === 'data') {
                        date = parsePolishDateToISO(v);
                    }
                    if (!shiftCode && (l === 'numer służby' || l === 'służba')) {
                        shiftCode = v;
                    }
                }
            }
        }

        return { date, shiftCode, isEditable };
    };

    const computeActivitiesStats = (activities) => {
        let dangerMins = 0;
        let breakMins = 0;
        let workMins = 0;
        let firstStartTime = null;
        let currentShiftEnd = null;
        const items = [];

        activities.forEach(act => {
            const currentName = act.name || '';
            const id = act.id;
            const startStr = act.startStr;
            const endStr = act.endStr;

            const s = timeToMin(startStr);
            let e = timeToMin(endStr);
            let duration = e - s;
            if (duration < 0) { duration += 1440; e += 1440; }

            if (firstStartTime === null) {
                firstStartTime = s;
                currentShiftEnd = s + duration;
            } else {
                let adjustedStart = s;
                while (adjustedStart < currentShiftEnd - 1440) adjustedStart += 1440;
                if (adjustedStart < firstStartTime) adjustedStart += 1440;
                const adjustedEnd = adjustedStart + duration;
                if (adjustedEnd > currentShiftEnd) currentShiftEnd = adjustedEnd;
            }

            if (currentName.toLowerCase().includes('przerwa')) breakMins += duration;

            let rule = COMPONENT_RULES[id];
            if (!rule) {
                const normCurrent = currentName.toLowerCase().trim();
                const foundKey = Object.keys(COMPONENT_RULES).find(key => {
                    const ruleName = COMPONENT_RULES[key].name.toLowerCase().trim();
                    return normCurrent && normCurrent.includes(ruleName);
                });
                if (foundKey) {
                    rule = COMPONENT_RULES[foundKey];
                } else if (normCurrent.includes('objęcie pociągu') || normCurrent.includes('przyjęcie pojazdu') || normCurrent.includes('objecie')) {
                    rule = { name: currentName, limit: 20 };
                } else if (normCurrent.includes('przekazanie pociągu') || normCurrent.includes('zdanie pojazdu') || normCurrent.includes('przekazanie')) {
                    rule = { name: currentName, limit: 10 };
                } else if (normCurrent.includes('próba hamulca') || normCurrent.includes('proba hamulca')) {
                    rule = { name: currentName, limit: null };
                } else if (normCurrent.includes('kierownik manewrów') || normCurrent.includes('prace manewrowe') || normCurrent.includes('manewry')) {
                    rule = { name: currentName, limit: null };
                }
            }
            if (rule) {
                dangerMins += rule.limit ? Math.min(duration, rule.limit) : duration;
            }

            items.push({ name: currentName, start: startStr, end: endStr });
        });

        if (firstStartTime !== null && currentShiftEnd !== null) {
            workMins = currentShiftEnd - firstStartTime;
        }

        return {
            timeStart: items.length > 0 ? items[0].start : '',
            timeEnd: items.length > 0 ? items[items.length - 1].end : '',
            workMins,
            breakMins,
            dangerMins,
            items
        };
    };

    const collectComponentComments = () => {
        const result = [];
        const docs = getAllDocuments();
        for (const doc of docs) {
            const containers = doc.querySelectorAll('[data-cy="actual-duty-detail-component-container"]');
            containers.forEach(comp => {
                if (comp.closest('#cn-box, #userscripts-cn-float-btn')) return;
                const ta = comp.querySelector('[data-cy="actual-duty-detail-component-comment"] textarea');
                const txt = (ta?.value || '').trim();
                if (!txt) return;
                const typeBtn = comp.querySelector('[data-cy="actual-duty-detail-component-type"] button[data-cy="select-input"], [data-cy="actual-duty-detail-component-type"] [data-cy="ivu-labeled-text-value"]');
                const label = cleanActivityTypeName(typeBtn?.textContent || '') || 'Czynność';
                result.push(`${label}: ${txt}`);
            });
        }
        return result;
    };

    let baselineMemory = {};

    const getBaselineKey = (meta) => {
        const path = window.location.pathname || '/';
        return `${HARMO_BASELINE_STORAGE_PREFIX}${path}:${meta.date || ''}:${meta.shiftCode || ''}`;
    };

    const getOrInitBaseline = (meta, stats) => {
        if (!stats || stats.items.length === 0) return null;
        const key = getBaselineKey(meta);

        if (baselineMemory[key]) return baselineMemory[key];

        try {
            const stored = sessionStorage.getItem(key);
            if (stored) {
                const parsed = JSON.parse(stored);
                if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
                    baselineMemory[key] = parsed;
                    return parsed;
                }
            }
        } catch(e) {}

        const dutyCommentEl = findDutyCommentArea(false);
        const snap = {
            capturedAt: Date.now(),
            timeStart: stats.timeStart,
            timeEnd: stats.timeEnd,
            workMins: stats.workMins,
            dangerMins: stats.dangerMins,
            items: stats.items,
            comment: (dutyCommentEl?.value || '').trim()
        };
        baselineMemory[key] = snap;
        try { sessionStorage.setItem(key, JSON.stringify(snap)); } catch(e) {}
        return snap;
    };

    const buildHarmoBridgeSnapshot = () => {
        const meta = extractDutyMetadata();
        const activities = parseAllActivities();
        const stats = computeActivitiesStats(activities);
        const baseline = getOrInitBaseline(meta, stats);

        const changes = [];
        let overtimeMins = 0;
        let addedCount = 0;
        let removedCount = 0;
        let modifiedCount = 0;

        if (baseline && stats.items.length > 0) {
            const deltaWork = stats.workMins - baseline.workMins;
            if (deltaWork > 0 && deltaWork < 12 * 60) {
                overtimeMins = deltaWork;
            }

            if (baseline.timeStart && stats.timeStart && stats.timeStart !== baseline.timeStart) {
                changes.push(`Zmiana startu: ${baseline.timeStart} → ${stats.timeStart}`);
            }
            if (baseline.timeEnd && stats.timeEnd && stats.timeEnd !== baseline.timeEnd) {
                const suffix = deltaWork > 0 ? ` (+${deltaWork} min)` : (deltaWork < 0 ? ` (${deltaWork} min)` : '');
                changes.push(`Zmiana końca: ${baseline.timeEnd} → ${stats.timeEnd}${suffix}`);
            }

            // Multiset diff do wykrycia dodanych / usuniętych czynności ("zmiany dodatkowe")
            const sigOf = (it) => `${it.name}|${it.start}|${it.end}`;
            const baseCounts = new Map();
            baseline.items.forEach(it => {
                const k = sigOf(it);
                baseCounts.set(k, (baseCounts.get(k) || 0) + 1);
            });
            const currCounts = new Map();
            stats.items.forEach(it => {
                const k = sigOf(it);
                currCounts.set(k, (currCounts.get(k) || 0) + 1);
            });

            const addedItems = [];
            const removedItems = [];
            const tempBase = new Map(baseCounts);
            stats.items.forEach(it => {
                const k = sigOf(it);
                const left = tempBase.get(k) || 0;
                if (left > 0) {
                    tempBase.set(k, left - 1);
                } else {
                    addedItems.push(it);
                }
            });
            const tempCurr = new Map(currCounts);
            baseline.items.forEach(it => {
                const k = sigOf(it);
                const left = tempCurr.get(k) || 0;
                if (left > 0) {
                    tempCurr.set(k, left - 1);
                } else {
                    removedItems.push(it);
                }
            });

            const countDiff = stats.items.length - baseline.items.length;
            if (countDiff > 0) {
                addedCount = countDiff;
                // Nowo dodane czynności (ostatnie / niedopasowane w bazie)
                const trulyAdded = addedItems.slice(0, Math.min(addedItems.length, 6));
                trulyAdded.forEach(it => {
                    changes.push(`Dodano: ${it.name} (${it.start}–${it.end})`);
                });
            } else if (countDiff < 0) {
                removedCount = Math.abs(countDiff);
                const trulyRemoved = removedItems.slice(0, Math.min(removedItems.length, 4));
                trulyRemoved.forEach(it => {
                    changes.push(`Usunięto: ${it.name} (${it.start}–${it.end})`);
                });
            } else if (addedItems.length > 0) {
                // Tyle samo wierszy, ale zmienione godziny lub typ czynności
                modifiedCount = addedItems.length;
                changes.push(`Zmieniono godziny/typ w ${modifiedCount} czynnościach`);
            }
        }

        const componentComments = collectComponentComments();
        componentComments.forEach(cc => changes.push(`Uwaga (${cc})`));

        // Komentarz służby + oczekujące opóźnienia
        const dutyCommentEl = findDutyCommentArea(false);
        const liveComment = (dutyCommentEl?.value || '').trim();
        const noteLines = [];
        if (liveComment) noteLines.push(liveComment);
        pendingDelays.forEach(d => {
            if (d && !liveComment.includes(d)) noteLines.push(d);
        });
        const draftNr = document.getElementById('cn-del-nr')?.value?.trim() || '';
        if (draftNr) {
            const draftTxt = getCurrentDelayDraft();
            if (draftTxt && !liveComment.includes(draftTxt) && !pendingDelays.includes(draftTxt)) {
                noteLines.push(draftTxt);
            }
        }
        const notes = noteLines.join('\n').trim();
        const hasCommentChange = Boolean(notes && (!baseline || notes !== baseline.comment));

        const hasChanges = Boolean(
            overtimeMins > 0 ||
            addedCount > 0 ||
            removedCount > 0 ||
            modifiedCount > 0 ||
            componentComments.length > 0 ||
            hasCommentChange
        );

        return {
            meta,
            stats,
            overtimeMins,
            addedCount,
            removedCount,
            modifiedCount,
            componentComments,
            notes,
            changes,
            hasChanges,
            ready: Boolean(meta.date && (stats.items.length > 0 || meta.shiftCode))
        };
    };

    // --- 7B. AUTOMATYCZNE WYKRYWANIE HARMONOGRAMU MIESIĄCA (PLAN SŁUŻBY / PLAN / KARTY PRACY) ---
    const scannedCalendarMonths = {};
    const promptedCalendarMonths = new Set();
    let selectedHarmoMonthKey = '';
    let activeHarmoMode = 'duty'; // 'duty' | 'calendar'
    let harmoCloudMonthsState = { fingerprints: {}, monthKeys: [], updatedAt: 0 };

    const loadHarmoCloudMonthsState = async () => {
        try {
            const raw = await gmGet(HARMO_CLOUD_MONTHS_GM_KEY, null);
            if (!raw) return;
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (parsed && typeof parsed === 'object') {
                harmoCloudMonthsState = {
                    fingerprints: parsed.fingerprints && typeof parsed.fingerprints === 'object' ? parsed.fingerprints : {},
                    monthKeys: Array.isArray(parsed.monthKeys) ? parsed.monthKeys : [],
                    updatedAt: Number(parsed.updatedAt) || 0
                };
            }
        } catch(e) {}
    };

    const getDismissedToastsMap = () => {
        try {
            const raw = localStorage.getItem(HARMO_DISMISSED_TOASTS_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') return parsed;
            }
        } catch(e) {}
        return {};
    };

    const dismissToastPermanently = (promptKey) => {
        if (!promptKey) return;
        promptedCalendarMonths.add(promptKey);
        try {
            const map = getDismissedToastsMap();
            map[promptKey] = Date.now();
            const keys = Object.keys(map);
            if (keys.length > 60) {
                keys.sort((a, b) => (map[a] || 0) - (map[b] || 0))
                    .slice(0, keys.length - 60)
                    .forEach(k => delete map[k]);
            }
            localStorage.setItem(HARMO_DISMISSED_TOASTS_KEY, JSON.stringify(map));
        } catch(e) {}
    };

    const getSyncedMonthsMap = () => {
        try {
            const raw = localStorage.getItem(HARMO_SYNCED_MONTHS_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') return parsed;
            }
        } catch(e) {}
        return {};
    };

    const markMonthSyncedInStorage = (monthKey, fingerprint) => {
        try {
            const map = getSyncedMonthsMap();
            map[monthKey] = fingerprint;
            localStorage.setItem(HARMO_SYNCED_MONTHS_KEY, JSON.stringify(map));
        } catch(e) {}
    };

    const computeMonthFingerprint = (events) => computeHarmoEventFingerprint(events);

    const isCalendarViewPath = () => {
        const p = (window.location.pathname || '').toLowerCase();
        if (p.includes('/detail/') || p.includes('/duty-detail/')) return false;
        return p.includes('/duties') || p.includes('/long-term-duties') || p.includes('/actual-duty');
    };

    const getPlanTimesMap = () => {
        try {
            const raw = localStorage.getItem(HARMO_PLAN_TIMES_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') return parsed;
            }
        } catch(e) {}
        return {};
    };

    const savePlanTimesMap = (map) => {
        try {
            // Ogranicz rozmiar pamięci podręcznej do ostatnich ~150 dni
            const keys = Object.keys(map).sort();
            if (keys.length > 150) {
                keys.slice(0, keys.length - 150).forEach(k => delete map[k]);
            }
            localStorage.setItem(HARMO_PLAN_TIMES_KEY, JSON.stringify(map));
        } catch(e) {}
    };

    const calcPlanShiftOvertime = (pSt, pEt, aSt, aEt) => {
        if (!pSt || !pEt || !aSt || !aEt) return 0;
        const pS = timeToMin(pSt);
        const pE = timeToMin(pEt);
        const aS = timeToMin(aSt);
        const aE = timeToMin(aEt);
        const plannedDur = pE >= pS ? (pE - pS) : (pE + 1440 - pS);
        const actualDur = aE >= aS ? (aE - aS) : (aE + 1440 - aS);
        const diff = actualDur - plannedDur;
        return (diff > 0 && diff < 720) ? diff : 0;
    };

    const extractDutyTemplateFromDetail = () => {
        const docs = getAllDocuments();
        const meta = extractDutyMetadata();
        let rows = [];
        let depo = '';

        for (const doc of docs) {
            const found = Array.from(doc.querySelectorAll('[data-cy="allocation-detail-row-frame-container"]'))
                .filter(el => !el.closest('#cn-box, #userscripts-cn-float-btn'));
            if (found.length > 0) {
                rows = found;
                const labeled = doc.querySelectorAll('[data-cy="ivu-labeled-text-container"]');
                for (const cont of labeled) {
                    if (cont.closest('[data-cy="allocation-detail-row-frame-container"], #cn-box, #userscripts-cn-float-btn')) continue;
                    const l = (cont.querySelector('[data-cy="ivu-labeled-text-label"]')?.textContent || '').trim().toLowerCase();
                    const v = (cont.querySelector('[data-cy="ivu-labeled-text-value"]')?.textContent || '').trim();
                    if (!depo && (l === 'depo' || l === 'zakład' || l === 'miejsce rozpoczęcia')) {
                        depo = v;
                    }
                }
                break;
            }
        }

        if (rows.length === 0 || !meta.shiftCode) return null;

        const parsedRows = rows.map(row => {
            const typeTxt = (row.querySelector('[data-cy="allocation-detail-row-frame-values-display-type"]')?.textContent || '').trim();
            const locTxt = (row.querySelector('[data-cy="allocation-detail-row-frame-values-locations"]')?.textContent || '').trim();
            const startM = (row.querySelector('[data-cy="allocation-detail-row-frame-start-time"]')?.textContent || '').match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
            const endM = (row.querySelector('[data-cy="allocation-detail-row-frame-end-time"]')?.textContent || '').match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);

            let trainNr = '';
            let vehicleType = '';
            row.querySelectorAll('[data-cy="ivu-labeled-text-container"]').forEach(c => {
                const l = (c.querySelector('[data-cy="ivu-labeled-text-label"]')?.textContent || '').trim().toLowerCase();
                const v = (c.querySelector('[data-cy="ivu-labeled-text-value"]')?.textContent || '').trim();
                if (l === 'przejazd' || l.includes('numer pociągu')) trainNr = v;
                if (l === 'typ pojazdu' || l.includes('pojazd')) vehicleType = v;
            });

            // Fallback dla numeru pociągu w nawiasie np. "PAS (99454ŁK, IC Pasażer)"
            if (!trainNr) {
                const parenMatch = typeTxt.match(/\(([0-9]{3,6}[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]*)/);
                if (parenMatch) trainNr = parenMatch[1];
            }

            const locParts = locTxt.split(/\s*(?:→|->|—|–)\s*/).map(s => s.trim()).filter(Boolean);
            return {
                typeTxt,
                typeLower: typeTxt.toLowerCase(),
                start: startM ? startM[0] : '',
                end: endM ? endM[0] : '',
                trainNr,
                vehicleType,
                od_stacji: locParts[0] || '',
                do_stacji: locParts[1] || locParts[0] || ''
            };
        });

        const isObjRow = (r) => Boolean(r && (r.typeLower.includes('objęcie') || r.typeLower.includes('przyjęcie') || r.typeLower.startsWith('obj ')));
        const isPrzRow = (r) => Boolean(r && (r.typeLower.includes('przekazanie') || r.typeLower.includes('zdanie') || r.typeLower.startsWith('prz ')));
        const isPrhRow = (r) => Boolean(r && (r.typeLower.includes('próba hamulca') || r.typeLower.includes('proba hamulca')));

        const pociagi = [];
        const vehicleSet = new Set();

        parsedRows.forEach((r, idx) => {
            const isWorkTrain = r.typeLower.includes('praca na pociągu') || r.typeLower.startsWith('opc');
            const isPassenger = r.typeLower.includes('pasażer') || r.typeLower.startsWith('pas ');
            const isBoost = r.typeLower.includes('wzmocnienie');
            if (!isWorkTrain && !isPassenger && !isBoost && !r.trainNr) return;

            let typ = 'PNP';
            if (isBoost) typ = 'W';
            else if (isPassenger) typ = 'L';

            const prev1 = parsedRows[idx - 1];
            const prev2 = parsedRows[idx - 2];
            const next1 = parsedRows[idx + 1];
            const next2 = parsedRows[idx + 2];

            const ppoc = isObjRow(prev1) || (isPrhRow(prev1) && isObjRow(prev2));
            const zpoc = isPrzRow(next1) || (isPrhRow(next1) && isPrzRow(next2));
            const prh = isPrhRow(prev1) || isPrhRow(next1);

            if (r.vehicleType) vehicleSet.add(r.vehicleType);

            pociagi.push({
                nr: r.trainNr,
                typ,
                od_stacji: r.od_stacji,
                do_stacji: r.do_stacji,
                ppoc,
                zpoc,
                prh,
                dok: false
            });
        });

        const firstTimed = parsedRows.find(r => r.start);
        const lastTimed = [...parsedRows].reverse().find(r => r.end);
        const uwagi = vehicleSet.size > 0 ? `Tabor wg IVU: ${Array.from(vehicleSet).join(', ')}` : '';

        return {
            v: 1,
            nazwa: meta.shiftCode,
            date: meta.date,
            miejsce: depo,
            timeStart: firstTimed ? firstTimed.start : '',
            timeEnd: lastTimed ? lastTimed.end : '',
            uwagi,
            pociagi,
            source: `ivu-cn-${CURRENT_VERSION}`
        };
    };

    const openDutyTemplateInHarmoEditor = () => {
        const tpl = extractDutyTemplateFromDetail();
        if (!tpl) {
            alert('Otwórz szczegóły służby w Planie służby (/mbweb/duty-detail/...), aby wyeksportować szablon służby do Edytora HARMO.');
            return;
        }
        const encoded = encodeHarmoPayload(tpl);
        window.open(`${HARMO_EDITOR_URL}#ivu-duty-template=${encoded}`, '_blank', 'noopener');
    };

    const scanCalendarMonthsFromDOM = () => {
        const docs = getAllDocuments();
        const path = (window.location.pathname || '').toLowerCase();
        // Plan służby (/mbweb/duties) i Plan (/mbweb/long-term-duties) zawierają pełny grafik (służby + wolne DWŚ/DW5/DWS)
        const sourcePriority = path.includes('/duties') && !path.includes('/long-term-duties')
            ? 3
            : (path.includes('/long-term-duties') ? 2 : 1);
        const planTimesMap = getPlanTimesMap();
        let planTimesDirty = false;

        for (const doc of docs) {
            const monthNodes = doc.querySelectorAll('portal-emp-schedule-ui-calendar-month');
            if (monthNodes.length === 0) continue;

            monthNodes.forEach(monthNode => {
                const headerEl = monthNode.querySelector('[data-cy="calendar-month-header"]');
                const scrollTarget = headerEl?.getAttribute('data-scrolltargetdate') || '';
                let monthKey = '';
                const targetMatch = scrollTarget.match(/(\d{4})-(\d{2})/);
                if (targetMatch) monthKey = `${targetMatch[1]}${targetMatch[2]}`;

                const dayNodes = monthNode.querySelectorAll('[data-cy]');
                const seenDayDates = new Set();
                const dayBuckets = [];
                let multiTileDaysRaw = 0;

                dayNodes.forEach(dayNode => {
                    const cyVal = dayNode.getAttribute('data-cy') || '';
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(cyVal)) return;
                    if (seenDayDates.has(cyVal)) return;
                    seenDayDates.add(cyVal);
                    if (!monthKey) monthKey = cyVal.replace(/-/g, '').substring(0, 6);

                    const rawTiles = Array.from(dayNode.querySelectorAll('[data-cy="calendar-month-day-event"]'))
                        .filter(tile => {
                            // Pomiń zagnieżdżone duplikaty tego samego kafelka oraz elementy ukryte (np. print/mobile)
                            if (tile.parentElement && tile.parentElement.closest('[data-cy="calendar-month-day-event"]')) return false;
                            if (tile.closest('.hidden, [hidden]')) return false;
                            try {
                                const cs = window.getComputedStyle(tile);
                                if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
                            } catch(_) {}
                            return true;
                        });

                    if (rawTiles.length >= 2) multiTileDaysRaw++;

                    const tileEntries = [];
                    rawTiles.forEach(tile => {
                        const titleEl = tile.querySelector('[data-cy="calendar-month-day-event-title"]');
                        const title = (titleEl?.textContent || '').trim();
                        if (!title) return;

                        const headerClass = (tile.querySelector('[data-cy="calendar-month-day-event-header"]')?.className || '').toLowerCase();
                        const startTimeEl = tile.querySelector('[data-cy="calendar-month-day-event-start-time"]');
                        const endTimeEl = tile.querySelector('[data-cy="calendar-month-day-event-end-time"]');
                        const compactTimeEl = tile.querySelector('[data-cy="calendar-month-day-event-compact-time"]');

                        let st = '';
                        let et = '';
                        let nextDay = false;

                        if (startTimeEl && endTimeEl) {
                            const sRaw = (startTimeEl.textContent || '').trim();
                            const eRaw = (endTimeEl.textContent || '').trim();
                            const sM = sRaw.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                            const eM = eRaw.match(/\b([01]?\d|2[0-9]):[0-5]\d\b/);
                            if (sM) st = sM[0];
                            if (eM) et = eM[0];
                            if (eRaw.includes('+')) nextDay = true;
                        } else if (compactTimeEl) {
                            const cRaw = (compactTimeEl.textContent || '').trim();
                            const cM = cRaw.match(/([01]?\d|2[0-9]):([0-5]\d)\s*[-–—]\s*([01]?\d|2[0-9]):([0-5]\d)/);
                            if (cM) {
                                st = `${cM[1]}:${cM[2]}`;
                                et = `${cM[3]}:${cM[4]}`;
                                if (cRaw.includes('+')) nextDay = true;
                            }
                        }

                        if (st && /^\d:\d{2}$/.test(st)) st = '0' + st;
                        if (et && /^\d:\d{2}$/.test(et)) et = '0' + et;
                        if (st && et && !nextDay && timeToMin(et) < timeToMin(st)) {
                            nextDay = true;
                        }

                        const item = { d: cyVal, s: title };
                        if (st && et) {
                            item.st = st;
                            item.et = et;
                            if (nextDay) item.n = 1;
                        }
                        tileEntries.push({
                            item,
                            hasTimes: Boolean(st && et),
                            isSingleDuty: headerClass.includes('bg-singleduty'),
                            isPlanOverlay: headerClass.includes('longterm') || headerClass.includes('plan')
                        });
                    });

                    if (tileEntries.length > 0) {
                        dayBuckets.push({ dateISO: cyVal, rawCount: rawTiles.length, entries: tileEntries });
                    }
                });

                // Wykryj tryb 2-warstwowy IVU (np. porównanie Plan + Aktualny Plan służby, gdzie większość dni ma po 2 kafelki)
                const isComparisonMode = dayBuckets.length >= 4 && (multiTileDaysRaw / dayBuckets.length) >= 0.4;
                const events = [];

                dayBuckets.forEach(bucket => {
                    // 1. Deduplikacja tego samego kodu w tym samym dniu (preferuj wpis z godzinami)
                    const byCode = new Map();
                    bucket.entries.forEach(entry => {
                        const codeKey = entry.item.s.toUpperCase().trim();
                        const prev = byCode.get(codeKey);
                        if (!prev || (!prev.hasTimes && entry.hasTimes) || (prev.isPlanOverlay && !entry.isPlanOverlay)) {
                            byCode.set(codeKey, entry);
                        }
                    });

                    let finalEntries = Array.from(byCode.values());

                    // 2. W trybie porównania 2-warstwowego (np. DWS z planu + KLK506 aktualna służba) zostaw warstwę aktualną
                    if (isComparisonMode && finalEntries.length > 1) {
                        const actualOnly = finalEntries.filter(e => !e.isPlanOverlay);
                        if (actualOnly.length === 1) {
                            finalEntries = actualOnly;
                        } else {
                            const timedOnly = finalEntries.filter(e => e.hasTimes || e.isSingleDuty);
                            finalEntries = timedOnly.length > 0 ? [timedOnly[timedOnly.length - 1]] : [finalEntries[finalEntries.length - 1]];
                        }
                    }

                    finalEntries.forEach(entry => {
                        const item = entry.item;
                        if (item.st && item.et) {
                            // Automatyczne wykrywanie nadgodzin wynikających z przesunięcia godziny zakończenia na Planie służby
                            const normCode = item.s.toUpperCase().trim();
                            const savedPlan = planTimesMap[bucket.dateISO];
                            if (!savedPlan || savedPlan.s !== normCode) {
                                planTimesMap[bucket.dateISO] = { s: normCode, st: item.st, et: item.et };
                                planTimesDirty = true;
                            } else {
                                const detectedOt = calcPlanShiftOvertime(savedPlan.st, savedPlan.et, item.st, item.et);
                                if (detectedOt > 0) {
                                    item.ot = detectedOt;
                                    item.pSt = savedPlan.st;
                                    item.pEt = savedPlan.et;
                                }
                            }
                        }
                        events.push(item);
                    });
                });

                if (!monthKey || events.length === 0) return;

                const label = (headerEl?.textContent || '').trim() || `${monthKey.substring(4, 6)}/${monthKey.substring(0, 4)}`;
                const prev = scannedCalendarMonths[monthKey];
                // Nie nadpisuj bogatszego widoku Plan służby (ze wszystkimi wolnymi) uboższym widokiem Kart pracy
                if (prev && prev.sourcePriority > sourcePriority && prev.events.length > events.length) {
                    return;
                }

                const shiftCount = events.filter(ev => Boolean(ev.st && ev.et)).length;
                const offCount = events.length - shiftCount;
                const overtimeEvents = events.filter(ev => Number(ev.ot) > 0);
                const totalDetectedOtMins = overtimeEvents.reduce((acc, ev) => acc + Number(ev.ot || 0), 0);
                const fingerprint = computeMonthFingerprint(events);

                scannedCalendarMonths[monthKey] = {
                    monthKey,
                    label,
                    events,
                    shiftCount,
                    offCount,
                    overtimeEvents,
                    totalDetectedOtMins,
                    fingerprint,
                    sourcePriority
                };
            });
        }

        if (planTimesDirty) {
            savePlanTimesMap(planTimesMap);
        }

        const syncedMap = getSyncedMonthsMap();
        const now = new Date();
        const currentMonthKey = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;

        const list = Object.values(scannedCalendarMonths)
            .map(m => {
                const localFp = syncedMap[m.monthKey];
                const cloudFp = harmoCloudMonthsState.fingerprints[m.monthKey];
                const inCloudList = harmoCloudMonthsState.monthKeys.includes(m.monthKey);

                let status = 'new';
                let syncedViaHarmo = false;

                if (cloudFp && cloudFp === m.fingerprint) {
                    status = 'synced';
                    syncedViaHarmo = true;
                } else if (localFp && localFp === m.fingerprint) {
                    status = 'synced';
                } else if (inCloudList && !cloudFp && !localFp) {
                    // Miesiąc wykryty z listy miesięcy HARMO (#monthSelector) bez pełnego fingerprintu IDB
                    status = 'synced';
                    syncedViaHarmo = true;
                } else if (cloudFp || localFp || inCloudList) {
                    status = 'changed';
                }

                return {
                    ...m,
                    status,
                    syncedViaHarmo,
                    isCurrentOrFuture: m.monthKey >= currentMonthKey
                };
            })
            .sort((a, b) => b.monthKey.localeCompare(a.monthKey));

        // Wybierz domyślnie najnowszy nowy/zmieniony bieżący lub przyszły miesiąc (np. nowy rozkład na kolejny miesiąc!)
        const suggested =
            list.find(m => m.isCurrentOrFuture && m.status !== 'synced' && m.events.length >= 3) ||
            list.find(m => m.status !== 'synced' && m.events.length >= 3) ||
            list.find(m => m.isCurrentOrFuture) ||
            list[0] ||
            null;

        return { list, suggested, currentMonthKey };
    };

    const openScheduleInHarmo = (monthKeyOverride) => {
        const cal = scanCalendarMonthsFromDOM();
        const key = monthKeyOverride || selectedHarmoMonthKey || cal.suggested?.monthKey;
        const monthObj = cal.list.find(m => m.monthKey === key) || cal.suggested;

        if (!monthObj || monthObj.events.length === 0) {
            alert('Nie wykryto jeszcze harmonogramu w kalendarzu IVU. Przewiń kalendarz Planu służby na wybrany miesiąc i spróbuj ponownie.');
            return;
        }

        const payload = {
            v: 1,
            monthKey: monthObj.monthKey,
            label: monthObj.label,
            events: monthObj.events,
            source: `ivu-cn-${CURRENT_VERSION}`
        };

        markMonthSyncedInStorage(monthObj.monthKey, monthObj.fingerprint);
        const encoded = encodeHarmoPayload(payload);
        const targetUrl = `${HARMO_BASE_URL}#ivu-schedule=${encoded}`;
        window.open(targetUrl, '_blank', 'noopener');
        setTimeout(refreshHarmoBridgeUI, 300);
    };

    const showHarmoNewMonthToast = (monthObj) => {
        const hasOt = monthObj.totalDetectedOtMins > 0;
        const statusTitle = hasOt
            ? `⏱ Wykryto nadgodziny w Planie (${monthObj.label}): +${monthObj.totalDetectedOtMins} min`
            : (monthObj.status === 'changed'
                ? `🔄 Zmiany w harmonogramie: ${monthObj.label}`
                : `📅 Nowy harmonogram: ${monthObj.label}`);
        const detailLine = hasOt
            ? `Przesunięte godziny zakończenia w ${monthObj.overtimeEvents.length} służb. — zaktualizować HARMO?`
            : `Wykryto ${monthObj.events.length} wpisów (${monthObj.shiftCount} służb, ${monthObj.offCount} wolnych) — zassać do HARMO?`;
        harmoToast.innerHTML = `
            <div class="cn-harmo-toast-row">
                <div class="cn-harmo-toast-text">
                    <b>${escapeHarmoHtml(statusTitle)}</b><br>
                    ${escapeHarmoHtml(detailLine)}
                </div>
            </div>
            <div class="cn-harmo-toast-actions">
                <button type="button" class="cn-harmo-toast-btn primary" id="cn-harmo-toast-go">📅 Wyślij do HARMO</button>
                <button type="button" class="cn-harmo-toast-btn close" id="cn-harmo-toast-close">Później</button>
            </div>
        `;
        harmoToast.classList.add('open');

        const goBtn = document.getElementById('cn-harmo-toast-go');
        const closeToastBtn = document.getElementById('cn-harmo-toast-close');
        const promptKey = `${monthObj.monthKey}:${monthObj.fingerprint}`;
        if (goBtn) goBtn.onclick = () => { harmoToast.classList.remove('open'); openScheduleInHarmo(monthObj.monthKey); };
        if (closeToastBtn) closeToastBtn.onclick = () => {
            harmoToast.classList.remove('open');
            dismissToastPermanently(promptKey);
        };

        if (harmoToastTimer) clearTimeout(harmoToastTimer);
        harmoToastTimer = setTimeout(() => harmoToast.classList.remove('open'), 15000);
    };

    const openInHarmo = () => {
        if (activeHarmoMode === 'calendar') {
            openScheduleInHarmo();
            return;
        }
        const snap = buildHarmoBridgeSnapshot();
        if (!snap.ready) {
            alert('Nie wykryto jeszcze daty ani czynności służby. Otwórz wykaz pracy (Karty pracy lub Szczegóły służby) i spróbuj ponownie.');
            return;
        }

        const payload = {
            v: 1,
            date: snap.meta.date,
            shiftCode: snap.meta.shiftCode,
            timeStart: snap.stats.timeStart,
            timeEnd: snap.stats.timeEnd,
            dangerMins: snap.stats.dangerMins,
            overtimeMins: snap.overtimeMins,
            notes: snap.notes,
            changes: snap.changes,
            source: `ivu-cn-${CURRENT_VERSION}`
        };

        const encoded = encodeHarmoPayload(payload);
        const targetUrl = `${HARMO_BASE_URL}#ivu-import=${encoded}`;
        window.open(targetUrl, '_blank', 'noopener');
    };

    const refreshHarmoBridgeUI = () => {
        const snap = buildHarmoBridgeSnapshot();
        const onCalendar = isCalendarViewPath();
        const cal = onCalendar ? scanCalendarMonthsFromDOM() : { list: [], suggested: null };

        // Tryb kalendarza (Plan służby / Plan / Karty pracy) vs tryb szczegółów pojedynczej służby
        activeHarmoMode = (!snap.ready && cal.list.length > 0) ? 'calendar' : 'duty';

        // 1. Odznaka (badge) na pływającym przycisku FAB (Wariant A: bez nachalnego oznaczania "NOWY" miesiąc, tylko realne nadgodziny lub wykryte zmiany)
        const badgeEl = document.getElementById('cn-float-badge');
        if (badgeEl) {
            badgeEl.classList.remove('visible', 'has-ot');
            if (activeHarmoMode === 'calendar' && cal.suggested) {
                const shortM = `${cal.suggested.monthKey.substring(4, 6)}/${cal.suggested.monthKey.substring(2, 4)}`;
                if (cal.suggested.totalDetectedOtMins > 0) {
                    badgeEl.textContent = `⏱ +${cal.suggested.totalDetectedOtMins}m`;
                    badgeEl.classList.add('visible', 'has-ot');
                } else if (cal.suggested.status === 'changed' && cal.suggested.isCurrentOrFuture) {
                    badgeEl.textContent = `🔄 ${shortM}`;
                    badgeEl.classList.add('visible', 'has-ot');
                }
            } else if (snap.ready && snap.overtimeMins > 0) {
                badgeEl.textContent = `+${snap.overtimeMins}m`;
                badgeEl.classList.add('visible', 'has-ot');
            } else if (snap.ready && snap.addedCount > 0) {
                badgeEl.textContent = `+${snap.addedCount}`;
                badgeEl.classList.add('visible');
            } else if (snap.ready && snap.hasChanges) {
                badgeEl.textContent = 'HARMO';
                badgeEl.classList.add('visible');
            }
        }

        // Wariant A: na Planie służby auto-toast wyskakuje WYŁĄCZNIE przy realnie wykrytych nadgodzinach (nie spamuje dla nowego miesiąca)
        if (
            activeHarmoMode === 'calendar' &&
            cal.suggested &&
            cal.suggested.totalDetectedOtMins > 0 &&
            cal.suggested.sourcePriority >= 2
        ) {
            const promptKey = `${cal.suggested.monthKey}:${cal.suggested.fingerprint}`;
            const dismissedMap = getDismissedToastsMap();
            if (!promptedCalendarMonths.has(promptKey) && !dismissedMap[promptKey]) {
                promptedCalendarMonths.add(promptKey);
                showHarmoNewMonthToast(cal.suggested);
            }
        }

        // 2. Karta Mostu HARMO w głównym panelu
        const metaEl = document.getElementById('cn-harmo-meta');
        const monthRowEl = document.getElementById('cn-harmo-month-row');
        const monthSelectEl = document.getElementById('cn-harmo-month-select');
        const pillsEl = document.getElementById('cn-harmo-pills');
        const changesEl = document.getElementById('cn-harmo-changes');
        const statusEl = document.getElementById('cn-harmo-status');
        const sendBtn = document.getElementById('cn-btn-harmo-send');

        if (!metaEl || !pillsEl || !changesEl || !sendBtn) return;

        if (activeHarmoMode === 'calendar' && cal.list.length > 0) {
            if (!selectedHarmoMonthKey || !cal.list.some(m => m.monthKey === selectedHarmoMonthKey)) {
                selectedHarmoMonthKey = cal.suggested ? cal.suggested.monthKey : cal.list[0].monthKey;
            }
            const activeMonth = cal.list.find(m => m.monthKey === selectedHarmoMonthKey) || cal.list[0];

            if (monthRowEl && monthSelectEl) {
                monthRowEl.style.display = 'block';
                const optsHtml = cal.list.map(m => {
                    const tag = m.status === 'new'
                        ? ' — NOWY'
                        : (m.status === 'changed' ? ' — ZMIANA' : (m.syncedViaHarmo ? ' — ☁️ w HARMO' : ' — ✓ zsynchronizowano'));
                    return `<option value="${escapeHarmoHtml(m.monthKey)}"${m.monthKey === activeMonth.monthKey ? ' selected' : ''}>${escapeHarmoHtml(m.label)} (${m.events.length} wpisów)${tag}</option>`;
                }).join('');
                if (monthSelectEl.innerHTML !== optsHtml) {
                    monthSelectEl.innerHTML = optsHtml;
                }
                monthSelectEl.value = activeMonth.monthKey;
            }

            sendBtn.disabled = false;
            sendBtn.textContent = `📅 Wyślij harmonogram (${activeMonth.label}) do HARMO`;
            metaEl.textContent = `Kalendarz IVU • Wykryto ${cal.list.length} mies. (przewiń kalendarz, aby zeskanować kolejne)`;
            if (statusEl) {
                if (activeMonth.status === 'new') {
                    statusEl.textContent = 'Do wysłania';
                    statusEl.style.color = '#15803d';
                } else if (activeMonth.status === 'changed') {
                    statusEl.textContent = '● Zmiany w planie!';
                    statusEl.style.color = '#d97706';
                } else if (activeMonth.syncedViaHarmo) {
                    statusEl.textContent = '☁️ Już w HARMO';
                    statusEl.style.color = '#1d4ed8';
                } else {
                    statusEl.textContent = '✓ Zsynchronizowano';
                    statusEl.style.color = '#1d4ed8';
                }
            }

            const pills = [
                `<span class="cn-harmo-pill added">🚂 Służby: ${activeMonth.shiftCount}</span>`,
                `<span class="cn-harmo-pill">🛌 Wolne/inne: ${activeMonth.offCount}</span>`
            ];
            if (activeMonth.totalDetectedOtMins > 0) {
                pills.push(`<span class="cn-harmo-pill ot">⏱ Nadgodziny z opóźnień: +${activeMonth.totalDetectedOtMins}m (${activeMonth.overtimeEvents.length})</span>`);
            }
            if (activeMonth.status === 'new') {
                pills.push('<span class="cn-harmo-pill">📅 Nie wykryto jeszcze w HARMO</span>');
            } else if (activeMonth.status === 'changed') {
                pills.push('<span class="cn-harmo-pill danger">🔄 Różnice względem HARMO</span>');
            } else if (activeMonth.syncedViaHarmo) {
                pills.push('<span class="cn-harmo-pill ot">☁️ Zgodny z HARMO</span>');
            }
            pillsEl.innerHTML = pills.join('');
            if (activeMonth.overtimeEvents && activeMonth.overtimeEvents.length > 0) {
                changesEl.innerHTML = activeMonth.overtimeEvents
                    .slice(0, 5)
                    .map(ev => `<li>${escapeHarmoHtml(ev.d.slice(8, 10) + '.' + ev.d.slice(5, 7))} ${escapeHarmoHtml(ev.s)}: ${escapeHarmoHtml(ev.pEt || '')} → ${escapeHarmoHtml(ev.et || '')} (+${ev.ot} min)</li>`)
                    .join('');
                changesEl.style.display = 'block';
            } else {
                changesEl.style.display = 'none';
                changesEl.innerHTML = '';
            }
            const markSyncedBtnCal = document.getElementById('cn-btn-harmo-mark-synced');
            if (markSyncedBtnCal) {
                markSyncedBtnCal.style.display = activeMonth.status !== 'synced' ? 'block' : 'none';
            }
            const tplBtnCal = document.getElementById('cn-btn-harmo-template');
            if (tplBtnCal) tplBtnCal.style.display = 'none';
            return;
        }

        const markSyncedBtnDuty = document.getElementById('cn-btn-harmo-mark-synced');
        if (markSyncedBtnDuty) markSyncedBtnDuty.style.display = 'none';
        if (monthRowEl) monthRowEl.style.display = 'none';
        sendBtn.textContent = '🚀 Wyślij zmiany do HARMO';

        // Przycisk eksportu szablonu służby do Edytora Służb HARMO (dostępny na widoku /mbweb/duty-detail/*)
        const tplBtn = document.getElementById('cn-btn-harmo-template');
        if (tplBtn) {
            const tpl = extractDutyTemplateFromDetail();
            if (tpl && tpl.pociagi.length > 0) {
                tplBtn.style.display = 'block';
                tplBtn.textContent = `🛠️ Szablon ${tpl.nazwa} → Edytor HARMO (${tpl.pociagi.length} poc.)`;
            } else {
                tplBtn.style.display = 'none';
            }
        }

        if (!snap.ready) {
            metaEl.textContent = 'Otwórz Plan służby (harmonogram miesiąca) lub kartę pracy, aby automatycznie wykryć dane dla HARMO.';
            pillsEl.innerHTML = '';
            changesEl.style.display = 'none';
            changesEl.innerHTML = '';
            if (statusEl) {
                statusEl.textContent = 'Oczekiwanie';
                statusEl.style.color = '#1d4ed8';
            }
            sendBtn.disabled = true;
            return;
        }

        sendBtn.disabled = false;
        const plDate = snap.meta.date.split('-').reverse().join('.');
        const timeRange = (snap.stats.timeStart && snap.stats.timeEnd) ? `${snap.stats.timeStart}–${snap.stats.timeEnd}` : 'brak godz.';
        metaEl.textContent = `${snap.meta.shiftCode || 'Służba'} • ${plDate} • ${timeRange}`;
        if (statusEl) {
            statusEl.textContent = snap.hasChanges ? '● Wykryto zmiany!' : 'Gotowe do wysyłki';
            statusEl.style.color = snap.hasChanges ? '#15803d' : '#1d4ed8';
        }

        const pills = [];
        if (snap.stats.dangerMins > 0) {
            pills.push(`<span class="cn-harmo-pill danger">⚠ Niebezp.: ${snap.stats.dangerMins}m</span>`);
        }
        if (snap.overtimeMins > 0) {
            pills.push(`<span class="cn-harmo-pill ot">⏱ Nadgodziny: +${snap.overtimeMins}m</span>`);
        }
        if (snap.addedCount > 0) {
            pills.push(`<span class="cn-harmo-pill added">➕ Dodatkowe: +${snap.addedCount}</span>`);
        }
        if (snap.removedCount > 0) {
            pills.push(`<span class="cn-harmo-pill">➖ Usunięte: ${snap.removedCount}</span>`);
        }
        if (snap.modifiedCount > 0) {
            pills.push(`<span class="cn-harmo-pill">✏️ Zmieniono: ${snap.modifiedCount}</span>`);
        }
        if (snap.notes) {
            pills.push(`<span class="cn-harmo-pill">💬 Komentarz / opóźnienia</span>`);
        }
        pillsEl.innerHTML = pills.join('');

        if (snap.changes.length > 0) {
            changesEl.innerHTML = snap.changes
                .slice(0, 5)
                .map(c => `<li>${escapeHarmoHtml(c)}</li>`)
                .join('');
            changesEl.style.display = 'block';
        } else {
            changesEl.style.display = 'none';
            changesEl.innerHTML = '';
        }
    };

    // Nieblokujący toast proponujący synchronizację z HARMO po kliknięciu wysyłki w IVU
    const harmoToast = document.createElement('div');
    harmoToast.id = 'cn-harmo-toast';
    harmoToast.setAttribute('role', 'status');
    harmoToast.setAttribute('aria-live', 'polite');
    document.body.appendChild(harmoToast);
    let harmoToastTimer = null;

    const showHarmoSyncToast = (snap) => {
        const parts = [];
        if (snap.overtimeMins > 0) parts.push(`+${snap.overtimeMins} min nadgodzin`);
        if (snap.stats.dangerMins > 0) parts.push(`${snap.stats.dangerMins} min niebezp.`);
        if (snap.addedCount > 0) parts.push(`+${snap.addedCount} dod. czynność`);
        if (snap.modifiedCount > 0 && parts.length === 0) parts.push(`zmiany w ${snap.modifiedCount} czynnościach`);
        const summary = parts.length > 0 ? parts.join(', ') : 'dane służby';

        harmoToast.innerHTML = `
            <div class="cn-harmo-toast-row">
                <div class="cn-harmo-toast-text">
                    <b>🔗 Wykryto zmiany w IVU (${escapeHarmoHtml(snap.meta.shiftCode || snap.meta.date)})</b><br>
                    ${escapeHarmoHtml(summary)} — zsynchronizować z HARMO?
                </div>
            </div>
            <div class="cn-harmo-toast-actions">
                <button type="button" class="cn-harmo-toast-btn primary" id="cn-harmo-toast-go">🚀 Wyślij do HARMO</button>
                <button type="button" class="cn-harmo-toast-btn close" id="cn-harmo-toast-close">Później</button>
            </div>
        `;
        harmoToast.classList.add('open');

        const goBtn = document.getElementById('cn-harmo-toast-go');
        const closeToastBtn = document.getElementById('cn-harmo-toast-close');
        if (goBtn) goBtn.onclick = () => { harmoToast.classList.remove('open'); openInHarmo(); };
        if (closeToastBtn) closeToastBtn.onclick = () => harmoToast.classList.remove('open');

        if (harmoToastTimer) clearTimeout(harmoToastTimer);
        harmoToastTimer = setTimeout(() => harmoToast.classList.remove('open'), 15000);
    };

    const btnHarmoSend = document.getElementById('cn-btn-harmo-send');
    if (btnHarmoSend) {
        btnHarmoSend.onclick = openInHarmo;
    }

    const btnHarmoTemplate = document.getElementById('cn-btn-harmo-template');
    if (btnHarmoTemplate) {
        btnHarmoTemplate.onclick = openDutyTemplateInHarmoEditor;
    }

    const btnHarmoMarkSynced = document.getElementById('cn-btn-harmo-mark-synced');
    if (btnHarmoMarkSynced) {
        btnHarmoMarkSynced.onclick = () => {
            const cal = scanCalendarMonthsFromDOM();
            const key = selectedHarmoMonthKey || cal.suggested?.monthKey;
            const monthObj = cal.list.find(m => m.monthKey === key) || cal.suggested;
            if (!monthObj) return;
            markMonthSyncedInStorage(monthObj.monthKey, monthObj.fingerprint);
            dismissToastPermanently(`${monthObj.monthKey}:${monthObj.fingerprint}`);
            harmoToast.classList.remove('open');
            refreshHarmoBridgeUI();
        };
    }

    const harmoMonthSelect = document.getElementById('cn-harmo-month-select');
    if (harmoMonthSelect) {
        harmoMonthSelect.addEventListener('change', (e) => {
            selectedHarmoMonthKey = e.target.value;
            refreshHarmoBridgeUI();
        });
    }

    // Nasłuch przewijania kalendarza (virtual-scroll w IVU.pad doładowuje kolejne miesiące przy przewijaniu)
    document.addEventListener('scroll', (e) => {
        if (isOwnUiTarget(e.target)) return;
        if (isCalendarViewPath()) scheduleHarmoScan();
    }, true);

    // Automatyczne śledzenie edycji użytkownika w IVU (godziny, dodawanie/usuwanie czynności, komentarze, przycisk wysyłki)
    let harmoWatchDebounce = null;
    const scheduleHarmoScan = () => {
        if (harmoWatchDebounce) clearTimeout(harmoWatchDebounce);
        harmoWatchDebounce = setTimeout(() => {
            refreshHarmoBridgeUI();
        }, 350);
    };

    const isOwnUiTarget = (el) => Boolean(
        el && typeof el.closest === 'function' &&
        el.closest('#cn-box, #cn-backdrop, #cn-modal, #cn-overlay, #cn-harmo-toast, #userscripts-cn-float-btn')
    );

    document.addEventListener('input', (e) => {
        if (isOwnUiTarget(e.target)) return;
        scheduleHarmoScan();
    }, true);

    document.addEventListener('change', (e) => {
        if (isOwnUiTarget(e.target)) return;
        scheduleHarmoScan();
    }, true);

    document.addEventListener('click', (e) => {
        if (isOwnUiTarget(e.target)) return;
        const target = e.target;
        if (!target || typeof target.closest !== 'function') return;

        // Kliknięcie przycisku wysyłki wykazu w IVU -> zaproponuj nieblokujący eksport do HARMO
        if (target.closest('[data-cy="actual-duty-detail-send-button"]')) {
            const snap = buildHarmoBridgeSnapshot();
            if (snap.ready && (snap.hasChanges || snap.stats.dangerMins > 0)) {
                showHarmoSyncToast(snap);
            }
            return;
        }

        // Dodanie / usunięcie czynności lub wybór typu w overlay Angular CDK
        if (
            target.closest('[data-cy="actual-duty-component-add-button"], [data-cy="actual-duty-component-delete-button"], .cdk-overlay-pane')
        ) {
            scheduleHarmoScan();
        }
    }, true);

    const harmoDomObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
            if (isOwnUiTarget(m.target)) continue;
            if (m.addedNodes.length > 0 || m.removedNodes.length > 0) {
                scheduleHarmoScan();
                return;
            }
        }
    });
    if (document.body) {
        harmoDomObserver.observe(document.body, { childList: true, subtree: true });
    }

    // Wczytanie stanu miesięcy z HARMO (zsynchronizowanego po cichu na harmo-ic.web.app) oraz odświeżenie po powrocie na kartę
    loadHarmoCloudMonthsState().then(() => {
        setTimeout(refreshHarmoBridgeUI, 1000);
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            loadHarmoCloudMonthsState().then(refreshHarmoBridgeUI);
        }
    });
})();