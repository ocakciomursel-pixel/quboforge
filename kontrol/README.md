# kontrol

Bu klasör quantum.o2io.com.tr sitesinin ve canlı stüdyonun görsel ve davranışsal doğrulama çıktıları içindir.

```
node kontrol/check-web.mjs            # site + stüdyo
node kontrol/check-web.mjs --site     # yalnızca site sayfaları
node kontrol/check-web.mjs --studio   # yalnızca stüdyo
```

Betik sunucuyu boş bir portta başlatır ve Playwright Chromium ile iki bölüm çalıştırır.

**1. Site.** Yedi site sayfası (`/`, `/docs/`, `/research/` ve dört SEO sayfası) http üzerinden `{1440x900 masaüstü, 375x812 mobil} x {TR, EN}` geçişleriyle açılır (mobil EN geçişi açık temadadır): 28 sayfa yüklemesi. Ana sayfa ayrıca `file://` ile diskten açılır ve klasör bağlantılarının `index.html` ile yeniden yazıldığı, Dokümantasyon sayfasına gidilebildiği doğrulanır. Her yüklemede denetlenen: konsol / ağ hatası 0, yatay taşma 0 (`scrollWidth <= innerWidth`), görünür alanın dışına taşan öğe 0, büyük harfli marka yazımı 0, emoji 0, `tabular-nums` etkin, istenen dil uygulanmış ve diğer dilin metni görünmüyor, sayfa başlığı çevrilmiş, `canonical` doğru, JSON-LD ayrıştırılabiliyor, tek `h1`, WhatsApp bağlantısı var. Ana sayfada faz uzayı kanvası çizilmiş, 6 benchmark kartı ve 7 satırlık ekosistem matrisi; Dokümantasyonda 10 API ucu; Araştırmada en az 8 denklem; SEO sayfalarında en az 4 SSS. Masaüstü TR geçişi açılır menüyü, dil ve tema değişimini, "Tarayıcıda Çöz" düğmesini, kurulum sekmelerini ve dokümandaki kod sekmeleri ile kopyalama düğmesini tıklar; mobil TR geçişi hamburger menüyü açar ve görünür alan içinde kaldığını denetler.

**2. Stüdyo.** `{http://, file://} x {masaüstü, mobil} x {TR, EN}` sekiz geçiş. `file://` geçişleri `web/studio/index.html` dosyasını çift tıklama gibi doğrudan diskten açar; bu yalnızca sayfa klasik betik paketi `web/quboforge.bundle.js` ile yüklendiği için çalışır. Her geçişte altı sekme açılır ve yukarıdaki kurallara ek olarak içeriği kırpılan sayı veya metin kutusu 0 (`input.scrollWidth <= input.clientWidth + 2`) ve her sekmenin içeriği çizilmiş olmalıdır (kesim plakaları ve parça kartları, rota haritası, vardiya tabloları, 3B konteyner çizimleri, 24 saatlik enerji grafiği, ZNE grafiği, benchmark tabloları, site üst barı). Her protokolün masaüstü TR geçişi ayrıca hazır reçete, kesim tipi, sanayi görünümleri, ZNE yeniden çalıştırma ve site üst barının ana sayfa bağlantısını denetler.

Ekran görüntüleri (`*.png`), indirilen örnek devre (`sample-qaoa-circuit.qasm`) ve `web-check-report.json` bu klasöre yazılır.

Playwright bu projenin bağımlılığı değildir. Betik sırasıyla `PLAYWRIGHT_MODULE` ortam değişkenini, kurulu `playwright` paketini ve üst klasördeki kardeş projelerin `node_modules` dizinlerini dener.

Durum: bu klasörde henüz ekran görüntüsü ve rapor yoktur. Site platformunun hazırlandığı oturumda betik çalıştırma izni kapalıydı; denetim betiği yazıldı ancak çalıştırılamadı. Görüntüler ve rapor `npm run check:web` (veya `npm run verify`) ilk kez çalıştırıldığında oluşur.
