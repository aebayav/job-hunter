# Job Hunter (Türkiye `ai-job-search` Birleşik Sürüm)

Job Hunter, tamamen yerel çalışan, insan onaylı bir iş arama, terzi işi CV üretme ve Türk teknokent İK ulaşım aracıdır. **LinkedIn**, **Kariyer.net** ve **Youthall** ilanlarını kalıcı bir Playwright tarayıcı penceresinde tarar (veya dışarıda gördüğünüz tekil ilanı doğrudan alır), teknokent firma rehberlerinden İK e-postaları toplar ve `ai-job-search` metodolojisini Türkiye iş piyasası dinamikleriyle uygular:

- **İlan Güvenlik Kapısı (`PostingGuard`):** İlan metnindeki gizli HTML bloklarını, görünmez Unicode/Tag karakterlerini ve yapay zeka yönlendirme (prompt-injection) girişimlerini Gemini görmeden temizler.
- **5 Boyutlu Puanlama + Dil & Kırmızı Çizgi Kapısı:** Her ilanı *Teknik Beceri, Deneyim, Çalışma Şekli & Konum, Dil Kapısı (`TR` / `EN`) ve Türkiye Koşulları (askerlik, hibrit/ofis kırmızı çizgileri)* üzerinden değerlendirir.
- **Peşin `Drafter → Reviewer → A4 PDF CV → ATS` Hattı:** Eşik puanını geçen her fırsat için (asla deneyim uydurmadan) ilanın dilinde terzi işi CV + Ön Yazı yazar, ikinci bir İşe Alım Yöneticisi Eleştirmeni geçişiyle cilalar, yerel LaTeX gerektirmeden `moderncv` A4 Print-CSS şablonunu PDF'e basar ve `unpdf` ile ATS anahtar kelime kapsamını doğrular.
- **Mülakat & Gelişim (`CareerCoach`):** Başvurular için **STAR Mülakat Hazırlık Paketi** ve eksik beceriler için öncelikli **Öğrenme Planı (`/upskill`)** üretir.

Hiçbir e-posta veya başvuru, siz **Onay Kuyruğu**'nda açıkça onaylamadan gönderilmez.

## İlk Kurulum

1. **Gemini API anahtarı:** [Google AI Studio](https://aistudio.google.com/app/apikey) üzerinden ücretsiz bir anahtar alıp **Promptlar & Ayarlar** ekranına kaydedin (`gemini-3.5-flash-lite` varsayılan modeldir; RPM sınırı ve eşik puanı ayarlanabilir).
2. **SMTP e-posta:** Gmail kullanıyorsanız hesabınız için bir [Uygulama Parolası](https://myaccount.google.com/apppasswords) oluşturup SMTP alanlarına girin (`smtp.gmail.com`, port `465`) ve **"SMTP Bağlantısını Test Et"** ile doğrulayın.
3. **CV ve Otomatik Profil (`/setup`):** **CV'ler & Profil** ekranından PDF CV(ler)inizi yükleyin (taranmış/görsel olmayan metin tabanlı PDF), ardından **"CV'lerden Otomatik Doldur"** butonuyla diller, askerlik durumu ve STAR mülakat örneklerini tek tıkla doldurup kırmızı çizgilerinizi kaydedin.

Tüm veriler yerel `data/job-hunter.sqlite` veritabanında ve `data/tailored-cvs/` klasöründe saklanır.

## Başlatma

```powershell
npm.cmd install
npm.cmd run dev
```

Geliştirme modunda API sunucusu `http://localhost:3001`, arayüz (Vite) `http://localhost:5173` adresinde çalışır.

Üretim modu için:

```powershell
npm.cmd run build
npm.cmd start
```

`npm.cmd start`, sunucuyu ve derlenmiş arayüzü tek adresten (`http://localhost:3001`) sunar.

## Playwright Tarayıcısı ve Onay Akışı

Tarayıcı penceresi kalıcı profil (`data/browser-profile`) ile açılır; LinkedIn ve Kariyer.net girişlerini doğrudan o pencerede siz yaparsınız (CAPTCHA veya giriş ekranlarında sistem otomatik duraklar).

1. **Onayla & Gönder / Onayla & Başvur** — Varsayılan olarak üretilen **Terzi İşi PDF CV** seçilidir (`PDF'i Gör` ile önizleyebilir veya tek tıkla yüklü ham CV'nize geçebilirsiniz).
2. **Form Kontrolü** — İşverene özel sorular çıkarsa başvuru son gönderimden önce duraklar; Gemini'nin doldurduğu yanıtları kontrol edip **"Son Gönderimi Tamamla"** dediğinizde başvuru biter.
