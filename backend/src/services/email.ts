import { Resend } from "resend";

export interface Email {
  to: string;
  subject: string;
  html: string;
}

export interface EmailSender {
  send(email: Email): Promise<void>;
}

export class ResendEmail implements EmailSender {
  private readonly resend: Resend;

  constructor(apiKey: string) {
    this.resend = new Resend(apiKey);
  }

  async send(email: Email): Promise<void> {
    // Resend reports failures in the result instead of throwing.
    const { error } = await this.resend.emails.send({
      from: "WSCU Signups <wscu@flexbone.ai>",
      ...email,
    });
    if (error) throw new Error(`Resend refused the email: ${error.name}`);
  }
}

/** Used when no Resend key is set. */
export class NoEmail implements EmailSender {
  async send(): Promise<void> {}
}
