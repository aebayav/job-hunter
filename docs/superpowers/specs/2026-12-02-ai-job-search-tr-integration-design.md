# Job Hunter — `ai-job-search` Türkiye Entegrasyonu Tasarım Dokümanı

**Tarih:** 2026-12-02  
**Durum:** Onaylandı  
**Kapsam Boyutu:** Kapsamlı Özellik Paketi (Full Project Extension)  
**Temel Sistem:** `docs/superpowers/specs/2026-12-01-job-hunter-design.md`

---

## 1. Amaç ve Neden (Intent & Why)

Mevcut **Job Hunter** uygulaması; LinkedIn, Kariyer.net ve şehir bazlı Teknokent İK e-postalarını tarayıp sabit PDF CV ile yarı-otomatik başvuru ve mail gönderimi yapmaktadır. Açık kaynaklı `ai-job-search-dev/ai-job-search` çerçevesi ise başvuru otomasyonu yapmamakta, ancak **her ilana özel terzi işi (tailored) PDF CV + Ön Yazı derleme, Drafter-Reviewer çift ajan denetimi, ATS metin katmanı doğrulaması, ilan güvenlik taraması (`PostingGuard`), STAR mülakat hazırlığı (`/interview`) ve beceri açığı analizi (`/upskill`)** konularında güçlü bir metodoloji sunmaktadır.

Bu tasarımın amacı; `ai-job-search` metodolojisini **Türkiye iş piyasası koşullarına** (Türkçe/İngilizce çift dilli ilan ekosistemi, tam Türkçe tipografi `ğüşiöçİĞÜŞÖÇ`, Youthall desteği, askerlik/hibrit/konum kırmızı çizgileri ve yerel LaTeX kurulumu gerektirmeyen PDF derleme) uyarlayarak doğrudan **Job Hunter** web arayüzüne ve arka uç boru hattına entegre etmektir.

Kullanıcının kararı doğrultusunda terzi işi CV ve ön yazı üretimi **peşinen (upfront)** çalışır: taramada (veya tekil `/apply` girişinde) eşik puanını ve kırmızı çizgi kapısını geçen her iş ilanı ve teknokent firması, Onay Kuyruğu'na düşmeden hemen önce otomatik olarak `Drafter → Reviewer → A4 PDF Derleme → ATS Kontrolü` adımlarından geçerek tek tıkla onaylanmaya hazır hale gelir.

---

## 2. Hedefler, Kapsam Dışı Olanlar ve Anti-Hedefler

### Hedefler (Goals)
1. **`PostingGuard` (Deterministik İlan Güvenlik Kapısı):** İlan veya firma metni Gemini'ye gitmeden önce gizli HTML bloklarını (`display:none`, `visibility:hidden`, `opacity:0`, `font-size:0`, `hidden`, `aria-hidden`), görünmez/manipülatif Unicode karakterleri (`zero-width`, `bidi`, Unicode Tag `U+E0000–U+E007F`), karışık alfabe taklitlerini (Latin+Kiril) ve prompt-injection kalıplarını temizlemek; şüpheli sinyalleri `guardWarnings` rozetiyle kullanıcıya göstermek.
2. **Türkiye Odaklı 5 Boyutlu Puanlama + Dil & Kırmızı Çizgi Kapısı (`FitEvaluator`):**
   - Her fırsatı 5 boyutta (0–100) puanlamak:
     1. *Teknik Beceri Uyumu (%35)*
     2. *Deneyim & Rol Uyumu (%25)*
     3. *Çalışma Şekli & Şehir Uyumu (%15)*
     4. *Dil Kapısı (%10 — TR/EN seviye karşılaştırması)*
     5. *Türkiye Piyasası & Kırmızı Çizgi Uyumu (%15 — askerlik, hibrit/ofis beklentisi, vardiya/seyahat vb.)*
   - Hedef dilini (`'tr' | 'en'`) tespit etmek: İngilizce yazılmış ilanlara ve İngilizce iletişim kullanan global firmalara `'en'`, Türkçe ilanlara ve yerel teknokent firmalarına `'tr'` seçmek.
   - Adayın beyan ettiği dillerle ilanın dil şartını karşılaştırıp `languageGateStatus: 'pass' | 'flag' | 'fail'` üretmek (`'fail'`: adayın hiç bilmediği dil şartı; `'flag'`: adayın seviyesini zorlayabilecek üst seviye dil şartı — kuyruğa alınır ama uyarı rozeti gösterilir).
   - `dealBreakerTriggered === true` veya `languageGateStatus === 'fail'` veya `score < settings.minScoreThreshold` olan kayıtları `'below_threshold'` durumuna ayırmak ve bu kayıtlarda kesinlikle Drafter/Reviewer kotası harcamamak.
