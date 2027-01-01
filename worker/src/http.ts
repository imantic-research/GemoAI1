import { AuthError, extractBearerToken, guestUserFor, verifyFirebaseIdToken } from './auth';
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

/**
 * مصادقة بمستويين:
 *  - مع FIREBASE_API_KEY: التحقق الكامل من رمز Firebase (كما كان).
 *  - بلا مفتاح (وضع الضيف): هوية ضيف — v3.9: اعتماد جهاز موقّع عندما يُقدَّم
 *    (X-Gemo-Device)، وإلا هوية احتياطية من IP فقط. التطبيق يعمل كاملاً،
 *    والحد اليومي وعدادات D1 تنطبق على كل ضيف كما على أي مستخدم.
 * رمز مرفق بلا مفتاح مُعدّ لا يُرفض بوجه العميل — يُتابع كضيف.
 */
export const requireAuth = async (request: Request, env: Env) => {
  const apiKey = env.FIREBASE_API_KEY?.trim();
  if (!apiKey) {
    return guestUserFor(request, env);
  }
  return verifyFirebaseIdToken(apiKey, extractBearerToken(request));
};
