# QuboForge v5.1 Industrial Edition — işletme kullanım kılavuzu

`npm start` ardından `http://localhost:8820/studio/` adresini açın. Tarayıcı paketi ayrıca `web/studio/index.html` üzerinden dosya olarak çalışır. Üretim modülleri yerel tarayıcıda hesaplanır. Yeni JavaScript özellikleri bu sürümde Python API'sine taşınmamıştır.

## İşletme / Fabrika Modu

Üstteki tek çubukta işletme modu seçilidir. Mermer Kesim, Sac / Mobilya / Cam Kesim, Trafik & Filo Rotalama ve Fabrika Vardiya Planlama sekmeleri bulunur. Akademik hibe tabloları ve çözücü ayrıntıları bu modda gösterilmez.

### Mermer kesim

1. Afyon Beyaz 280×160, Burdur Bej 300×180, Muğla Leylak 260×150 veya Emperador Dark 290×170 cm seçin; gerçek plaka ölçüsünü ve teklifinizdeki TL/m² fiyatını girin. Hazır fiyatlar örnektir.
2. Elmas bıçak için 4–6 mm, kenar tıraşı için varsayılan 20 mm kullanılır. Sipariş ölçüleri **cm**, DXF çıktısı **mm** cinsindedir.
3. Her parçanın damar kilidini veya tüm parçaları kilitleyin. Kilit plaka referansına göre 90° döndürmeyi engeller. Sürekli damar/desen eşleştirmesi, taş fotoğrafı analizi ve bloktan plaka dilimleme bu 2B modele dahil değildir.
4. İsteğe bağlı kusur dikdörtgenini sol üstten X/Y ve en/boy olarak **cm** cinsinden girin. Aynı kusurun her stok plakada bulunduğu varsayılır. Motor kusur çevresinde ek bıçak mesafesi bırakır; kusurdan geçen parça kabul edilmez. Her kusur bölmesi giyotin alt panelleri oluşturur.
5. Parça listesini düzenleyin veya Excel/CSV yükleyin. Planı hesaplayın; plaka seçicisinden her yerleşimi ve parçaya dokunarak koordinatları inceleyin.
6. CNC için ASCII R12 DXF veya yazdırılabilir Usta Başı Kesim Föyü HTML indirin. DXF, kapalı bitmiş parça konturları, etiketler, plaka sınırı ve varsa ayrı `DEFECT_NO_CUT` referans katmanı içerir. CAM'de yalnızca uygun kesim katmanını seçin, bıçak telafisini takımınıza göre uygulayın. Bu çıktı makineye özel G-code değildir.

**Fotoğraf ve kusur çizimi:** Yerleşim alanındaki **Mermer Plaka Fotoğrafı Yükle** ile isteğe bağlı bir `image/*` dosyası seçin (en fazla 20 MB). FileReader görseli Data URL olarak yalnızca tarayıcı belleğinde tutar; sunucuya göndermez. Fotoğraf, plaka ölçüsüne esnetilerek hafif bir arka plan olarak gösterilir. **Fotoğrafı Kaldır** ile temizleyin. Fare veya dokunmatik parmağınızla plaka üzerinde sürükleyerek kusur dikdörtgenini çizin/değiştirin. X/Y/en/boy alanları 0,1 cm hassasiyetinde plaka sınırlarına sıkıştırılır; kesim planı çizim sırasında yeniden hesaplanır. Çizim yönü serbesttir; tek dokunma parça bilgisini gösterir. Sayısal alanlar klavyeyle düzenlenebilir. Kusur parçayı yerleştirilemez hale getirirse hata görünür, kesim çıktıları kapanır ve plaka yeniden çizebilmeniz için açık kalır.

