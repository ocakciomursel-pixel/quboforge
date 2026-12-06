/* SPDX-License-Identifier: Apache-2.0 */
/* QuboForge Global 25-Language Auto-Detection & Dropdown Layer */
(function () {
  'use strict';
  var LANGS = [
    ['en', 'English'], ['tr', 'Türkçe'], ['fr', 'Français'], ['de', 'Deutsch'], ['es', 'Español'],
    ['ar', 'العربية'], ['pt', 'Português'], ['it', 'Italiano'], ['nl', 'Nederlands'], ['ru', 'Русский'],
    ['zh', '中文'], ['ja', '日本語'], ['ko', '한국어'], ['hi', 'हिन्दी'], ['id', 'Bahasa Indonesia'],
    ['pl', 'Polski'], ['uk', 'Українська'], ['sv', 'Svenska'], ['no', 'Norsk'], ['da', 'Dansk'],
    ['fi', 'Suomi'], ['el', 'Ελληνικά'], ['cs', 'Čeština'], ['ro', 'Română'], ['he', 'עברית']
  ];
  var CODES = LANGS.map(function (x) { return x[0]; });
  var RTL = { ar: 1, he: 1 };

  // Phrase map from canonical English UI labels to 23 additional languages
  var PHRASES = {
    'Home': { fr:'Accueil', de:'Startseite', es:'Inicio', ar:'الرئيسية', pt:'Início', it:'Home', nl:'Home', ru:'Главная', zh:'首页', ja:'ホーム', ko:'홈', hi:'होम', id:'Beranda', pl:'Start', uk:'Головна', sv:'Hem', no:'Hjem', da:'Hjem', fi:'Etusivu', el:'Αρχική', cs:'Domů', ro:'Acasă', he:'בית' },
    'Live Studio': { fr:'Studio en direct', de:'Live-Studio', es:'Estudio en vivo', ar:'الاستوديو المباشر', pt:'Estúdio ao vivo', it:'Studio dal vivo', nl:'Live Studio', ru:'Онлайн-студия', zh:'在线工作室', ja:'ライブスタジオ', ko:'라이브 스튜디오', hi:'लाइव स्टूडियो', id:'Studio Langsung', pl:'Studio na żywo', uk:'Онлайн-студія', sv:'Live-studio', no:'Live Studio', da:'Live Studio', fi:'Live-studio', el:'Ζωντανό Στούντιο', cs:'Živé studio', ro:'Studio Live', he:'סטודיו חי' },
    'Documentation': { fr:'Documentation', de:'Dokumentation', es:'Documentación', ar:'التوثيق', pt:'Documentação', it:'Documentazione', nl:'Documentatie', ru:'Документация', zh:'文档', ja:'ドキュメント', ko:'문서', hi:'दस्तावेज़', id:'Dokumentasi', pl:'Dokumentacja', uk:'Документація', sv:'Dokumentation', no:'Dokumentasjon', da:'Dokumentation', fi:'Dokumentaatio', el:'Τεκμηρίωση', cs:'Dokumentace', ro:'Documentație', he:'תיעוד' },
    'Research & Benchmarks': { fr:'Recherche & Benchmarks', de:'Forschung & Benchmarks', es:'Investigación y Benchmarks', ar:'الأبحاث والاختبارات', pt:'Pesquisa e Benchmarks', it:'Ricerca e Benchmark', nl:'Onderzoek & Benchmarks', ru:'Исследования и бенчмарки', zh:'研究与基准', ja:'研究とベンチマーク', ko:'연구 및 벤치마크', hi:'अनुसंधान और बेंचमार्क', id:'Riset & Benchmark', pl:'Badania i Benchmarki', uk:'Дослідження та бенчмарки', sv:'Forskning & Benchmarks', no:'Forskning & Benchmarks', da:'Forskning & Benchmarks', fi:'Tutkimus & Vertailut', el:'Έρευνα & Μετρήσεις', cs:'Výzkum a benchmarky', ro:'Cercetare și Benchmark', he:'מחקר ומדדים' },
    'Industrial Solutions': { fr:'Solutions industrielles', de:'Industrielösungen', es:'Soluciones industriales', ar:'الحلول الصناعية', pt:'Soluções industriais', it:'Soluzioni industriali', nl:'Industriële oplossingen', ru:'Промышленные решения', zh:'工业解决方案', ja:'産業ソリューション', ko:'산업 솔루션', hi:'औद्योगिक समाधान', id:'Solusi Industri', pl:'Rozwiązania przemysłowe', uk:'Промислові рішення', sv:'Industrilösningar', no:'Industriløsninger', da:'Industriløsninger', fi:'Teollisuusratkaisut', el:'Βιομηχανικές λύσεις', cs:'Průmyslová řešení', ro:'Soluții industriale', he:'פתרונות תעשייתיים' },
    'Open Studio': { fr:'Ouvrir le Studio', de:'Studio öffnen', es:'Abrir Estudio', ar:'افتح الاستوديو', pt:'Abrir Estúdio', it:'Apri Studio', nl:'Open Studio', ru:'Открыть студию', zh:'打开工作室', ja:'スタジオを開く', ko:'스튜디오 열기', hi:'स्टूडियो खोलें', id:'Buka Studio', pl:'Otwórz Studio', uk:'Відкрити студію', sv:'Öppna Studio', no:'Åpne Studio', da:'Åbn Studio', fi:'Avaa Studio', el:'Άνοιγμα Στούντιο', cs:'Otevřít Studio', ro:'Deschide Studio', he:'פתח סטודיו' },
    'Less waste from marble to fleet. Smarter production.': { fr:'Moins de chutes du marbre à la flotte. Production plus efficace.', de:'Weniger Verschnitt von Marmor bis Flotte. Effizientere Produktion.', es:'Menos desperdicio del mármol a la flota. Producción más inteligente.', ar:'هدر أقل من الرخام إلى الأسطول. إنتاج أذكى.', pt:'Menos desperdício do mármore à frota. Produção mais inteligente.', it:'Meno scarti dal marmo alla flotta. Produzione più efficiente.', nl:'Minder afval van marmer tot wagenpark. Slimmere productie.', ru:'Меньше отходов от мрамора до автопарка. Умнее производство.', zh:'从大理石切割到车队调度，更少损耗，更高效生产。', ja:'大理石から配送まで、ロスを削減し生産を最適化。', ko:'대리석 절단부터 차량 배차까지, 손실은 줄이고 생산성은 높이세요.', hi:'मार्बल कटिंग से फ्लीट रूटिंग तक कम बर्बादी, स्मार्ट उत्पादन।', id:'Lebih sedikit limbah dari marmer hingga armada. Produksi lebih cerdas.', pl:'Mniej odpadów od marmuru po flotę. Mądrzejsza produkcja.', uk:'Менше відходів від мармуру до автопарку. Розумніше виробництво.', sv:'Mindre spill från marmor till flotta. Smartare produktion.', no:'Mindre svinn fra marmor til flåte. Smartere produksjon.', da:'Mindre spild fra marmor til flåde. Smartere produktion.', fi:'Vähemmän hukkaa marmorista kalustoon. Älykkäämpää tuotantoa.', el:'Λιγότερη φύρα από το μάρμαρο στον στόλο. Εξυπνότερη παραγωγή.', cs:'Méně odpadu od mramoru po flotilu. Chytřejší výroba.', ro:'Mai puțină risipă de la marmură la flotă. Producție mai inteligentă.', he:'פחות פחת משיש ועד צי רכב. ייצור חכם יותר.' },
    'PRODUCT': { fr:'PRODUIT', de:'PRODUKT', es:'PRODUCTO', ar:'المنتج', pt:'PRODUTO', it:'PRODOTTO', nl:'PRODUCT', ru:'ПРОДУКТ', zh:'产品', ja:'製品', ko:'제품', hi:'उत्पाद', id:'PRODUK', pl:'PRODUKT', uk:'ПРОДУКТ', sv:'PRODUKT', no:'PRODUKT', da:'PRODUKT', fi:'TUOTE', el:'ΠΡΟΪΟΝ', cs:'PRODUKT', ro:'PRODUS', he:'מוצר' },
    'SOLUTIONS': { fr:'SOLUTIONS', de:'LÖSUNGEN', es:'SOLUCIONES', ar:'الحلول', pt:'SOLUÇÕES', it:'SOLUZIONI', nl:'OPLOSSINGEN', ru:'РЕШЕНИЯ', zh:'解决方案', ja:'ソリューション', ko:'솔루션', hi:'समाधान', id:'SOLUSI', pl:'ROZWIĄZANIA', uk:'РІШЕННЯ', sv:'LÖSNINGAR', no:'LØSNINGER', da:'LØSNINGER', fi:'RATKAISUT', el:'ΛΥΣΕΙΣ', cs:'ŘEŠENÍ', ro:'SOLUȚII', he:'פתרונות' },
    'CONTACT': { fr:'CONTACT', de:'KONTAKT', es:'CONTACTO', ar:'التواصل', pt:'CONTATO', it:'CONTATTI', nl:'CONTACT', ru:'КОНТАКТЫ', zh:'联系我们', ja:'お問い合わせ', ko:'문의', hi:'संपर्क', id:'KONTAK', pl:'KONTAKT', uk:'КОНТАКТИ', sv:'KONTAKT', no:'KONTAKT', da:'KONTAKT', fi:'YHTEYSTIEDOT', el:'ΕΠΙΚΟΙΝΩΝΙΑ', cs:'KONTAKT', ro:'CONTACT', he:'יצירת קשר' },
    'Cutting optimisation': { fr:'Optimisation de découpe', de:'Zuschnittoptimierung', es:'Optimización de corte', ar:'تحسين القص والألواح', pt:'Otimização de corte', it:'Ottimizzazione taglio', nl:'Snijoptimalisatie', ru:'Оптимизация раскроя', zh:'切割优化', ja:'切断最適化', ko:'절단 최적화', hi:'कटिंग ऑप्टिमाइज़ेशन', id:'Optimasi Pemotongan', pl:'Optymalizacja cięcia', uk:'Оптимізація розкрою', sv:'Skäroptimering', no:'Kuttoptimalisering', da:'Skæreoptimering', fi:'Leikkausoptimointi', el:'Βελτιστοποίηση κοπής', cs:'Optimalizace řezání', ro:'Optimizare tăiere', he:'אופטימיזציית חיתוך' },
    'Routing and loading': { fr:'Tournées et chargement', de:'Routen & Beladung', es:'Rutas y carga', ar:'توجيه الأسطول والتحميل', pt:'Rotas e carregamento', it:'Percorsi e carico', nl:'Routes en belading', ru:'Маршруты и погрузка', zh:'路径与装载优化', ja:'配送ルートと積載', ko:'경로 및 적재 최적화', hi:'रूटिंग और लोडिंग', id:'Rute & Muatan', pl:'Trasy i załadunek', uk:'Маршрути та завантаження', sv:'Rutter och lastning', no:'Ruter og lasting', da:'Ruter og lastning', fi:'Reititys ja kuormaus', el:'Δρομολόγηση και φόρτωση', cs:'Trasy a nakládka', ro:'Rutare și încărcare', he:'ניתוב והעמסה' },
    'Shifts and energy': { fr:'Équipes et énergie', de:'Schichten & Energie', es:'Turnos y energía', ar:'المناوبات والطاقة', pt:'Turnos e energia', it:'Turni ed energia', nl:'Diensten en energie', ru:'Смены и энергия', zh:'排班与能源', ja:'シフトとエネルギー', ko:'교대근무 및 에너지', hi:'शिफ्ट और ऊर्जा', id:'Shift & Energi', pl:'Zmiany i energia', uk:'Зміни та енергія', sv:'Skift och energi', no:'Skift og energi', da:'Skift og energi', fi:'Vuorot ja energia', el:'Βάρδιες και ενέργεια', cs:'Směny a energie', ro:'Ture și energie', he:'משמרות ואנרגיה' },
    'Open Source & Enterprise Solutions': { fr:'Open Source & Solutions Entreprise', de:'Open Source & Enterprise-Lösungen', es:'Código Abierto y Soluciones Empresariales', ar:'المصدر المفتوح وحلول المؤسسات', pt:'Código Aberto e Soluções Empresariais', it:'Open Source e Soluzioni Aziendali', nl:'Open Source & Zakelijke Oplossingen', ru:'Open Source и корпоративные решения', zh:'开源与企业解决方案', ja:'オープンソース＆エンタープライズ', ko:'오픈소스 및 기업 솔루션', hi:'ओपन सोर्स और एंटरप्राइज समाधान', id:'Open Source & Solusi Enterprise', pl:'Open Source i rozwiązania dla firm', uk:'Open Source та корпоративні рішення', sv:'Öppen källkod & Företagslösningar', no:'Åpen kildekode & Bedriftsløsninger', da:'Open Source & Erhvervsløsninger', fi:'Avoin lähdekoodi & Yritysratkaisut', el:'Ανοιχτός Κώδικας & Επιχειρηματικές Λύσεις', cs:'Open Source a podniková řešení', ro:'Open Source și Soluții Enterprise', he:'קוד פתוח ופתרונות לארגונים' },
    'Research': { fr:'Recherche', de:'Forschung', es:'Investigación', ar:'الأبحاث', pt:'Pesquisa', it:'Ricerca', nl:'Onderzoek', ru:'Исследования', zh:'研究', ja:'研究', ko:'연구', hi:'अनुसंधान', id:'Riset', pl:'Badania', uk:'Дослідження', sv:'Forskning', no:'Forskning', da:'Forskning', fi:'Tutkimus', el:'Έρευνα', cs:'Výzkum', ro:'Cercetare', he:'מחקר' }
  };

  function detectBrowserLang() {
    var list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || 'en'];
    for (var i = 0; i < list.length; i++) {
      var code = String(list[i] || '').toLowerCase().slice(0, 2);
      if (CODES.indexOf(code) !== -1) return code;
    }
    return 'en';
  }

  function applyGlobalPhrases(code) {
    document.documentElement.dir = RTL[code] ? 'rtl' : 'ltr';
    if (code === 'tr') return;
    var spans = document.querySelectorAll('[lang="en"]');
    for (var i = 0; i < spans.length; i++) {
      var el = spans[i];
      if (!el.hasAttribute('data-orig-en')) el.setAttribute('data-orig-en', el.textContent.trim());
      var orig = el.getAttribute('data-orig-en');
      if (code === 'en') {
        if (el.textContent.trim() !== orig && PHRASES[orig]) el.textContent = orig;
      } else if (PHRASES[orig] && PHRASES[orig][code]) {
        el.textContent = PHRASES[orig][code];
      }
    }
  }

  function mountDropdown(onChange) {
    var holders = [];
    var seen = new Set();
    var cands = document.querySelectorAll('.lang, .seg[aria-label*="Language"], .seg[aria-label*="Dil"], [data-setlang="tr"], [data-lang="tr"]');
    for (var ci = 0; ci < cands.length; ci++) {
      var el = cands[ci];
      var holder = (el.hasAttribute('data-setlang') || el.hasAttribute('data-lang')) ? el.parentElement : el;
      if (holder && !seen.has(holder)) { seen.add(holder); holders.push(holder); }
    }
    for (var i = 0; i < holders.length; i++) {
      var box = holders[i];
      if (box.querySelector('#langSelect')) continue;
      var sel = document.createElement('select');
      sel.id = i === 0 ? 'langSelect' : 'langSelect-' + i;
      sel.className = 'lang-select';
      sel.setAttribute('aria-label', 'Language');
      for (var j = 0; j < LANGS.length; j++) {
        var opt = document.createElement('option');
        opt.value = LANGS[j][0];
        opt.textContent = LANGS[j][1];
        sel.appendChild(opt);
      }
      sel.value = document.documentElement.lang || 'en';
      sel.addEventListener('change', function (ev) {
        onChange(ev.target.value);
      });
      // Hide legacy 2-button TR/EN visually while keeping DOM compatibility
      var btns = box.querySelectorAll('button');
      for (var k = 0; k < btns.length; k++) btns[k].style.display = 'none';
      box.appendChild(sel);
    }
  }

  window.QuboGlobalI18n = {
    LANGS: LANGS,
    CODES: CODES,
    RTL: RTL,
    detectBrowserLang: detectBrowserLang,
    applyGlobalPhrases: applyGlobalPhrases,
    mountDropdown: mountDropdown
  };
})();
