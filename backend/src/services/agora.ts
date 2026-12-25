import agora from "agora-token";

export interface CallTokens {
  issue(channel: string, uid: number, ttlSeconds: number): string;
}

export class AgoraTokens implements CallTokens {
  constructor(
    private readonly appId: string,
    private readonly appCertificate: string,
  ) {}

  issue(channel: string, uid: number, ttlSeconds: number): string {
    return agora.RtcTokenBuilder.buildTokenWithUid(
      this.appId,
      this.appCertificate,
      channel,
      uid,
      agora.RtcRole.PUBLISHER,
      ttlSeconds,
      ttlSeconds,
    );
  }
}
