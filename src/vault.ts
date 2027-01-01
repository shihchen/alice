import type { KeyObject } from 'node:crypto';

export interface TokenSession {
  tokenUrl: string;
  clientId: string;
  refreshToken: string;
  accessToken?: string;
  lastProof?: string;
}

// Keys and tokens live in memory only: a saved value would land in the run log.
export const keys = new Map<string, { privateKey: KeyObject; jwk: Record<string, unknown> }>();
export const sessions = new Map<string, TokenSession>();

export interface ClientToken {
  token: string;
  type: string;
  // The server that gave the token; alice sends the token to no other.
  origin: string;
}

export const clientTokens = new Map<string, ClientToken>();
