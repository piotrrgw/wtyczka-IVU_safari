// ==UserScript==
// @name         IVU.plan Dark Mode & Clear Cache
// @namespace    https://github.com/quoid/userscripts
// @version      1.7
// @description  Ciemny motyw dla Irena i Portal Intercity (obsługa IVU.pad Angular 21 i natywnego dark-theme) oraz czyszczenie pamięci (bez przeładowania).
// @match        *://irena1.intercity.pl/*
// @match        *://portal.intercity.pl/*
// @require      https://cdn.jsdelivr.net/npm/darkreader@4.9.120/darkreader.min.js
// @grant        none
// @updateURL    https://raw.githubusercontent.com/piotrrgw/wtyczka-IVU_safari/main/iOS/ciemny-motyw_iOS-macOS-safari.js
// @downloadURL  https://raw.githubusercontent.com/piotrrgw/wtyczka-IVU_safari/main/iOS/ciemny-motyw_iOS-macOS-safari.js
// ==/UserScript==

/*
 * Wersja aplikacji: v1.7
 * Updated: 2026-12-23
 * Changes: Obsługa nowego paska IVU.pad Angular 21 (mat-toolbar[data-cy="ivu-app-bar"] / ivu-app-bar-profile-button / /pad/),
 *          wykrywanie natywnego motywu body.dark-theme (bez podwójnej inwersji DarkReader) oraz odporność na nawigację SPA.
 * Autorzy: Piotr M 🚂, Thundo & Gemini
 */

