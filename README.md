# Job Hunter

Job Hunter, tamamen yerel çalışan, insan onaylı bir iş arama ve Türk teknokent İK ulaşım aracıdır. LinkedIn ve Kariyer.net ilanlarını kalıcı bir Playwright tarayıcı penceresinde tarar, teknokent firma rehberlerinden İK e-postaları toplar, her kaydı ücretsiz Gemini API ile CV'nize göre puanlar ve taslak hazırlar; hiçbir e-posta veya başvuru, siz Onay Kuyruğu'nda açıkça onaylamadan gönderilmez.

## İlk Kurulum

1. **Gemini API anahtarı:** [Google AI Studio](https://aistudio.google.com/app/apikey) üzerinden ücretsiz bir anahtar alıp **Ayarlar** ekranına kaydedin (ücretsiz katman `gemini-2.5-flash` modeli ile çalışır; dakika/dakika RPM limiti Ayarlar'dan ayarlanabilir).
2. **SMTP e-posta:** Gmail kullanıyorsanız hesabınız için bir [Uygulama Parolası](https://myaccount.google.com/apppasswords) oluşturun ve Ayarlar ekranındaki SMTP alanlarına girin (`smtp.gmail.com`, port `465`, kullanıcı adı, uygulama parolası). Göndermeden önce **"SMTP Bağlantısını Test Et"** ile doğrulayın.
3. **En az bir CV:** **CV'ler & Profil** ekranından bir veya birden fazla PDF CV yükleyin (taranmış/görsel PDF'ler kabul edilmez; metin tabanlı olmalı) ve aday bilgilerinizi doldurun. CV'siz veya anahtarsız taramalar kayıtları değerlendirmeden bekletir.

Tüm ayarlar `data/job-hunter.sqlite` veritabanında saklanır; `.env` dosyasına ihtiyaç yoktur.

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

`npm.cmd start`, sunucuyu `http://localhost:3001` üzerinde başlatır ve derlenmiş arayüzü aynı adresten sunar (`dist/client` derlemeden sonra varsa otomatik servis edilir).

## Playwright Tarayıcısı (İlk Açılış)

Tarayıcı penceresi kalıcı bir profil (`data/browser-profile`) ile açılır; LinkedIn ve Kariyer.net girişlerini **siz** yaparsınız — uygulama hiçbir zaman CAPTCHA veya giriş duvarını aşmaya çalışmaz. Oturum/doğrulama gerekirse sistem **"Giriş / Doğrulama Bekleniyor"** durumunda durur ve siz düğmeye basana kadar bekler. Pencereyi kapatsanız bile bir sonraki işlemde otomatik olarak yeniden açılır.

## Onay Akışı

Hiçbir şey onaysız gönderilmez:

1. **Onayla & Gönder / Onayla & Başvur** — Onay Kuyruğu'ndaki kaydı onaylarsınız; e-posta hemen gönderilir, site içi başvuru ise Playwright penceresinde otomatik doldurulur.
2. **Form Kontrolü** — İşverene özel sorular çıkarsa başvuru son gönderimden önce durur; Gemini'ın doldurduğu yanıtları pencereden kontrol edip düzeltebilirsiniz.
3. **Son Gönderimi Tamamla** — Yalnızca siz bastığınızda nihai gönderim yapılır ve kayıt "Tamamlandı" durumuna geçer.
