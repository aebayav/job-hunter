import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '../../src/server/db/database.js';
import { SmtpMailer } from '../../src/server/mailer/smtpMailer.js';

describe('SmtpMailer', () => {
  it('sends email with PDF CV attachment and blocks sending twice to a completed recipient', async () => {
    const db = new AppDatabase(':memory:');
    const tmpPdf = path.join(os.tmpdir(), `cv-${Date.now()}.pdf`);
    fs.writeFileSync(tmpPdf, '%PDF-1.4 test');

    const sendMail = vi.fn().mockResolvedValue({ messageId: '<msg-1>' });
    const mailer = new SmtpMailer(db, () => ({ sendMail, verify: vi.fn() }));

    const { record } = db.upsertDiscoveredOpportunity({
      type: 'teknokent_email',
      dedupeKey: 'email:ik@firma.com.tr',
      title: 'Firma A.Ş.',
      company: 'Firma',
      city: 'Ankara',
      sourceUrl: 'https://firma.com.tr',
      applyMode: 'email',
      rawDescription: 'Yazılım',
      recipientEmail: 'ik@firma.com.tr',
      emailType: 'hr',
    });
    const savedCv = db.insertCv({
      label: 'Backend CV',
      originalName: 'cv.pdf',
      filePath: tmpPdf,
      extractedText: 'Senior Node developer',
    });
    db.updateOpportunityDraft(record.id, { draftSubject: 'Başvuru', draftBody: 'Merhaba', selectedCvId: savedCv.id });

    const cv = { id: 1, originalName: 'Backend_CV.pdf', filePath: tmpPdf } as any;
    const settings = { smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpUser: 'me@gmail.com', smtpPass: 'app-pass', senderName: 'Ad Soyad' } as any;

    await mailer.sendOpportunityEmail({ opportunity: db.getOpportunityById(record.id)!, cv, settings });
    db.setOpportunityStatus(record.id, 'completed');
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0].attachments[0].path).toBe(tmpPdf);

    await expect(
      mailer.sendOpportunityEmail({ opportunity: db.getOpportunityById(record.id)!, cv, settings })
    ).rejects.toThrow(/daha önce gönderildi|engellendi/i);

    fs.unlinkSync(tmpPdf);
    db.close();
  });
});