3. **Peşin `Drafter → Reviewer` Terzi İşi CV & Ön Yazı Boru Hattı:**
   - Eşiği geçen fırsatlar (hem iş ilanları hem eşleşen teknokent firmaları) için:
   - **Adım A (Drafter):** Yalnızca adayın yüklü CV'lerindeki ve Aday Bilgi Kartındaki gerçek bilgilere dayanarak (*Dürüstlük Kuralı / Honesty Rule* — uydurma teknoloji/deneyim yasak), tespit edilen dilde (`'tr'` veya `'en'`), ilanla/firmayla en ilgili deneyim maddelerini öne çıkaran yapısal `TailoredCvData` ve ileriye dönük Ön Yazı / İK E-postası üretmek.
   - **Adım B (Reviewer — İşe Alım Yöneticisi Eleştirmeni):** İkinci bağımsız Gemini çağrısıyla Drafter çıktısını kaynak CV metnine ve ilana karşı denetlemek; kaynakta kanıtı olmayan iddiaları silmek, jenerik yapay zeka ifadelerini ve ilan cümlelerini papağan gibi tekrarlayan yankı tuzaklarını (*echo traps*) düzeltip revize `TailoredCvData`, revize Ön Yazı ve kısa `reviewerNotes` döndürmek.
4. **LaTeX Gerektirmeyen A4 PDF Derleyici (`TailoredPdfCompiler`) & `unpdf` ATS Doğrulama:**
   - Kullanıcının görünür Playwright penceresini (`BrowserManager`) hiç bölmeyen izole, başsız (headless) bir Chromium PDF motoruyla `moderncv` esintili A4 Print-CSS şablonunu (`data/tailored-cvs/opp-<id>-cv.pdf`) tam Türkçe karakter desteğiyle 1–2 sayfa olarak derlemek (taşma durumunda kompakt yoğunluk moduna otomatik geçerek en fazla 2 sayfada tutmak).
   - Üretilen PDF'in metin katmanını `unpdf` ile geri okuyarak iletişim bilgilerinin (e-posta/telefon) düz metin olarak yer aldığını, sayfa sayısını ve ilandaki/firmadaki teknik anahtar kelimelerin kapsama oranını (`coveragePercent`, `matchedKeywords`, `honestGaps`) doğrulamak.
   - Onaylandığında `ScanOrchestrator`, `useTailoredCv === true && tailoredCvPath` mevcutsa terzi işi PDF dosyasını (temiz bir dosya adıyla, ör. `Ad_Soyad_CV.pdf`) hem `SmtpMailer` ekine hem de `LinkedInAdapter` / `KariyerNetAdapter` dosya yükleme alanına iletir; kullanıcı arayüzden dilediği an yüklü ham CV'ye geri dönebilir.
5. **Türkiye Portal Genişletmesi (`YouthallAdapter`) & Tekil `/apply` Girişi (URL veya Metin):**
   - `youthall.com` üzerinde anahtar kelime ve şehir bazlı salt-okunur ilan taraması eklemek (`type: 'job_youthall'`, `applyMode: 'external'`).
   - Herhangi bir kaynaktan (Secretcv, şirket kariyer sitesi, LinkedIn paylaşımı vb.) kopyalanan ilan URL'sini veya ham ilan metnini tekil olarak sisteme verip (`POST /api/opportunities/manual-apply`) aynı peşin boru hattından geçirerek doğrudan Onay Kuyruğu'na düşürmek.
