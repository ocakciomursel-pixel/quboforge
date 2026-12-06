# QuboForge: Two-Minute Pitch Video Script

Target length: 120 seconds. Narration: about 290 spoken words in English, at a calm pace of roughly 145 words per minute.

## Before recording

1. Run `npm test` and `node benchmarks/run-benchmarks.mjs` so that `benchmarks/results.json` and `benchmarks/BENCHMARK_REPORT.md` exist.
2. Start the web lab with `npm start` and open `http://localhost:8820` at 1440 x 900, dark theme, language set to EN.
3. Replace every bracketed placeholder in the narration with the value from the generated report. Read the numbers from `benchmarks/BENCHMARK_REPORT.md`; do not quote numbers from memory.
4. Record screen and voice separately if possible, then align the narration to the time ranges below.

## Screen flow and narration

| Time | On screen | Narration (English) |
| --- | --- | --- |
| 0:00-0:10 | Title card: "QuboForge" with the line "open-source quantum-inspired optimisation, by o2io". Cut to the web lab landing view with the four tabs visible. | Hello, I am [NAME] from o2io. QuboForge is an open-source engine for hard combinatorial problems written as QUBO or Ising models. |
| 0:10-0:30 | Tab 1, Bifurcation Live Lab. Select dSB, set N, press Run. The spin trajectories split towards -1 and +1 on the canvas while the energy curve falls. | This is discrete simulated bifurcation, a quantum-inspired classical algorithm from Goto and colleagues. Each spin is a particle. As the pump ramps up, every particle bifurcates towards minus one or plus one, and the energy drops. You are watching real trajectories computed in the browser, with no dependencies. |
| 0:30-0:50 | Same tab. Switch the mode to QAOA and run. Scroll to the generated OpenQASM 3.0 code panel, then click the download button. | The same problem can become a gate-model circuit. QuboForge emits OpenQASM 3.0 for QAOA, optimises the angles on an exact statevector simulator, and verifies the circuit with a second, independent gate-level simulator. It also exports the Hamiltonian to Qiskit and PennyLane. |
| 0:50-1:10 | Tab 2, 2D Cutting-Stock Studio. Choose the Metal Sheet Cabinet preset and run. Classical and QuboForge sheet layouts appear side by side; the sheet count and waste figures update. | Optimisation should be tested on real structure, so we ship two compilers. Here, sixty-eight sheet-metal parts are packed onto standard sheets. Classical first-fit needs [baseline sheets from results.json] sheets. The QUBO pipeline needs [optimized sheets from results.json], and every plan is checked for overlaps. |
| 1:10-1:25 | Tab 3, CVRP Fleet Studio. Run the 24-stop, 4-vehicle scenario. Classical and QuboForge routes are drawn on the map with the distance comparison. | The second compiler routes a delivery fleet: twenty-four stops, four vehicles. Against nearest-neighbour routing, the total distance changes by [distance improvement from results.json] percent. |
| 1:25-1:40 | Terminal: `npm test` finishing with all tests passing, then `node benchmarks/run-benchmarks.mjs` printing its summary. | Everything is seeded and reproducible. The tests and the full benchmark suite run with one command each, and no number in our report is written by hand. |
| 1:40-1:52 | Tab 4, Grant and Benchmarks. Scroll through the benchmark tables and the architecture section. | We do not claim quantum advantage. We offer an honest classical baseline and a clean bridge to quantum frameworks, compared on identical instances. |
| 1:52-2:00 | Closing card: repository URL [REPOSITORY_URL], "Apache-2.0", "Unitary Foundation microgrant: 4,000 USD". | With this microgrant we will ship packaged releases, framework round-trip tests, public benchmarks and tutorials. Thank you. |

## Full narration (English, continuous)

Hello, I am [NAME] from o2io. QuboForge is an open-source engine for hard combinatorial problems written as QUBO or Ising models.

This is discrete simulated bifurcation, a quantum-inspired classical algorithm from Goto and colleagues. Each spin is a particle. As the pump ramps up, every particle bifurcates towards minus one or plus one, and the energy drops. You are watching real trajectories computed in the browser, with no dependencies.

The same problem can become a gate-model circuit. QuboForge emits OpenQASM 3.0 for QAOA, optimises the angles on an exact statevector simulator, and verifies the circuit with a second, independent gate-level simulator. It also exports the Hamiltonian to Qiskit and PennyLane.

Optimisation should be tested on real structure, so we ship two compilers. Here, sixty-eight sheet-metal parts are packed onto standard sheets. Classical first-fit needs [baseline sheets from results.json] sheets. The QUBO pipeline needs [optimized sheets from results.json], and every plan is checked for overlaps.