(function() {
    'use strict';

    // 1. Zabezpieczenie: Skrypt uruchamia się tylko w głównym oknie, ignoruje iframes
    if (window.top !== window.self) return;

    const hasNativeDarkTheme = () => {
        return Boolean(
            document.body?.classList?.contains('dark-theme') ||
            document.documentElement?.classList?.contains('dark-theme')
        );
    };

    let usesNativeTheme = hasNativeDarkTheme();
    const savedState = localStorage.getItem('userscripts-darkmode-state') || 'false';
    let isDarkMode = usesNativeTheme ? true : (savedState === 'true');

    if (usesNativeTheme) {
        if (localStorage.getItem('userscripts-native-dark-disabled') === 'true') {
            document.body?.classList?.remove('dark-theme');
            isDarkMode = false;
        }
    } else if (isDarkMode && typeof DarkReader !== 'undefined') {
        DarkReader.enable({
            brightness: 100,
            contrast: 100,
            sepia: 0
        });
    }

    function toggleDarkMode() {
        // Sprawdź dynamicznie, czy strona Angular przełączyła się na natywny dark-theme
        if (!usesNativeTheme && hasNativeDarkTheme()) {
            usesNativeTheme = true;
            if (typeof DarkReader !== 'undefined') DarkReader.disable();
        }

        if (usesNativeTheme) {
            if (typeof DarkReader !== 'undefined') DarkReader.disable();
            const nowDark = document.body?.classList?.toggle('dark-theme');
            isDarkMode = Boolean(nowDark);
            localStorage.setItem('userscripts-native-dark-disabled', isDarkMode ? 'false' : 'true');
            return;
        }

        if (typeof DarkReader === 'undefined') return;
        if (isDarkMode) {
            DarkReader.disable();
            isDarkMode = false;
            localStorage.setItem('userscripts-darkmode-state', 'false');
        } else {
            DarkReader.enable({
                brightness: 100,
                contrast: 90,
                sepia: 10
            });
            isDarkMode = true;
            localStorage.setItem('userscripts-darkmode-state', 'true');
        }
    }

    function clearIvuMemory() {
        const userConfirmed = window.confirm("Rozpoczynasz proces czyszczenia pamięci podręcznej IVU. Czy chcesz kontynuować?");
        if (userConfirmed) {
            localStorage.clear();
            sessionStorage.clear();
            // Automatyczne przeładowanie zostało usunięte zgodnie z Twoją prośbą.
        }
    }

    // Zgodność z WCAG i EAA: dedykowane aria-label oraz spójny styl dla starego IVU i nowego Angular Material <mat-toolbar>
    const createButtonsHTML = (isMaterialToolbar) => {
        const btnStyle = isMaterialToolbar
            ? 'display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; cursor: pointer; color: inherit; border-radius: 50%; background: transparent; border: none; padding: 0; margin: 0 2px;'
            : 'cursor: pointer; margin-right: 8px;';
        const clearStyle = isMaterialToolbar
            ? 'display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; cursor: pointer; color: inherit; border-radius: 50%; background: transparent; border: none; padding: 0; margin: 0 2px;'
            : 'cursor: pointer;';

        const darkModeButtonHTML = `
            <a id="userscripts-darkmode-button" class="ivupad-action-button ivupad-action-button--round" role="button" tabindex="0" aria-label="Przełącz ciemny motyw" title="Przełącz ciemny motyw" style="${btnStyle}">
                <span style="display: inline-flex; align-items: center;"><i class="material-icons" aria-hidden="true">brightness_6</i></span>
            </a>`;

        const clearMemoryButtonHTML = `
            <a id="userscripts-clearmemory-button" class="ivupad-action-button ivupad-action-button--round" role="button" tabindex="0" aria-label="Wyczyść pamięć podręczną" title="Wyczyść pamięć" style="${clearStyle}">
                <span style="display: inline-flex; align-items: center;"><i class="material-icons" aria-hidden="true">delete</i></span>
            </a>`;

        return darkModeButtonHTML + clearMemoryButtonHTML;
    };

    const bindButtons = () => {
        const darkBtn = document.getElementById('userscripts-darkmode-button');
        const clearBtn = document.getElementById('userscripts-clearmemory-button');
        if (darkBtn && !darkBtn.dataset.bound) {
            darkBtn.dataset.bound = '1';
            darkBtn.addEventListener('click', toggleDarkMode);
            darkBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleDarkMode(); } });
        }
        if (clearBtn && !clearBtn.dataset.bound) {
            clearBtn.dataset.bound = '1';
            clearBtn.addEventListener('click', clearIvuMemory);
            clearBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); clearIvuMemory(); } });
        }
    };

    let fallbackCounter = 0;
    // Ciągła obserwacja lekka pod SPA (Angular może przeładować <ivu-app-bar> przy przejściu /pad/ <-> /mbweb/*)
    setInterval(function() {
        // Zabezpieczenie na wypadek późnego dodania klasy dark-theme przez Angular po załadowaniu
        if (!usesNativeTheme && hasNativeDarkTheme()) {
            usesNativeTheme = true;
            if (typeof DarkReader !== 'undefined') DarkReader.disable();
            if (localStorage.getItem('userscripts-native-dark-disabled') === 'true') {
                document.body?.classList?.remove('dark-theme');
                isDarkMode = false;
            } else {
                isDarkMode = true;
            }
        }

        if (document.getElementById('userscripts-darkmode-button') && document.getElementById('userscripts-clearmemory-button')) {
            return;
        }

        // 1. Nowy IVU.pad Angular 21 (/mbweb/*): przycisk profilu po prawej stronie <ivu-app-bar>
        const profileBtn = document.querySelector('button[data-cy="ivu-app-bar-profile-button"]');
        if (profileBtn) {
            profileBtn.insertAdjacentHTML('beforebegin', createButtonsHTML(true));
            bindButtons();
            return;
        }

        // 2. Starszy IVU.pad: klasyczny przycisk użytkownika
        const legacyUserBtn = document.querySelector(
            '#ivupad-button-main-user, [data-cy="ivupad-button-main-user"], [data-cy*="main-user"], [data-cy*="user-button"], [data-cy*="user-menu"], .ivupad-action-button--user'
        );
        if (legacyUserBtn) {
            legacyUserBtn.insertAdjacentHTML('afterend', createButtonsHTML(false));
            bindButtons();
            return;
        }

        // 3. Fallback: pasek narzędzi /pad/ (Angular 20 <ivu-app-bar><mat-toolbar>) lub dowolny nagłówek
        fallbackCounter++;
        if (fallbackCounter > 4) {
            const matAppBar = document.querySelector('mat-toolbar[data-cy="ivu-app-bar"] .rightList, mat-toolbar[data-cy="ivu-app-bar"], ivu-app-bar mat-toolbar');
            if (matAppBar) {
                matAppBar.insertAdjacentHTML('beforeend', createButtonsHTML(true));
                bindButtons();
                return;
            }
            const headerBar = document.querySelector('header .flex, nav .flex, header, nav, .ivupad-navbar, [data-cy*="navbar"], [data-cy*="header"]');
            if (headerBar) {
                headerBar.insertAdjacentHTML('beforeend', createButtonsHTML(false));
                bindButtons();
            }
        }
    }, 500);

})();