6. **CV'den Otomatik Profil Çıkarma (`/setup`), Mülakat Hazırlığı (`/interview`) ve Beceri Açığı (`/upskill`):**
   - CV'ler & Profil ekranında yüklü PDF CV'lerden tek tıkla Aday Bilgi Kartını, dil tablosunu ve STAR mülakat hikayelerini dolduran **"CV'lerden Otomatik Doldur (`/setup`)"** aksiyonu sunmak (`POST /api/profile/bootstrap-from-cvs`).
   - Herhangi bir fırsat için ilana, gönderilen CV'ye ve `honestGaps` listesine dayalı **STAR Mülakat Hazırlık Paketi** (`POST /api/opportunities/:id/interview-prep` — muhtemel sorular, STAR eşleşmeleri, eksik beceriler için dürüst köprü yanıtları, mülakatçıya sorulacak sorular) üretmek.
   - Değerlendirilmiş ilanlardaki eksik becerileri (`honestGaps`) toplayıp öncelikli **Beceri Açığı Isı Listesi & Öğrenme Planı (`POST /api/upskill/analyze`)** üreten **Mülakat & Gelişim** görünümü eklemek.

### Kapsam Dışı Olanlar (Non-Goals)
- Windows'ta MiKTeX / TeX Live kurulumu veya `.tex` derleme döngüsü.
- Notion MCP veya Gmail IMAP gelen kutusu okuma entegrasyonu.
- Youthall veya `manual_job` kayıtlarında site içi otomatik form doldurma (bunlar `applyMode: 'external'` olarak onaylandığında görünür Playwright sekmesinde açılır ve terzi işi PDF CV indirilebilir/hazır tutulur).

### Anti-Hedefler (Anti-Goals)
- **Deneyim Uydurma (Hallucinated Skills):** Kaynak CV'lerde veya Aday Profilinde bulunmayan hiçbir teknoloji, sertifika, şirket veya metrik terzi işi CV'ye eklenemez; eksikler `honestGaps` listesinde dürüstçe gösterilir.
- **Eşik Altı Kayıtlarda Kota Yakma:** Kırmızı çizgiye takılan, dil kapısından kalan (`fail`) veya `minScoreThreshold` altında kalan kayıtlar için Drafter/Reviewer/PDF derleme çalıştırılmaz.
- **Görünür Tarayıcıyı Bölme:** Terzi işi PDF üretimi kullanıcının giriş yaptığı görünür Playwright penceresinde sekme açıp kapatmaz; ayrı başsız (headless) derleyicide çalışır.
- **Onaysız Gönderim:** Hiçbir başvuru veya e-posta kullanıcının açık "Onayla" aksiyonu olmadan gönderilmez.

---

## 3. Kısıtlar ve Kota Dayanıklılığı (Constraints & Quota Resilience)

- **Ücretsiz Gemini API Akışı:**
  - Eşiği geçmeyen kayıt: **1 Gemini çağrısı** (`evaluateOpportunity`).
  - Eşiği geçen kayıt: **3 sıralı Gemini çağrısı** (`evaluateOpportunity` → `draftTailoredApplication` → `reviewTailoredApplication`), tamamı mevcut `RateLimitQueue` üzerinden hız sınırına uyarak geçer.
- **Kısmi Kota Tükenmesi Koruması (`quota_skipped`):**
  - Eğer `evaluateOpportunity` başarılı olup kayıt eşiği geçtikten sonra Drafter veya Reviewer adımında günlük kota (`QuotaExhaustedError`) tükenirse (veya PDF derleme beklenmedik bir hata verirse), kayıt **asla kaybolmaz ve `'failed'` durumuna atılmaz**: Adım 1'de üretilen ön yazı ve seçilen yüklü ham CV ile `'pending_approval'` durumuna alınır (`useTailoredCv = false`, `tailoringStatus = 'quota_skipped'` veya `'failed'`).
  - Kullanıcı dilerse ham CV ile hemen başvurabilir, dilerse detay ekranındaki **"Terzi İşi CV Üret / Yenile"** (`POST /api/opportunities/:id/regenerate-cv`) butonuyla tekil olarak yeniden üretebilir.
