# Job Hunter — Tasarım Dokümanı (Design Spec)

**Tarih:** 2026-12-01  
**Durum:** Onaylandı  
**Kapsam Boyutu:** Tam Proje (Full Project)

---

## 1. Amaç ve Neden (Intent & Why)

Job Hunter, tek bir kullanıcının kendi iş arama sürecini hızlandırmak ve sistematize etmek için tasarlanmış, yerel (local-first) çalışan yarı-otomatik bir iş başvuru ve Teknokent İK erişim uygulamasıdır.

İki temel sorunu çözer:
1. **İş ilanı sitelerinde (LinkedIn, Kariyer.net)** yüzlerce ilanı tek tek okuyup CV ile eşleştirmek ve tekrarlayan başvuru formlarını doldurmak ciddi zaman alır.
2. **Türkiye'deki teknokent firmalarının** pek çoğu iş ilanı sitelerine ilan çıkmadan kendi İK/iletişim kanallarından alım yapar; ancak teknokent rehberlerini ve firma web sitelerini tek tek gezip İK e-postalarını bulmak ve her firmaya özel ön yazı hazırlamak manuel olarak çok yorucudur.

Kullanıcı kendi adına gerçek başvurular yapacağı için hatalı veya alakasız başvuru gitmesi kabul edilemez. Bu nedenle sistem **Onay Kuyruklu Yarı-Otomatik** çalışır: ücretsiz Gemini API ilanları/firmaları kullanıcının verdiği prompt ve CV'lere göre değerlendirir, en uygun CV'yi seçer ve taslak metni hazırlar; son kararı kullanıcı **Odaklı Onay Kutusu (Master-Detail)** arayüzünden verir. Tarayıcı otomasyonu ise görünür (headed) ve kalıcı oturumlu bir **Playwright** penceresinde çalışır; giriş veya doğrulama gerektiğinde kontrol doğrudan kullanıcıya bırakılır.

---

## 2. Hedefler, Kapsam Dışı Olanlar ve Anti-Hedefler

### Hedefler (Goals)
- **Çoklu CV ve Aday Profili Yönetimi:** Birden fazla PDF CV yükleyebilme (ör. Backend CV, AI/Full-stack CV), PDF'ten metin çıkarma ve form soruları için temel aday bilgilerini (telefon, şehir, deneyim yılı, maaş beklentisi, çalışma tercihi, bağlantılar vb.) tek yerde saklama.
- **Özelleştirilebilir Gemini Değerlendirme Motoru:** Kullanıcının arayüzden düzenleyebildiği sistem/değerlendirme promptları ile ücretsiz Gemini API üzerinden:
  1. İlan veya teknokent firması uygunluk puanı (0–100) ve kısa gerekçe üretme,
  2. Yüklü CV'ler arasından en uygun olanı seçme,
  3. İlan ön yazısı veya firmaya özel İK e-posta konu + gövdesi üretme,
  4. Site içi başvuru formlarındaki ek sorulara aday profiline dayalı yanıt üretme.
- **Görünür ve Kalıcı Playwright Oturumu:** Disk üzerinde kalıcı profil (`launchPersistentContext`) kullanan görünür Chromium tarayıcısı. Kullanıcı bir kez LinkedIn veya Kariyer.net'e giriş yaptığında oturum korunur; oturum düştüğünde veya doğrulama gerektiğinde sistem duraklar, kontrol panelinde uyarı gösterir ve kullanıcı giriş yaptığında devam eder.
- **Odaklı İlan Adaptörleri (LinkedIn & Kariyer.net):**
  - Anahtar kelime, konum ve çalışma şekli filtreleriyle salt-okunur (read-only) ilan tarama (tarama aşamasında başvuru pencereleri açılmaz, yarım taslak bırakılmaz).
  - Kullanıcı onay kuyruğunda **"Onayla & Başvur"** dediğinde site içi başvuru penceresini (LinkedIn "Kolay Başvuru", Kariyer.net site içi başvuru) açma:
    - Form yalnızca standart iletişim bilgileri, CV ve ön yazı istiyorsa bilgileri doldurup başvuruyu doğrudan tamamlama.
    - İlan sahibine özel ek eleme soruları (maaş beklentisi, teknoloji yılı, askerlik/seyahat vb.) çıkarsa aday profili + Gemini ile taslak yanıtları form alanlarına doldurma ve **son "Gönder" butonundan önce duraklama (`waiting_form_review`)**; kullanıcı açık Playwright ekranından veya panelden yanıtları kontrol edip son gönderimi onayladığında başvuruyu tamamlama.
  - Dış siteye yönlendiren ("Şirket sitesinde başvur") ilanları **"Harici Başvuru"** olarak etiketleme; kullanıcı onayladığında Playwright sekmesinde ilanı ve üretilen ön yazıyı kopyalanmaya hazır şekilde açma.
