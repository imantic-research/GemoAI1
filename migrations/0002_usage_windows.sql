-- Gemo AI — D1 schema, migration 0002 (v2.9).
--
-- نافذة الاستخدام اليومية الجديدة (أمر المستخدم: «استعمال 5 ساعات يومي …
-- غيره تضهر بي ساعات 5 و تمشي و تنزل»): ثواني التوليد الفعلية لكل مستخدم
-- لكل يوم — عدّاد عرض فقط، لا يُفرض كحد على أحد (لا يوجد أي branch يرفض
-- الطلبات). جدول حصص الصور (images_daily) لم يعد له أي كود يقرأه — الجدول
-- نفسه لا يُحذف هنا (لا ضرر في بيانات تاريخية)، لكن لا شيء يعود يستخدمه.
--
-- Apply locally:  npm run db:migrate
-- Apply remotely: npm run db:migrate:remote

CREATE TABLE IF NOT EXISTS usage_windows (
  uid TEXT NOT NULL,
  day TEXT NOT NULL,
  active_seconds INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (uid, day)
);

CREATE INDEX IF NOT EXISTS idx_usage_windows_day ON usage_windows (day);