- **Geriye Dönük Veritabanı Uyumu:** Mevcut `data/job-hunter.sqlite` dosyası silinmeden, başlangıçta `PRAGMA table_info(...)` kontrolüyle eksik sütunları ekleyen idempotent şema yükseltmesi uygulanır.

---

## 4. Değerlendirilen Yaklaşımlar ve Seçim (Approaches)

1. **Yaklaşım 1 — Print-CSS (`moderncv` A4 Şablonu) + İzole Headless Chromium PDF + `unpdf` ATS Doğrulama *(Seçilen Yaklaşım)*:**
   - Gemini yapısal JSON (`TailoredCvData`) üretir, Reviewer ajan doğrular, izole başsız Chromium sayfası A4 Print-CSS şablonunu PDF'e basar ve `unpdf` metin katmanını okuyup ATS anahtar kelime kapsamını hesaplar.
   - *Neden seçildi:* Sıfır harici LaTeX kurulumu, kusursuz Türkçe karakter desteği, milisaniyelik derleme hızı ve LaTeX sözdizimi hatalarıyla ücretsiz API kotası harcamama avantajı.
2. **Yaklaşım 2 — `pdfkit` / `pdf-lib` ile Koordinat Tabanlı PDF Çizimi:**
   - *Elendi çünkü:* Çok sayfalı dinamik deneyim maddelerinde yetim başlık engelleme ve tipografik denge HTML/CSS baskı motoruna göre kırılgandır.
3. **Yaklaşım 3 — Yerel MiKTeX (`lualatex` / `xelatex`) Kurulumu:**
   - *Elendi çünkü:* Ağır harici kurulum gerektirir ve LLM kaynaklı `.tex` kaçış karakteri hataları ücretsiz Gemini kotasını tüketir.

---

## 5. Karar Özeti (Kullanıcı Kararları vs. Mimari Tercihler)

### Kullanıcının Belirlediği Kararlar
- **Birleşik Mimari:** `ai-job-search` yetenekleri Türkiye uyarlamasıyla doğrudan mevcut **Job Hunter** uygulamasına entegre edilecek.
- **Peşin (Upfront) Hazırlık:** Eşiği geçen fırsatlar kuyruğa düşmeden önce otomatik olarak `Drafter → Reviewer → PDF CV → ATS Kontrolü` boru hattından geçecek.
- **PDF Derleme Motoru:** **Yaklaşım 1** (Print-CSS A4 şablonu + İzole Headless Chromium PDF + `unpdf` ATS doğrulama).

### Tasarımcının/Geliştiricinin Önerdiği Tamamlamalar (Builder Proposals)
- **Çift Modlu CV Seçici (`Terzi İşi PDF` / `Yüklü Ham PDF`):** Onay Kuyruğu'nda terzi işi PDF hazırsa varsayılan seçili gelir (`useTailoredCv = true`), tarayıcıda önizlenebilir (`GET /api/opportunities/:id/tailored-cv.pdf`) ve istenirse tek tıkla yüklü orijinal CV'lerden birine geçilebilir.
- **2 Sayfa Taşma Koruması:** Derlenen PDF 2 sayfayı aşarsa derleyici şablonu otomatik olarak kompakt boşluk modunda (`compact: true`) yeniden basarak `ai-job-search`'teki maksimum 2 sayfa kuralını korur.
- **Kota Korumalı Geri Düşüş (`quota_skipped`):** Drafter/Reviewer aşamasında kota biterse fırsat ham CV ile yine de onay kuyruğuna düşer ve tekil yeniden üretim butonu açık kalır.
- **CV'den Otomatik Profil Çıkarma (`/setup`):** Kullanıcının yeni profil alanlarını (diller, askerlik, STAR örnekleri) elle yazmak zorunda kalmaması için yüklü CV'lerden tek tıkla doldurma butonu sunulur.

