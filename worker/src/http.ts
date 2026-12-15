import { extractBearerToken, verifyFirebaseIdToken } from './auth';
import type { Env } from './env';

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });

export const errorPayload = (message: string, code: string, status: number): Response =>
  json(
    {
      error: { message, type: code, code: status },
    },
    status,
  );

export const requireAuth = async (request: Request, env: Env) =>
  verifyFirebaseIdToken(env.FIREBASE_API_KEY, extractBearerToken(request));