- **Şehir Bazlı Teknokent ve Firma Web Sitesi Kazıyıcı:**
  - Seçilen şehirdeki (ör. Ankara, İstanbul, İzmir, Kocaeli, Bursa vb.) teknokentlerin firma rehberlerini tarama (yerleşik Türkiye teknokent dizini + kullanıcının URL ekleyebildiği yapı).
  - Teknokent rehberinden firma adı, sektörü/açıklaması ve web sitesi adresini çıkarma; ardından firmanın kendi web sitesini (anasayfa + `/iletisim`, `/contact`, `/kariyer`, `/insan-kaynaklari` vb. iç bağlantılar) ziyaret ederek e-posta adreslerini kazıma.
  - `ik@`, `hr@`, `kariyer@`, `jobs@`, `insankaynaklari@`, `talent@` gibi adresleri **"İK Maili"** olarak önceliklendirme; yalnızca `info@`, `iletisim@`, `contact@` gibi adresler bulunursa ve firma CV'ye uygunsa **"Genel Mail"** etiketiyle onay kuyruğuna ekleme.
- **Onay Kuyruğu ve Gönderim (Master-Detail UI):**
  - Eşleşen ilanları ve teknokent e-posta taslaklarını tek merkezli bir gelen kutusunda sunma, metni/konuyu/seçili CV'yi düzenleyip tek tıkla onaylama veya reddetme.
  - Onaylanan teknokent e-postalarını kullanıcının SMTP hesabı (ör. Gmail Uygulama Şifresi) üzerinden seçilen PDF CV ekiyle gönderme.
  - Daha önce taranmış, reddedilmiş veya başvurulmuş ilan/e-postaları yerel veritabanında takip ederek mükerrer işlemi engelleme.