---

## 6. Sistem Mimarisi ve Modül Değişiklikleri

### 6.1 Ortak Tipler ve Veritabanı (`src/shared/types.ts` & `src/server/db/database.ts`)
- `OpportunityType`: `'job_linkedin' | 'job_kariyernet' | 'job_youthall' | 'teknokent_email' | 'manual_job'`
- `ScanKind`: `'linkedin' | 'kariyernet' | 'youthall' | 'teknokent'`
- `CandidateProfile` ek alanlar: `languages: string`, `militaryStatus: string`, `dealBreakers: string`, `starExamples: string`.
- `FitBreakdown`: `{ technicalSkills: number; experienceMatch: number; workModeLocation: number; languageGateScore: number; trMarketFit: number; detectedLanguage: 'tr' | 'en'; languageGateStatus: 'pass' | 'flag' | 'fail'; languageGateNote: string; dealBreakerTriggered: boolean; dealBreakerReason: string | null }`
- `TailoredCvData`: `{ language: 'tr' | 'en'; fullName: string; targetHeadline: string; contactLine: string; linksLine: string; summary: string; experience: { role: string; company: string; period: string; location: string; bullets: string[] }[]; projects: { name: string; detail: string }[]; skills: { category: string; items: string[] }[]; education: { degree: string; school: string; year: string }[]; languages: string[] }`
- `AtsReport`: `{ coveragePercent: number; matchedKeywords: string[]; honestGaps: string[]; contactLayerOk: boolean; pageCount: number }`
- `InterviewPrepPack`: `{ language: 'tr' | 'en'; companyBrief: string; likelyQuestions: { question: string; whyAsked: string; starAnswer: string }[]; gapBridges: { gap: string; honestBridge: string }[]; questionsToAsk: string[]; createdAt: string }`
- `UpskillReport`: `{ id: number; analyzedCount: number; topGaps: { skill: string; frequency: number; priority: 'high' | 'medium' | 'low'; studyPlan: string }[]; summaryAdvice: string; createdAt: string }`
- `Opportunity` ek alanlar: `guardWarnings: string[]`, `fitBreakdown: FitBreakdown | null`, `tailoringStatus: 'none' | 'generating' | 'ready' | 'quota_skipped' | 'failed'`, `tailoredCvData: TailoredCvData | null`, `tailoredCvPath: string | null`, `useTailoredCv: boolean`, `reviewerNotes: string | null`, `atsReport: AtsReport | null`, `interviewPrep: InterviewPrepPack | null`.

### 6.2 Arka Uç Servisleri ve Uç Noktalar
1. **`src/server/security/postingGuard.ts` (`sanitizeAndInspectPosting`):**
   - HTML/metin girdisinden gizli CSS elemanlarını ve görünmez/tag Unicode dizilerini söküp temiz metin ve `warnings: string[]` üretir.
2. **`src/server/cv/tailoredPdfCompiler.ts` (`TailoredPdfCompiler`):**
   - `compileAndVerify({ opportunityId, cvData, candidateProfile, rawPostingText }): Promise<{ pdfPath: string; atsReport: AtsReport }>`
   - İzole başsız Chromium örneğiyle HTML A4 şablonunu PDF'e basar; `unpdf` ile sayfa sayısını kontrol eder (`pageCount > 2` ise kompakt CSS ile tekrar basar), iletişim bilgilerinin metin katmanında bulunduğunu ve ilandaki teknik anahtar kelimelere karşı kapsama yüzdesini hesaplar.
3. **`src/server/ai/geminiService.ts`:**
   - `evaluateOpportunity` (5 boyutlu şema + TR/EN dil ve kırmızı çizgi kapısı + `honestGaps`),
   - `draftTailoredApplication` (kaynak CV + profilden `TailoredCvData` + Ön Yazı),
   - `reviewTailoredApplication` (kaynak doğrulama + yankı tuzağı temizliği + `reviewerNotes`),
   - `bootstrapProfileFromCvs`, `generateInterviewPrep`, `generateUpskillReport`.
