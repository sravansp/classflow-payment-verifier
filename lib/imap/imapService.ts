/**
 * ClassFlow Payment Verifier — Per-Academy TLS IMAP Service
 * Adapted from UPILerify (MIT License, Copyright (c) 2026 Sri Harsha and UPIlerify Contributors)
 *
 * Vercel Serverless Compliant:
 *  - No in-memory processedUids Set; deduplication uses persistent `processed_emails`.
 *  - Bounded connection timeouts and strict DKIM/SPF/DMARC sender checks.
 */

import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { parseUPIEmail, type ParsedUPIAlert } from '../parser/multiBankParser';
import { validateEmailSource } from '../security/emailAuthValidator';
import type { StorageAdapter } from '../storage/storageAdapter';

export interface IMAPTestResult {
  success: boolean;
  message: string;
  mailboxCount?: number;
  error?: string;
}

export interface FetchedAcademyAlert {
  mailboxUid: string;
  messageId?: string;
  alert: ParsedUPIAlert;
}

function cleanAppPassword(pass: string): string {
  return (pass || '').replace(/\s+/g, '').trim();
}

function createImapClient(email: string, appPassword: string): ImapFlow {
  return new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    connectionTimeout: 10_000,
    greetingTimeout: 8_000,
    socketTimeout: 15_000,
    auth: {
      user: email.trim(),
      pass: cleanAppPassword(appPassword),
    },
    logger: false,
  });
}

class ImapService {
  public async testConnection(email: string, appPassword: string): Promise<IMAPTestResult> {
    if (!email || !appPassword) {
      return {
        success: false,
        message: 'Gmail address and 16-character App Password are required.',
      };
    }

    const client = createImapClient(email, appPassword);
    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');
      const status = client.mailbox;
      const count =
        status && typeof status === 'object' && 'exists' in status
          ? Number((status as any).exists)
          : 0;
      lock.release();
      await client.logout();

      return {
        success: true,
        message: 'Successfully connected to Gmail IMAP.',
        mailboxCount: count,
      };
    } catch (err: any) {
      let errorReason = err?.message || 'Could not authenticate';
      if (
        errorReason.includes('Invalid credentials') ||
        errorReason.includes('AUTHENTICATIONFAILED')
      ) {
        errorReason =
          'Invalid Gmail address or App Password. Ensure 2-Step Verification is enabled and a 16-character App Password is used.';
      }
      return {
        success: false,
        message: 'Failed to connect to Gmail IMAP.',
        error: errorReason,
      };
    }
  }

  public async fetchRecentAlertsForAcademy(params: {
    academyId: string;
    email: string;
    appPassword: string;
    storage: StorageAdapter;
    sinceMinutes?: number;
    maxMessages?: number;
  }): Promise<FetchedAcademyAlert[]> {
    const {
      academyId,
      email,
      appPassword,
      storage,
      sinceMinutes = 30,
      maxMessages = 25,
    } = params;

    const client = createImapClient(email, appPassword);
    const alerts: FetchedAcademyAlert[] = [];

    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX');

      try {
        const sinceDate = new Date(Date.now() - sinceMinutes * 60 * 1000);
        const messages = client.fetch(
          { or: [{ seen: false }, { since: sinceDate }] },
          { envelope: true, source: true, uid: true }
        );

        let inspected = 0;
        for await (const message of messages) {
          if (inspected >= maxMessages) break;

          const mailboxUid = String(message.uid);
          const alreadyProcessed = await storage.isEmailProcessed(academyId, mailboxUid);
          if (alreadyProcessed || !message.source) continue;

          inspected++;
          const parsedMail: any = await simpleParser(message.source);
          const subject = parsedMail?.subject || '';
          const body = `${parsedMail?.text || ''} ${parsedMail?.html || ''}`;
          const messageId = parsedMail?.messageId || message.envelope?.messageId || undefined;

          const isUpiCandidate =
            /upi|credited|received|payment|rrn|utr/i.test(subject) ||
            /upi|credited|received|payment|rrn|utr/i.test(body);

          if (!isUpiCandidate) {
            await storage.markEmailProcessed({
              academyId,
              mailboxUid,
              messageId,
              authPassed: false,
            });
            continue;
          }

          const senderRaw = parsedMail?.from || message.envelope?.from;
          const authResult = validateEmailSource(senderRaw, parsedMail?.headers);

          if (!authResult.valid) {
            await storage.markEmailProcessed({
              academyId,
              mailboxUid,
              messageId,
              bankDomain: authResult.senderDomain,
              authPassed: false,
            });
            continue;
          }

          const dateTimestamp = message.envelope?.date
            ? new Date(message.envelope.date).getTime()
            : Date.now();

          const parsedAlert = parseUPIEmail(subject, body, dateTimestamp, authResult.detectedBank);

          await storage.markEmailProcessed({
            academyId,
            mailboxUid,
            messageId,
            bankDomain: authResult.senderDomain,
            authPassed: true,
            parsedUtr: parsedAlert.utr || undefined,
          });

          if (parsedAlert.isValid) {
            alerts.push({ mailboxUid, messageId, alert: parsedAlert });
          }
        }
      } finally {
        lock.release();
      }

      await client.logout();
    } catch (err: any) {
      throw new Error(`IMAP fetch failed: ${err?.message || 'unknown error'}`);
    }

    return alerts;
  }
}

export const imapService = new ImapService();
