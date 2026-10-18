// ==UserScript==
// @name         Czas Niebezpieczny (Mobile v3.15.2)
// @namespace    http://tampermonkey.net/
// @version      3.15.2
// @description  Czytelna nakładka. Wstawianie opóźnień (kolejkowanie), ulepszony layout i wizualne wyróżnianie zmienionych pól IVU.
// @author       Piotr M 🚂, Thundo, Gemini
// @icon         data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🚂</text></svg>
// @match        *://irena1.intercity.pl/*
// @match        *://portal.intercity.pl/*
// @grant        none
// @updateURL    https://raw.githubusercontent.com/piotrrgw/wtyczka-IVU_safari/main/iOS/czas-niebezpieczny_iOS-safari.js
// @downloadURL  https://raw.githubusercontent.com/piotrrgw/wtyczka-IVU_safari/main/iOS/czas-niebezpieczny_iOS-safari.js
// ==/UserScript==

(function() {
    'use strict';

    if (window.top !== window.self) return;

    const CURRENT_VERSION = '3.15.2';
    const SCRIPT_URL = 'https://raw.githubusercontent.com/piotrrgw/wtyczka-IVU_safari/main/iOS/czas-niebezpieczny_iOS-safari.js';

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

    // --- PRZYCISK W GÓRNYM PASKU ---
    const buttonHTML = `
        <a id="userscripts-cn-button" class="ivupad-action-button ivupad-action-button--round" role="button" aria-label="Otwórz Czas Niebezpieczny" style="cursor: pointer;">
            <span><i class="material-icons" aria-hidden="true">timelapse</i></span>
        </a>`;

    setInterval(function() {
        const targetElement = document.querySelector('#ivupad-button-main-user');
        if (targetElement && !document.getElementById('userscripts-cn-button')) {
            targetElement.insertAdjacentHTML('afterend', buttonHTML);
            const btn = document.getElementById('userscripts-cn-button');
            if (btn) btn.addEventListener('click', toggleBoxOpen);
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

    // --- 2. STYLE (ZMODERNIZOWANY LAYOUT MOBILE) ---
    const style = document.createElement('style');
    style.innerHTML = `
        #cn-box { display: none; position: fixed; top: 5%; left: 5%; width: 90%; max-width: 400px; max-height: 90vh; overflow-y: auto; background: #ffffff; border-radius: 16px; border: none; box-shadow: 0 10px 40px rgba(0, 36, 94, 0.25); z-index: 10000; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-sizing: border-box; }
        #cn-box.open { display: block; }
        .cn-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; border-bottom: 2px solid #f59e0b; padding-bottom: 12px; }
        .cn-t { font-weight: 800; font-size: 20px; color: #004494; letter-spacing: -0.5px; }
        .cn-x { font-size: 32px; color: #94a3b8; cursor: pointer; padding: 5px; line-height: 1; transition: color 0.2s; }
        .cn-x:active { color: #e11d48; }

        .cn-b { width: 100%; padding: 14px; border: none; border-radius: 10px; color: white; font-weight: 700; cursor: pointer; text-transform: uppercase; font-size: 14px; margin-bottom: 12px; transition: transform 0.1s, filter 0.2s; }
        .cn-b:active { transform: scale(0.98); }
        #cn-c { background: linear-gradient(135deg, #004494, #003377); box-shadow: 0 4px 10px rgba(0, 68, 148, 0.3); }
        #cn-btn-smart-shift { background: linear-gradient(135deg, #f59e0b, #d97706); box-shadow: 0 4px 10px rgba(245, 158, 11, 0.3); margin-top: 5px; margin-bottom: 20px; }
        #cn-btn-insert-all { background: linear-gradient(135deg, #16a34a, #15803d); margin-top: 10px; box-shadow: 0 4px 10px rgba(22, 163, 74, 0.3); letter-spacing: 0.5px; }

        #cn-btn-add-to-list { background: #f0f9ff; color: #0284c7; border: 2px dashed #7dd3fc; text-transform: none; font-size: 14px; padding: 12px; box-shadow: none; font-weight: 600; margin-top: 5px; }
        #cn-btn-add-to-list:active { background: #e0f2fe; border-color: #38bdf8; }

        .cn-stat-box { padding: 12px; border-radius: 10px; font-weight: bold; text-align: center; border: 1px solid; }
        #cn-res-n { background: #f8fafc; border-color: #e2e8f0; color: #0f172a; font-size: 18px; margin-bottom: 10px; }
        .cn-stat-row { display: flex; gap: 10px; margin-bottom: 20px; }
        #cn-res-work { flex: 1; background: #eff6ff; border-color: #bfdbfe; color: #1e3a8a; font-size: 14px; }
        #cn-res-break { flex: 1; background: #f0fdf4; border-color: #bbf7d0; color: #166534; font-size: 14px; }

        #cn-update-notice { background: #f59e0b; color: #fff; padding: 10px; text-align: center; font-size: 14px; font-weight: bold; border-radius: 8px; margin-bottom: 15px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px; }
        .cn-btn-outline { width: 100%; padding: 14px; border: 2px solid #004494; background: #fff; color: #004494; border-radius: 10px; font-weight: 700; cursor: pointer; font-size: 15px; text-align: center; margin-bottom: 10px; display: flex; align-items: center; justify-content: center; gap: 8px; transition: all 0.2s; }
        .cn-btn-outline:hover, .cn-btn-outline[aria-expanded="true"] { background: #eff6ff; }

        #cn-delay-container { display: none; flex-direction: column; gap: 14px; margin-bottom: 15px; padding: 16px; background: #f8fafc; border-radius: 12px; border: 1px solid #e2e8f0; }
        .cn-label { display: block; font-size: 12px; color: #475569; font-weight: 700; margin-bottom: 6px; }

        .cn-input, .cn-select { width: 100%; padding: 12px 14px; border: 1px solid #cbd5e1; border-radius: 8px; box-sizing: border-box; font-size: 16px; background-color: #fff !important; color: #0f172a !important; transition: all 0.2s; box-shadow: inset 0 1px 2px rgba(0,0,0,0.03); }
        .cn-select { appearance: auto; -webkit-appearance: auto; height: 46px; }
        .cn-input:focus, .cn-select:focus { outline: none; border-color: #f59e0b; box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.15); }

        #cn-del-preview { background: #f1f5f9; border: 1px dashed #cbd5e1; padding: 12px; border-radius: 8px; font-family: monospace; font-size: 13px; color: #475569; min-height: 20px; word-break: break-word; }

        #cn-l { max-height: 160px; overflow-y: auto; font-size: 13px; color: #334155; margin-top: 15px; padding-right: 5px; }
        .cn-item { margin-bottom: 8px; padding: 12px; background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; border-left: 4px solid #004494; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
        .cn-ft { font-size: 11px; color: #94a3b8; text-align: center; margin-top: 20px; border-top: 1px solid #f1f5f9; padding-top: 12px; line-height: 1.5; }
    `;
    document.head.appendChild(style);

    // --- 3. INTERFEJS GŁÓWNY ---
    const box = document.createElement('div');
    box.id = 'cn-box';
    box.innerHTML = `
        <div class="cn-head"><span class="cn-t">Czas Niebezpieczny</span><span class="cn-x" role="button" aria-label="Zamknij">×</span></div>

        <button class="cn-b" id="cn-c">Przelicz Wykaz</button>
        <button class="cn-b" id="cn-btn-smart-shift">Inteligentne Przesunięcie</button>

        <div id="cn-res-n" class="cn-stat-box" aria-live="polite">Czas Niebezpieczny: -</div>
        <div class="cn-stat-row" aria-live="polite">
            <div id="cn-res-work" class="cn-stat-box" title="Czas od rozpoczęcia pierwszej do zakończenia ostatniej czynności">Czas pracy: -</div>
            <div id="cn-res-break" class="cn-stat-box" title="Łączny czas wszystkich przerw">Przerwa: -</div>
        </div>

        <button id="cn-btn-delay" class="cn-btn-outline" aria-expanded="false">
            <span style="font-size:20px;">🚆</span> Zgłoś opóźnienie pociągu
        </button>

        <div id="cn-delay-container" aria-live="polite">
            <div>
                <label class="cn-label" for="cn-del-nr">Numer pociągu <span style="color:#e11d48;">*</span></label>
                <input type="number" id="cn-del-nr" placeholder="np. 18114" class="cn-input">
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

            <div>
                <label class="cn-label" for="cn-del-tm">Czas opóźnienia [min] (opcjonalnie)</label>
                <input type="number" id="cn-del-tm" placeholder="np. 20" class="cn-input">
            </div>

            <div id="cn-del-preview">Podgląd: (wypełnij formularz)</div>

            <button id="cn-btn-add-to-list" class="cn-b">➕ Dodaj pociąg do listy</button>
            <div id="cn-pending-delays"></div>
        </div>

        <button id="cn-btn-insert-all" class="cn-b">WSTAW KOMENTARZ</button>

        <div id="cn-l">Gotowy do pracy...</div>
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

    function toggleBoxOpen() {
        box.classList.toggle('open');
        if (!checkedForUpdate) { checkForUpdates(); checkedForUpdate = true; }
    }
    box.querySelector('.cn-x').onclick = () => box.classList.remove('open');

    const getActualTime = (container) => {
        if (!container) return null;
        const timeInput = container.querySelector('input[type="time"].actual-duty-time-field-input, input[type="time"]');
        if (timeInput && timeInput.value) return timeInput.value;
        const textInput = container.querySelector('input.actual-duty-time-field-input:not([type="hidden"])');
        if (textInput && textInput.value) { const match = textInput.value.match(/\d{1,2}:\d{2}/); if (match) return match[0]; }
        const changedLabel = container.querySelector('.changed-label');
        if (changedLabel && changedLabel.textContent) { const match = changedLabel.textContent.match(/\d{1,2}:\d{2}/); if (match) return match[0]; }
        return null;
    };

    const calculate = () => {
        const items = document.querySelectorAll(".component-info.list-item");
        const listContainer = document.getElementById('cn-l');
        listContainer.innerHTML = "";

        totalMinutes = 0; totalBreakMinutes = 0; totalWorkMinutes = 0;
        let firstStartTime = null, currentShiftEnd = null;

        items.forEach(item => {
            const inputType = item.querySelector('.actual-duty-component-type input');
            const labelType = item.querySelector('.actual-duty-component-type .changed-label');
            const id = inputType?.getAttribute('data-val');
            const currentName = labelType ? labelType.textContent.trim() : (inputType ? inputType.value : "");

            const startContainer = item.querySelector('.actual-duty-time-field-start');
            const endContainer = item.querySelector('.actual-duty-time-field-end');

            const startStr = getActualTime(startContainer);
            const endStr = getActualTime(endContainer);

            if (startStr && endStr) {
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
                    } else if (normCurrent.includes('objęcie pociągu') || normCurrent.includes('przyjęcie pojazdu')) {
                        rule = { name: currentName || "Objęcie pociągu / Przyjęcie pojazdu", limit: 20 };
                    } else if (normCurrent.includes('przekazanie pociągu') || normCurrent.includes('zdanie pojazdu')) {
                        rule = { name: currentName || "Przekazanie pociągu / Zdanie pojazdu", limit: 10 };
                    } else if (normCurrent.includes('próba hamulca')) {
                        rule = { name: currentName || "DK Próba hamulca", limit: null };
                    } else if (normCurrent.includes('kierownik manewrów') || normCurrent.includes('prace manewrowe')) {
                        rule = { name: currentName || "DK Kierownik manewrów", limit: null };
                    }
                }

                if (rule) {
                    const counted = rule.limit ? Math.min(duration, rule.limit) : duration;
                    totalMinutes += counted;
                    listContainer.innerHTML += `<div class="cn-item"><b>${startStr} - ${endStr}</b>: ${counted} min<br><small>${rule.name}</small></div>`;
                }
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

    const renderPendingDelays = () => {
        const container = document.getElementById('cn-pending-delays');
        if (pendingDelays.length === 0) {
            container.innerHTML = '';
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

    const updatePreview = () => {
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

        document.getElementById('cn-del-preview').innerText = txt ? `Podgląd: ${txt}` : 'Podgląd: (wypełnij formularz)';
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

        const commentArea = document.querySelector("#comment");
        if (!commentArea) return alert("Nie znaleziono pola komentarza w systemie! (Zapisz/Zastosuj wykaz przed dodaniem komentarza)");

        let currentText = commentArea.value;
        let textWithoutN = currentText.replace(/N:\s*\d+m/g, "").trim();

        pendingDelays.forEach(d => {
            if (!textWithoutN.includes(d)) {
                textWithoutN = textWithoutN ? `${textWithoutN}\n${d}` : d;
            }
        });

        const finalN = `N: ${totalMinutes}m`;
        commentArea.value = textWithoutN ? `${finalN}\n${textWithoutN}` : finalN;

        commentArea.dispatchEvent(new Event('input', { bubbles: true }));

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

        alert("Komentarz systemowy pomyślnie zaktualizowany!");
    };

    document.getElementById('cn-c').onclick = calculate;

    // --- 6. LOGIKA INTELIGENTNEGO PRZESUNIĘCIA (Z WYRÓŻNIENIEM WIZUALNYM) ---
    document.getElementById('cn-btn-smart-shift').onclick = function() {
        const components = [];
        let i = 0;

        while (document.getElementById(`components_${i}_startTime`)) {
            const typeEl = document.getElementById(`components_${i}_type`);
            const startEl = document.getElementById(`components_${i}_startTime`);
            const endEl = document.getElementById(`components_${i}_endTime`);

            if (startEl && endEl && startEl.value && endEl.value) {
                components.push({
                    index: i,
                    type: typeEl ? typeEl.value : `Czynność ${i+1}`,
                    start: startEl.value,
                    end: endEl.value
                });
            }
            i++;
        }

        if (components.length === 0) {
            alert("Nie znaleziono czynności. Upewnij się, że wykaz pracy jest rozwinięty i widoczny na ekranie.");
            return;
        }

        let optionsHtmlStart = components.map(c => `<option value="${c.index}" style="color: #000;">${c.index + 1}. ${c.type} (${c.start} - ${c.end})</option>`).join('');
        let optionsHtmlEnd = components.map(c => `<option value="${c.index}" ${c.index === components.length - 1 ? 'selected' : ''} style="color: #000;">${c.index + 1}. ${c.type} (${c.start} - ${c.end})</option>`).join('');

        let modal = document.createElement('div');
        modal.innerHTML = `
            <div id="cn-overlay" style="position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(15, 23, 42, 0.7); z-index:9999; backdrop-filter: blur(4px);"></div>
            <div id="cn-modal" role="dialog" aria-modal="true" style="position:fixed; top:50%; left:50%; transform:translate(-50%,-50%); background:white; padding:20px; border:none; z-index:10000; box-shadow: 0 10px 40px rgba(0,0,0,0.3); border-radius:16px; width:95%; max-width:350px; max-height:90vh; overflow-y:auto; color: #000; font-family: -apple-system, sans-serif;">

                <h4 style="margin-top:0; margin-bottom:15px; font-size:18px; color:#004494; font-weight:800;">Przesuń Zmianę (Globalnie)</h4>

                <label style="font-size:12px; font-weight:700; display:block; margin-bottom:4px; color:#475569;">1. Od której czynności zacząć?</label>
                <select id="cn-shift-start-index" style="width:100%; margin-bottom:12px; padding:10px; font-size:14px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; color:#0f172a;">
                    ${optionsHtmlStart}
                </select>

                <label style="font-size:12px; font-weight:700; display:block; margin-bottom:4px; color:#475569;">2. Na której zakończyć blok?</label>
                <select id="cn-shift-end-index" style="width:100%; margin-bottom:12px; padding:10px; font-size:14px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; color:#0f172a;">
                    ${optionsHtmlEnd}
                </select>

                <label style="font-size:12px; font-weight:700; display:block; margin-bottom:4px; color:#475569;">3. O ile minut?</label>
                <input type="number" id="cn-shift-minutes" placeholder="np. 15 lub -10" style="width:100%; margin-bottom:16px; padding:12px; font-size:16px; border:1px solid #cbd5e1; border-radius:8px; background:#fff; color:#0f172a; box-sizing:border-box; box-shadow: inset 0 1px 2px rgba(0,0,0,0.03);">

                <div style="background: #f8fafc; padding: 12px; border-radius: 10px; border: 1px solid #e2e8f0; margin-bottom: 16px;">
                    <label style="font-size:12px; font-weight:800; display:block; margin-bottom:8px; color:#004494;">Opcje dla PIERWSZEJ czynności w bloku:</label>
                    <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:13px; margin-bottom:6px; color:#334155;">
                        <input type="checkbox" id="cn-shift-first-start" style="width:18px;height:18px;"> Przesuń start
                    </label>
                    <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:13px; color:#334155;">
                        <input type="checkbox" id="cn-shift-first-end" checked style="width:18px;height:18px;"> Przesuń koniec
                    </label>

                    <div id="cn-last-action-options" style="margin-top: 12px; padding-top: 12px; border-top: 1px solid #cbd5e1;">
                        <label style="font-size:12px; font-weight:800; display:block; margin-bottom:8px; color:#004494;">Opcje dla OSTATNIEJ czynności w bloku:</label>
                        <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:13px; margin-bottom:6px; color:#334155;">
                            <input type="checkbox" id="cn-shift-last-start" checked style="width:18px;height:18px;"> Przesuń start
                        </label>
                        <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:13px; color:#334155;">
                            <input type="checkbox" id="cn-shift-last-end" checked style="width:18px;height:18px;"> Przesuń koniec
                        </label>
                    </div>
                </div>

                <div style="display:flex; gap:10px; margin-bottom: 5px;">
                    <button id="cn-modal-ok" style="flex:1; background:linear-gradient(135deg, #f59e0b, #d97706); color:white; font-weight:bold; border:none; border-radius:10px; padding:14px; font-size:14px; cursor:pointer; box-shadow: 0 4px 10px rgba(245, 158, 11, 0.3);">Zastosuj</button>
                    <button id="cn-modal-cancel" style="flex:1; background:#e2e8f0; color:#334155; font-weight:bold; border:none; border-radius:10px; padding:14px; font-size:14px; cursor:pointer;">Anuluj</button>
                </div>

                <div class="cn-ft" style="margin-top: 15px; font-size: 10px; border-top: 1px solid #f1f5f9; padding-top: 10px; color:#94a3b8;">
                    Współautorzy: Piotr M 🚂, Thundo, Gemini | v${CURRENT_VERSION}
                </div>
            </div>
        `;
        document.body.appendChild(modal);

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

                element.value = newTime;

                // --- WIZUALNE WYRÓŻNIENIE EDYTOWANEGO POLA ---
                element.style.transition = "all 0.3s ease";
                element.style.backgroundColor = "#fef08a"; // Jaskrawe, żółte tło (sygnalizujące ostrzeżenie)
                element.style.color = "#b91c1c"; // Ciemnoczerwony, wyraźny tekst
                element.style.fontWeight = "900"; // Ekstra pogrubienie
                element.style.boxShadow = "inset 0 0 5px rgba(245,158,11,0.3)";

                element.dispatchEvent(new Event('input', { bubbles: true }));
                element.dispatchEvent(new Event('change', { bubbles: true }));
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
                    hiddenField = element.parentElement.querySelector(`input[type="hidden"][id*="${fieldType}Seconds"]`) ||
                                  element.closest('.component-info').querySelector(`input[type="hidden"][id*="${fieldType}Seconds"]`);
                }

                if (hiddenField) {
                    hiddenField.value = newSeconds;
                    hiddenField.dispatchEvent(new Event('input', { bubbles: true }));
                    hiddenField.dispatchEvent(new Event('change', { bubbles: true }));
                }
            };

            for (let c of components) {
                const n = c.index;
                if (n < startIndex || n > endIndex) continue;

                const startEl = document.getElementById(`components_${n}_startTime`);
                const endEl = document.getElementById(`components_${n}_endTime`);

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
            alert(`Sukces! Zaktualizowano czasy w interfejsie i bazie o ${shiftMinutes} min. Spójrz na podświetlone na żółto pola formularza przed kliknięciem "Zapisz".`);
        };

        document.getElementById('cn-modal-cancel').onclick = () => modal.remove();
    };
})();