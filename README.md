# Czas Niebezpieczny i Ciemny Motyw - Skrypty dla systemów IVU

Profesjonalne narzędzie wspomagające pracowników w automatycznym wyliczaniu tzw. **czasu niebezpiecznego** w systemach Irena oraz Portal IVU. Narzędzie składa się z dwóch niezależnych skryptów. Jest w pełni zgodne z EAA i WCAG oraz przygotowane do wyświetlania na urządzeniach z małymi ekranami. Działa jako uniwersalny skrypt użytkownika (Userscript) na systemach iOS, macOS, Android oraz Windows.

## 🚀 Kluczowe Funkcje
* **Automatyczne Obliczenia:** System rozpoznaje czynności i stosuje limity:
    * **DK Objęcie pociągu** / **Objęcie pociągu / Przyjęcie pojazdu:** limit do 20 minut.
    * **DK Przekazanie pociągu** / **Przekazanie pociągu / Zdanie pojazdu:** limit do 10 minut.
    * **DK Próba hamulca:** pełny czas rzeczywisty (bez limitu).
    * **DK Kierownik manewrów** / **DK Prace Manewrowe KP:** pełny czas rzeczywisty (bez limitu).
* **Integracja:** Automatyczne wstawianie wyniku (np. `N: 25m`) do komentarza w karcie pracy.
* **Mostek do HARMO (Brutus):** Automatyczne skanowanie i przesyłanie harmonogramu na nowy miesiąc z Planu służby (`#ivu-schedule`) oraz wykrywanie nadgodzin, dodatkowych/zmienionych czynności, minut niebezpiecznych i opóźnień w wykazie pracy (`#ivu-import`) jednym kliknięciem do aplikacji **HARMO (`harmo-ic.web.app`)**.
* **Ciemny motyw:** Osobny, niezależny skrypt wprowadzający nowoczesny, ciemny wygląd systemów IVU, chroniący wzrok podczas pracy w nocy.
* **Obsługiwane platformy:** Narzędzie działa na adresach `irena1.intercity.pl` oraz `portal.intercity.pl`.

---

## 📲 Jak zainstalować?

Proces instalacji jest szybki i nie wymaga wiedzy technicznej. Przygotowaliśmy szczegółowy, prosty poradnik dla każdego urządzenia (iPhone, Mac, Android, Windows).

👉 **[KLIKNIJ TUTAJ, ABY PRZEJŚĆ DO INSTRUKCJI INSTALACJI](INSTRUKCJA_INSTALACJI.md)** 👈

---

## 🛠️ Informacje techniczne
* **Wersja skryptu Czas Niebezpieczny:** v3.18.1
* **Wersja skryptu Ciemny Motyw:** v1.7.1
* **Prywatność:** Projekt działa całkowicie lokalnie w Twojej przeglądarce. Nie wykorzystuje Google Tag Manager (GTM) ani żadnych innych systemów śledzących czy analitycznych.

---

## 👥 Zespół
* **Piotr M 🚂** ([GitHub](https://github.com/piotrrgw))
* **Thundo** ([GitHub](https://github.com/Thundo54))
* **Gemini** (Model AI)

---
Współautorzy: Piotr M 🚂, Thundo & Gemini
Wersja aplikacji: v3.18.1