İyileştirilmiş plan; alan, en, boy ve sipariş sırası düzenlerinde, iki kusur bölmesi ve iki giyotin ayırma yönüyle 16 deterministik adayı karşılaştırır. Referans, sipariş sırasıyla ilk uygun plakaya yerleştirmedir; aynı parça talebi, bıçak, kenar ve kusur sınırlarını kullanır. Küresel optimum garantisi yoktur. Tasarruf `(referans plaka − plan plaka) × plaka m² × TL/m²` olarak hesaplanır. Alan tasarrufu daha az alınan stok plaka alanıdır; işçilik, kesim süresi, enerji veya yeniden kullanılabilir artık değeri dahil değildir. Toplam fire kenar, kusur, bıçak ve boş alanı içerir.

### Trafik ve filo

Açılış, İstanbul OSB koordinatlarından mesafe tahmini (Haversine ×1,28), 40 km/sa serbest hız ve **Öğle Normal / En Düşük Toplam Maliyet (TL)** ile deterministiktir. Bu kaynak ekranda tahmin olarak belirtilir; ilk açılışta dış servis verisi senaryoyu değiştirmez. Rota yeniden hesaplandığında veya canlı yol düğmesine basıldığında mevcut OSRM/Google zinciri kullanılır; kaynak değişirse kazanç da değişebilir. Açılıştaki her üç kazanım, aynı veriyle test edilir; sonradan girilen her siparişte pozitif kazanç garantisi verilmez.

1–5 araç ve ortak kg kapasitesi seçin. Her durakta aynı güne ait teslimat başlangıcı/bitişi ve servis dakika değerlerini girin. Erken varış bekleme yaratır; servis başlangıcı pencere sonunu aşarsa plan geçersiz işaretlenir. Pencere kısıtları araç atamasından sonra sıra iyileştirmesiyle ele alınır; her uygulanabilir problemi bulma garantisi yoktur. Kapasite yüzünden istenenden fazla araç gerekiyorsa veya pencere karşılanamıyorsa dışa aktarma kapanır; girdileri düzenleyip yeniden hesaplayın.

Trafik, seçilen saat dilimi boyunca sabit bir **planlama profili** olarak yönlü bacak sürelerine uygulanır. Sabah 07:30–09:30, öğle, akşam 17:00–19:30 ve gece seçenekleri vardır. Google canlı trafik olmadığı sürece bunlar ölçüm değildir. Yakıt çarpanı, bacağın trafik/serbest-akış süre oranıyla modellenir: `1 + 0.12 × clamp(oran − 1, −0.2, 2)`. Yakıt bedeli `L/100 km × TL/L / 100`; toplam bedel trafik etkili yakıt km'si ve şoför/araç zaman bedelinin toplamıdır. Bekleme ve servis zamanı da zaman bedeline girer. Otoyol/köprü geçiş bedeli ve sabit araç açılış bedeli ayrıca modellenmez. Yakıt, ücret ve kur alanları örnektir.

Araç kartlarında bacak km/dk, servis saati, bekleme ve gecikme gösterilir. Sefer Emri CSV ve Şoför Föyü HTML indirilebilir. Google Maps bağlantıları her araç için ayrı üretilir; Google'ın kendi trafik ve navigasyon planı buradaki tahminden farklı olabilir.

**WhatsApp'tan Şoföre Gönder**, uygulanabilir ve güncel her coğrafi araç rotasında Google Maps bağlantısının yanında bulunur. `https://wa.me/?text=...` bağlantısı; araç etiketi, sıralı duraklar, varış ETA'ları, teslimat pencereleri, bekleme/servis, toplam km/dk ve bütün Google Maps navigasyon bölümleriyle hazırlanır. Alıcıyı ve gönderimi WhatsApp'ta siz seçersiniz. Gece yarısını geçen saatlerde gün farkı belirtilir. Girdileri değişen veya geçersiz bir plan paylaşılamaz; önce yeniden hesaplayın.

### Fabrika profili