### Kapsam Dışı Olanlar (Non-Goals)
- Çok kullanıcılı (multi-user) hesap sistemi, bulut senkronizasyonu veya uzak sunucu kurulumu.
- İlk sürümde LinkedIn ve Kariyer.net dışındaki rastgele kurumsal ATS formlarını (Workday, Taleo, Lever vb.) tam otomatik doldurma (harici bağlantı olarak Playwright'ta açılır).
- Gelen e-posta kutusunu (IMAP) okuyup İK dönüşlerini otomatik sınıflandırma.

### Anti-Hedefler (Anti-Goals — Kesinlikle Olmaması Gerekenler)
- **Onaysız Gönderim:** Kullanıcının açık "Onayla" aksiyonu olmadan hiçbir iş başvurusu tamamlanmamalı ve hiçbir e-posta gönderilmemelidir.
- **CAPTCHA / Bot Koruması Aşma Girişimi:** Sistem hiçbir koşulda CAPTCHA çözmeye veya güvenlik duvarlarını atlatmaya çalışmaz; böyle bir ekran algılandığında görevi `Giriş / Doğrulama Bekleniyor` durumuna alıp kullanıcıya bırakır.
- **Kota Patlaması:** Ücretsiz Gemini API sınırlarını aşacak eşzamanlı istekler atıp taramanın çökmesine yol açmak.
- **Mükerrer Başvuru/Mail:** Aynı ilana veya aynı e-posta adresine/alan adına ikinci kez CV göndermek.
- **Jenerik "AI-Slop" Arayüz:** Mor/neon gradyanlar, parlayan kutular, emoji dolu etiketler veya karmaşık kart yığınları kullanılmaz; sade, okunaklı, klavye/tıklama hızı yüksek profesyonel bir çalışma arayüzü kurulur.

---

## 3. Kısıtlar (Constraints)

- **Çalışma Ortamı:** Windows masaüstü ortamı, Node.js v26+, yerel dosya sistemi.
- **Ücretsiz Gemini API Sınırları (Free Tier):**
  - Model bazlı dakikada istek (RPM — tipik olarak 10–15 RPM) ve günlük istek (RPD) kotaları mevcuttur.
  - Tüm Gemini çağrıları tek bir merkezi **Hız Sınırlı Kuyruk (Rate-Limited Queue)** üzerinden geçmelidir (varsayılan güvenli hız: dakikada 10 istek / 6 saniye aralık, kullanıcı ayarlardan değiştirebilir; HTTP `429` alındığında `Retry-After` / üstel geri çekilme uygulanır ve üst durum çubuğunda gösterilir).
  - Kota israfını önlemek için Teknokent ve ilan taramasında **iki aşamalı filtre** uygulanır: önce maliyetsiz yerel kural/anahtar kelime elemesi (ör. tamamen alakasız sektörlerin veya e-postası/sitesi olmayan kayıtların elenmesi), ardından Gemini değerlendirmesi.
- **Tekil Tarayıcı Bağlamı:** Playwright kalıcı profil dizinini (`userDataDir`) aynı anda yalnızca tek bir Chromium süreci kilitleyebilir; bu nedenle tüm tarama, oturum açma ve başvuru görevleri arka uçtaki tekil `BrowserManager` servisi üzerinden sıralı/kontrollü sekme yönetimiyle yürütülür.

---

## 4. Değerlendirilen Yaklaşımlar ve Seçim (Approaches)

1. **Yaklaşım 1 — Node.js (TypeScript) Arka Uç + React (Vite) Ön Yüz + Yerel SQLite *(Seçilen Yaklaşım)*:**
   - Uzun süreli çalışan tek bir Node.js sunucusu; Playwright kalıcı tarayıcısını, Gemini hız sınırı kuyruğunu, PDF metin çıkarıcıyı, `nodemailer` SMTP göndericisini ve SQLite veritabanını yönetir. React arayüzü REST API ve canlı durum güncellemeleri için SSE (Server-Sent Events) ile konuşur.
   - *Ödünleşim:* Masaüstü `.exe` paketi yerine `localhost` üzerinde çalışan yerel bir web uygulamasıdır; buna karşılık Playwright TypeScript uyumu en üst düzeydedir, bellek kullanımı düşüktür ve tek komutla (`npm run dev` / `npm start`) ayağa kalkar.
2. **Yaklaşım 2 — Python (FastAPI) Arka Uç + React Ön Yüz:**
   - Kazıma ve PDF işleme Python'da, arayüz React'ta çalışır.
   - *Elendi çünkü:* Tek kişilik yerel bir araçta hem Python (`venv`/`pip`) hem Node (`npm`) bağımlılıklarını ve iki ayrı dildeki veri modellerini senkronize tutmak gereksiz bakım yükü yaratır.
3. **Yaklaşım 3 — Electron + React + Playwright Masaüstü Uygulaması:**
   - Uygulamayı bağımsız masaüstü penceresi olarak paketler.
   - *Elendi çünkü:* Electron kendi Chromium'unu çalıştırırken yanına görünür bir Playwright Chromium'u açmak bellek tüketimini ikiye katlar ve IPC/süreç yönetimini ağırlaştırır.

---

## 5. Karar Özeti (Kullanıcı Kararları vs. Mimari Tercihler)

### Kullanıcının Belirlediği Kararlar
- **Kullanım Amacı:** Kendi kişisel iş arama akışı için kullanılacak.
- **Tarayıcı Etkileşimi:** Görünür (headed) Playwright ekranı kullanılacak; giriş/doğrulama gerektiğinde kullanıcı kendi bilgileriyle doğrudan tarayıcıda giriş yapacak.
- **Otomasyon Sınırı:** Onay kuyruklu yarı-otomatik sistem (Gemini puanlar ve taslak üretir, kullanıcı onayladığında başvuru/gönderim yapılır).
- **İş İlanı Platformları:** Odaklı platform adaptörleri olarak **LinkedIn** ve **Kariyer.net** ile başlanacak.
- **Ek Başvuru Soruları Davranışı:** Tarama sırasında başvuru pencereleri açılmayacak. Kullanıcı kuyrukta onay verdikten sonra formda işverene özel ek sorular çıkarsa Gemini taslak yanıtları kutulara yazacak ve **son "Gönder" adımından önce duraklayıp** kullanıcının kontrolüne bırakacak; ek soru yoksa doğrudan gönderecek.
- **Teknokent & E-posta Kapsamı:** Seçilen şehirdeki teknokent rehberlerinden firmalar çekilip kendi web sitelerindeki İletişim/Kariyer sayfalarından e-postalar kazınacak; özel İK maili bulunamazsa uygun firmaların genel mailleri (`info@`, `iletisim@`) **"Genel Mail"** etiketiyle kuyruğa alınacak.
- **Arayüz Yerleşimi:** **Seçenek A — Odaklı Onay Kutusu (Master-Detail)** düzeni.
- **Teknik Mimari:** **Yaklaşım 1 — Node.js (TypeScript) + React (Vite) + SQLite + SMTP e-posta gönderimi**.

### Tasarımcının/Geliştiricinin Önerdiği Tamamlamalar (Builder Proposals)
- **Çoklu CV + Sabit Aday Profili:** Yalnızca PDF CV metni LinkedIn Kolay Başvuru'daki yapısal sorulara ("Kaç yıl X deneyiminiz var?", "Maaş beklentiniz nedir?") yanıt vermek için her zaman yeterli olmayabilir; bu yüzden CV yükleme ekranının yanında kısa bir **"Aday Bilgi Kartı"** (iletişim, deneyim özeti, varsayılan yanıtlar) bulunur.
- **Eşik Puanı Filtresi:** Gemini'nin örneğin 50/100 altı puan verdiği düşük uyumlu ilanlar onay kuyruğunu kirletmemek için varsayılan olarak "Düşük Uyum / Arşiv" sekmesine düşer (eşik değeri ayarlardan değiştirilebilir).
- **Teknokent Rehber Esnekliği:** Türkiye'deki başlıca teknokentlerin firma listesi sayfaları yerleşik dizin olarak gelir; ancak teknokent siteleri zamanla HTML yapılarını değiştirebildiği için hem genel amaçlı bir firma/link keşfedici (DOM + sayfalama tarayıcı) hem de kullanıcının yeni teknokent rehber URL'si ekleyebileceği bir alan sunulur.
- **Ayarlar & Gizli Bilgiler:** Gemini API anahtarı ve SMTP (Gmail Uygulama Şifresi) bilgileri yerel `.env` / yerel ayar tablosunda saklanır, versiyon kontrolüne kesinlikle girmez.

---

## 6. Sistem Mimarisi ve Temel Akışlar

### 6.1 Modüller
1. **`server/db` (Yerel Veritabanı — SQLite):**
   - `cvs`: Yüklü PDF dosyaları, çıkarılan ham metin, etiket/rol adı, varsayılan mı bilgisi.
   - `candidate_profile`: Telefon, şehir, LinkedIn/GitHub linkleri, çalışma tercihi, ek soru-cevap notları ve değerlendirme/mail prompt şablonları.
   - `scan_runs`: Başlatılan ilan veya teknokent tarama görevleri ve ilerleme durumu.
   - `opportunities`: Keşfedilen iş ilanları ve teknokent firmaları (`type`: `'job_linkedin' | 'job_kariyernet' | 'teknokent_email'`, kaynak URL, başlık/firma, ham açıklama, bulunan e-postalar, `email_type`: `'hr' | 'general'`, eşleşme skoru, Gemini gerekçesi, önerilen `cv_id`, taslak konu/ön yazı, varsa duraklatılan form soruları özeti, `status`: `'discovered' | 'evaluated' | 'pending_approval' | 'below_threshold' | 'approved_executing' | 'waiting_form_review' | 'completed' | 'failed' | 'rejected'`).
   - `settings`: Gemini model adı (`gemini-2.5-flash` varsayılan), RPM sınırı, minimum eşleşme skoru, SMTP ayarları (sunucu, port, gönderici adresi).
2. **`server/browser` (`BrowserManager` & Adaptörler):**
   - `data/browser-profile` dizininde görünür Playwright Chromium bağlamını yönetir; "Tarayıcıyı Aç / Öne Getir" ve oturum kontrolü uç noktaları sunar.
   - Giriş duvarı, doğrulama ekranı veya CAPTCHA algılandığında aktif görevi `waiting_for_user_login` durumuna geçirir ve SSE üzerinden ön yüze bildirim gönderir; kullanıcı "Giriş Yaptım, Devam Et" dediğinde kaldığı adımdan sürdürür.
   - **Adaptörler:** `LinkedInAdapter` ve `KariyerNetAdapter` (salt-okunur arama; onay sonrası site içi başvuruda standart alanları otomatik tamamlama, özel eleme sorusu çıktığında Gemini ile doldurup son gönderim öncesi `waiting_form_review` durumunda duraklama ve kullanıcı "Formu Onayla & Gönder" dediğinde tamamlama; harici ilanları sekmede hazır açma), `TeknokentScraper` (şehirdeki teknokent rehberinden firma + web sitesi çıkarma ve firma sitesinde e-posta kazıma).
3. **`server/ai` (`GeminiService` & `RateLimitQueue`):**
   - Resmi `@google/genai` SDK'sı ile JSON şemalı (`responseSchema`) yapısal çıktı üretir (puan, gerekçe, seçilen CV ID, konu, ön yazı/mail metni; başvuru sırasında özel soru çıkarsa soru listesine karşılık taslak yanıtlar).
   - İstekleri kalıcı/bellek içi hız sınırlı kuyrukta sıraya sokar, anlık RPM kullanımını ve kuyruk uzunluğunu SSE ile ön yüze yayınlar.
4. **`server/mailer` (`SmtpMailer`):**
   - Yalnızca kullanıcı onayladığında tetiklenir; seçilen CV'nin PDF dosyasını ek (`attachment`) olarak koyup düzenlenmiş konu ve metinle gönderir, gönderim kaydını günceller.
5. **`client` (React + Vite — Odaklı Onay Kutusu Arayüzü):**
   - **Üst Canlı Durum Çubuğu:** Playwright durumu (Hazır / Tarama Yapıyor / Giriş Bekleniyor / Form Kontrolü Bekleniyor + aksiyon butonu), aktif tarama ilerlemesi ve Gemini RPM kota göstergesi.
   - **Sol İnce Navigasyon Rayı:**
     1. *Onay Kuyruğu* (varsayılan ekran — tümü / ilanlar / teknokent mailleri / geçmiş filtreleriyle),
     2. *Tarama Başlat* (LinkedIn & Kariyer.net arama formu + Şehir bazlı Teknokent tarama başlatıcı),
     3. *CV'ler & Profil* (PDF yükleme, önizleme ve aday bilgi kartı),
     4. *Promptlar & Ayarlar* (İlan değerlendirme promptu, Teknokent değerlendirme/mail promptu, Gemini API & SMTP ayarları).
   - **Master-Detail Çalışma Alanı:** Solda skor, kaynak rozeti (`LinkedIn`, `Kariyer.net`, `İK Maili`, `Genel Mail`, `Form Kontrolü`) ve firma/ilan özetiyle kompakt liste; sağda Gemini'nin eşleşme analizi, CV seçici açılır menüsü, düzenlenebilir konu/ön yazı editörü (veya `waiting_form_review` aşamasındaysa doldurulan ek soruların özeti + "Son Gönderimi Tamamla" butonu) ile **Atla/Reddet** ve **Onayla & Başvur / Gönder** aksiyonları.

---

## 7. Geliştiriciye Bırakılan Detaylar (Left to the Builder)

Aşağıdaki uygulama detayları geliştirme ve planlama aşamasında mühendislik kararına bırakılmıştır:
- Monorepo / klasör organizasyonu (`package.json` workspaces veya kök + `client/` + `server/` yapısı) ve kullanılacak spesifik yardımcı kütüphaneler (ör. PDF metin çıkarma için `pdf-parse` veya `unpdf`, SQLite için Node yerleşik `node:sqlite` veya `better-sqlite3`, stil için Tailwind CSS veya modüler CSS).
- Görsel tasarım dili (`frontend-design` ve `unslop` ilkeleri doğrultusunda tipografi eşleşmesi, renk paleti, boşluk sistemi ve klavye kısayolları).
- Yerleşik Türkiye teknokent dizinindeki başlangıç teknokent listesi (İstanbul, Ankara, İzmir, Kocaeli, Bursa vb. ana teknokentler) ve DOM kazıyıcı sezgisel kuralları (heuristics).
- Gemini JSON şema alan adları ve varsayılan Türkçe prompt metinlerinin ince ayarı.