4. **`src/server/browser/adapters/youthallAdapter.ts`:**
   - `YouthallAdapter.searchJobs({ keywords, location, limit })` ile `youthall.com` ilanlarını salt-okunur toplar.
5. **Yeni Express Uç Noktaları (`src/server/app.ts`):**
   - `POST /api/scans/jobs` artık `platform: 'linkedin' | 'kariyernet' | 'youthall' | 'all'` destekler.
   - `POST /api/opportunities/manual-apply` (`{ url?: string; rawText?: string; title?: string; company?: string; city?: string }`) — tekil ilan ekleme ve peşin değerlendirme/CV üretimi.
   - `GET /api/opportunities/:id/tailored-cv.pdf` — üretilen PDF'i tarayıcıda görüntüleme/indirme.
   - `POST /api/opportunities/:id/regenerate-cv` — tekil fırsat için Drafter → Reviewer → PDF → ATS hattını yeniden çalıştırma.
   - `PATCH /api/opportunities/:id` — mevcut alanlara ek olarak `useTailoredCv?: boolean` günceller.
   - `POST /api/profile/bootstrap-from-cvs` — yüklü CV'lerden aday profilini otomatik doldurma.
   - `POST /api/opportunities/:id/interview-prep` — fırsat için STAR mülakat paketi üretme.
   - `GET /api/upskill/latest` & `POST /api/upskill/analyze` — beceri açığı ve çalışma planı üretme.

### 6.3 Ön Yüz Değişiklikleri (`src/client/`)
- **`NavRail`:** `Mülakat & Gelişim` (`coach`) sekmesi eklenir.
- **`ApprovalQueueView`:**
  - `PostingGuard` uyarı şeridi (varsa), `TR` / `EN` dil rozeti ve `Dil Uyarısı (FLAG)` rozeti,
  - Kompakt **5 Boyutlu Uyum Çubuğu** + Reviewer eleştirmen notu,
  - **CV Kaynağı Seçici:** `Terzi İşi PDF CV (%XX ATS · N sayfa)` [PDF'i Gör] [Yenile] veya `Yüklü Ham CV` seçimi + `Dürüst Boşluklar (Honest Gaps)` etiketleri,
  - `Mülakata Hazırlan` kısayol aksiyonu.
- **`ScanLauncherView`:** Platform seçeneklerine `Youthall` ve `Tümü (LinkedIn + Kariyer.net + Youthall)` eklenir; yanına **Tekil İlan Değerlendir (`/apply` — URL veya Metin Yapıştır)** kartı eklenir.
- **`CvProfileView`:** Üstte **CV'lerden Otomatik Doldur (`/setup`)** butonu; Aday Bilgi Kartında `Diller`, `Askerlik Durumu`, `Kırmızı Çizgiler (Deal-breakers)` ve `STAR Örnekleri` alanları.
- **`CareerCoachView`:** Fırsat seçip **STAR Mülakat Hazırlık Paketi** üretme/inceleme ve tüm değerlendirilen ilanlardan **Beceri Açığı & Öğrenme Planı (`/upskill`)** oluşturma görünümü.

---

## 7. Geliştiriciye Bırakılan Detaylar (Left to the Builder)

- Print-CSS A4 şablonunun görsel tipografi oranları, kompakt mod font/kenar boşluğu değerleri ve HTML kaçış (escaping) yardımcıları.
- ATS anahtar kelime çıkarıcısındaki Türkçe/İngilizce etkisiz kelime (stopword) sözlüğü ve teknik terim tokenizasyonu.
- `PostingGuard` içindeki spesifik CSS/Unicode regex desenleri.
- Manuel URL çekiminde önce hafif `fetch` (tarayıcı başlıklarıyla), başarısız olursa `BrowserManager` sekmesiyle metin okuma geri düşüşü.
