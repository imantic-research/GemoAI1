#!/usr/bin/env bash
# Gemo v1.47.0 — نشر على Cloudflare Workers (أمر المستخدم «اعمل ديبلوي علي كلاود فلير»)
#
# المتطلبات: تسجيل دخول Cloudflare مرة واحدة (بيئة المستخدم):
#   npx wrangler login
# أو بمفتاح API:
#   export CLOUDFLARE_API_TOKEN=<token-account-scoped-to-workers>
#
# الأسرار (مرة واحدة، لا تُكتب في الكود أبدًا):
#   npx wrangler secret put MIMO_API_KEY      # مفتاح token-plan-sgp.xiaomimimo.com/v1
#   npx wrangler secret put COMPOSIO_API_KEY  # اختياري: تكاملات Composio
#
# النشر الفعلي (من جذر المشروع):
set -euo pipefail
cd "$(dirname "$0")/.."
echo "==> التحقق من الهوية"
npx wrangler whoami
echo "==> نشر gemo-ai (dist + Worker)"
npx wrangler deploy
echo "==> الرابط: https://gemo-ai.imanticresearch.workers.dev"
