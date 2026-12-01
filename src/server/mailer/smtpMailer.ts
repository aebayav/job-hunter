import fs from 'node:fs';
import nodemailer, { type Transporter } from 'nodemailer';
import type { AppDatabase } from '../db/database.js';
import type { AppSettings, CvRecord, Opportunity } from '../../shared/types.js';

export type MailTransport = Pick<Transporter, 'sendMail' | 'verify'>;

export class SmtpMailer {
  constructor(
    private readonly db: AppDatabase,
    private readonly transportFactory: (settings: AppSettings) => MailTransport = createNodemailerTransport,
  ) {}

  async verifyConnection(settings: AppSettings): Promise<void> {
    assertSmtpSettings(settings);
    await this.transportFactory(settings).verify();
  }

  async sendOpportunityEmail(params: {
    opportunity: Opportunity;
    cv: CvRecord;
    settings: AppSettings;
  }): Promise<{ messageId: string }> {
    const { opportunity, cv, settings } = params;
    assertSmtpSettings(settings);

    if (this.db.isTargetBlocked(opportunity.dedupeKey)) {
      throw new Error('Bu alıcıya daha önce gönderildi veya engellendi; tekrar gönderim yapılamaz.');
    }
    if (!opportunity.recipientEmail) {
      throw new Error('Başvuru için alıcı e-posta adresi bulunamadı.');
    }
    if (!fs.existsSync(cv.filePath)) {
      throw new Error(`CV dosyası bulunamadı: ${cv.originalName}`);
    }

    const from = settings.senderName ? `"${settings.senderName}" <${settings.smtpUser}>` : settings.smtpUser;
    const info = await this.transportFactory(settings).sendMail({
      from,
      to: opportunity.recipientEmail,
      subject: opportunity.draftSubject,
      text: opportunity.draftBody,
      attachments: [{ filename: cv.originalName, path: cv.filePath }],
    });
    return { messageId: info.messageId };
  }
}

function assertSmtpSettings(settings: AppSettings): void {
  if (!settings.smtpHost || !settings.smtpUser || !settings.smtpPass) {
    throw new Error('SMTP ayarları eksik: sunucu, kullanıcı adı ve şifre gerekli.');
  }
}

function createNodemailerTransport(settings: AppSettings): MailTransport {
  return nodemailer.createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpPort === 465,
    auth: { user: settings.smtpUser, pass: settings.smtpPass },
  });
}