The second compiler routes a delivery fleet: twenty-four stops, four vehicles. Against nearest-neighbour routing, the total distance changes by [distance improvement from results.json] percent.

Everything is seeded and reproducible. The tests and the full benchmark suite run with one command each, and no number in our report is written by hand.

We do not claim quantum advantage. We offer an honest classical baseline and a clean bridge to quantum frameworks, compared on identical instances.

With this microgrant we will ship packaged releases, framework round-trip tests, public benchmarks and tutorials. Thank you.

Note on placeholders: if the generated report shows that the QUBO pipeline did not improve on the classical baseline in a scenario, say so plainly and adjust the sentence. The script must follow the measured result, not the other way round.

## Türkçe çeviri (anlatım metni)

| Süre | Anlatım (Türkçe) |
| --- | --- |
| 0:00-0:10 | Merhaba, ben o2io'dan [AD]. QuboForge, QUBO veya Ising modeli olarak yazılan zor kombinatoryal problemler için geliştirilmiş açık kaynak bir motordur. |
| 0:10-0:30 | Gördüğünüz yöntem ayrık simüle çatallanma; Goto ve çalışma arkadaşlarının geliştirdiği, kuantum-ilhamlı klasik bir algoritma. Her spin bir parçacıktır. Pompa yükseldikçe her parçacık eksi bire veya artı bire doğru çatallanır ve enerji düşer. İzlediğiniz yörüngeler gerçektir; hiçbir harici bağımlılık olmadan tarayıcıda hesaplanır. |
| 0:30-0:50 | Aynı problem kapı tabanlı bir kuantum devresine dönüşebilir. QuboForge, QAOA için OpenQASM 3.0 kodu üretir, açıları tam durum vektörü simülatöründe optimize eder ve devreyi ikinci, bağımsız bir kapı düzeyi simülatörle doğrular. Hamiltonian'ı Qiskit ve PennyLane biçimlerine de aktarır. |
| 0:50-1:10 | Optimizasyon gerçek yapıya sahip problemlerde sınanmalıdır; bu nedenle iki derleyici sunuyoruz. Burada altmış sekiz sac parça standart levhalara yerleştiriliyor. Klasik ilk-uyan yöntemi [results.json dosyasındaki klasik plaka sayısı] plaka kullanıyor. QUBO hattı [results.json dosyasındaki optimize plaka sayısı] plaka kullanıyor ve her plan çakışmalara karşı denetleniyor. |
| 1:10-1:25 | İkinci derleyici bir teslimat filosunu rotalıyor: yirmi dört durak, dört araç. En yakın komşu yöntemine göre toplam mesafe yüzde [results.json dosyasındaki mesafe iyileşmesi] değişiyor. |
| 1:25-1:40 | Her şey sabit tohumludur ve tekrarlanabilir. Testler ve kıyaslama paketinin tamamı birer komutla çalışır; raporumuzdaki hiçbir sayı elle yazılmaz. |
| 1:40-1:52 | Kuantum üstünlüğü iddia etmiyoruz. Dürüst bir klasik referans ve kuantum çerçevelerine temiz bir köprü sunuyoruz; karşılaştırmalar birebir aynı örnekler üzerinde yapılır. |
| 1:52-2:00 | Bu mikro hibe ile paketlenmiş sürümleri, çerçeveler arası gidiş-dönüş testlerini, açık kıyaslamaları ve eğitim içeriklerini yayımlayacağız. Teşekkürler. |

Yer tutucu notu: köşeli parantez içindeki değerler kayıttan önce `benchmarks/BENCHMARK_REPORT.md` dosyasından okunmalıdır. Rapor bir senaryoda iyileşme göstermiyorsa cümle ölçülen sonuca göre düzeltilmelidir.


## v5.1 verified hardware insert (6 December 2026)

Show `/studio/#hardware` and the JSON download. Say: “We have run QuboForge on the 156-qubit IBM Heron r2 processor ibm_kingston. Job dcacc306hquc73a7a3ag contains 20,480 shots. At depth two, the 16-qubit problem improved its raw mean cut by 32.98 percent over random and recorded 148 exact hits. The weighted 20-qubit problem improved by 33.62 percent and recorded six raw exact hits. Classical refinement of selected samples reached the optimum. Eight Bell pairs averaged 97.72 percent reported fidelity, peaking at 98.88 percent, with mean per-bit Shannon entropy 0.99923.”

Then show the separate business mode: marble defect avoidance and a factory Excel list, followed by the route's distance, time and TL comparison. Do not imply those classical production plans ran on the QPU. Keep this insert within the two-minute budget by shortening the previous dry-run demonstration. See [the exact evidence boundaries](IBM_HERON_R2_VALIDATION.md).