Sekmelerin altındaki **Fabrika Profilini Kaydet**, mevcut mermer ölçülerini, bıçak/kenar payını, fiyatını, damar kilitlerini, kusuru ve sipariş listesini; filo araç/kapasite, hedef, trafik, özel çıkış saati, yakıt/ücret/kur, depo ve durak/pencere/servis ayarlarını kaydeder. **Yükle** bu ayarları geri getirip iki planı yeniden hesaplar. Profil kendiliğinden yüklenmez. Tarayıcıdaki anahtar `quboforge_factory_profile_v1` olur. Depolama kapalıysa veya kota doluysa en son profil yalnızca mevcut oturumda tutulur; kalıcı kopya için JSON dışa aktarın.

**JSON Dışa Aktar**, o andaki girdileri doğrulayıp `o2io-fabrika-profili-v1.json` indirir. **JSON İçe Aktar**, sürüm 1 dosyasını (en fazla 1 MB) bütünüyle doğruladıktan sonra uygular ve kaydeder. Hatalı dosya mevcut ayarları değiştirmez. Fotoğraflar, API anahtarları, çözücü sonuçları ve yol önbelleği profile dahil edilmez. Profil yüklenince fotoğraf temizlenir; gerekiyorsa yeniden seçin. Yükleme yerel mesafe tahminiyle plan oluşturur; canlı yol verisi için rotayı yeniden hesaplayın.

### Dosya içe aktarma

- Mermer: `Parça;En (cm);Boy (cm);Adet;Damar kilidi (1/0)`.
- Sac/mobilya/cam: `Parça Adı;En (mm);Boy (mm);Adet;Döndürülebilir (1/0)`.
- Filo: `Ad;Enlem;Boylam;Talep kg;Başlangıç SS:DD;Bitiş SS:DD;Servis dk`.

Her sekmede örnek CSV şablonu vardır. CSV/TSV Türkçe ondalık virgülünü destekler. XLSX dosyasının ilk çalışma sayfası, paylaşılan veya hücre içi metinler, seyrek sütunlar ve formüllerin kaydedilmiş sonuçları okunur. Excel saat kesirleri desteklenir. Eski ikili `.xls`, şifreli arşivler ve makrolar desteklenmez; formüller çalıştırılmaz. Dosya en fazla 8 MB, açılmış ZIP içeriği en fazla 16 MB olabilir. Dış XML varlıkları çözülmez, dosyalar sunucuya yüklenmez. Adresle filo içe aktarma mevcut coğrafi kodlama hizmetini kullanabilir; koordinat şablonu dış hizmet gerektirmez.

## Ar-Ge & Kuantum Lab

QUBO/Max-Cut Studio, ZNE/PQC Lattice, IBM Heron r2 ve Benchmark/Unitary Foundation Hibe sekmeleri ayrı çalışma alanındadır. [Donanım kanıtı](../grant/IBM_HERON_R2_VALIDATION.md) gerçek IBM işi ile ham/hibrid metriklerin ayrımını açıklar. Sonuç yenileme yalnızca kaynak dosyasını yeniden okur. Yeni QPU işi veya ücretli çalışma başlatmaz.

## Doğrulama

`npm test` paket oluşturmayı ve bütün JavaScript testlerini çalıştırır. Test dosyaları, worker başlangıç sürelerinin diğer ağır testlerin CPU yükünden etkilenmemesi için en fazla ikişer çalıştırılır; havuzun kendi paralel çalışma testi korunur. `npm run build:check` kaynak ile tarayıcı paketinin aynı olduğunu denetler. Testler mermer geometrisini bağımsız olarak kontrol eder; gerçek DEFLATE XLSX arşivleri oluşturup okur; açılışın km/dk/TL kazancını, zaman pencerelerini, HTTP başlangıcını ve donanım JSON eşitliğini doğrular. Fabrika profili doğrulaması ve depolama engeli, WhatsApp sefer metni, kusur sınırları ve fare/dokunma olayları sentetik DOM üzerinde ayrıca test edilir. Gerçek CNC tezgâhı, fabrika kabulü ve canlı trafik servisi bu yerel testlerin kapsamı dışındadır.
