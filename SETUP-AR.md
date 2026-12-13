# لحظة | المرحلة ١: الداتابيز والعزل

> **تنبيه:** نسخة المرحلة ١ الأولى كان فيها `package.json` بايظ (غلطة مني). النسخة دي متصلّحة.

## فيها إيه
- `db/migrations/`: ٤ ملفات بتعمل كل الجداول، والعزل، والصلاحيات.
- `scripts/migrate.mjs`: بيطبّق الملفات بالترتيب، وبيرفض لو ملف قديم اتعدّل.
- `tests/isolation.test.mjs`: ٢٦ اختبار للعزل بين المطاعم.
- `tests/loyalty.test.mjs`: ١٣ اختبار لقاعدة الولاء (زيارة واحدة في يوم العمل).
- `tests/api.test.mjs`: ٢٧ اختبار للـ API.
- `lib/` و `api/`: الـ API نفسه. الشرح في `API-AR.md`.

## التشغيل على lahza-staging (من الكمبيوتر، PowerShell)

1. فك الملفات في فولدر، وافتحه في الترمينال:
   `npm install`
2. انسخ `.env.example` لـ `.env`:
   `copy .env.example .env`
3. من Supabase (مشروع staging): زرار **Connect** ← **Session pooler** ← انسخ الرابط.
   حطه في `ADMIN_DATABASE_URL` واكتب باسورد الداتابيز مكان `[YOUR-PASSWORD]`.
4. طبّق الجداول:
   `npm run migrate`
5. اعمل باسوردين عشوائيين (مرة لكل رول):
   `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`
6. في Supabase ← **SQL Editor** شغّل (بالباسوردين اللي طلعوا):
   ```sql
   ALTER ROLE lahza_app      WITH LOGIN PASSWORD 'الباسورد_الأول';
   ALTER ROLE lahza_platform WITH LOGIN PASSWORD 'الباسورد_التاني';
   ```
7. في `.env` املا `APP_DATABASE_URL` و `PLATFORM_DATABASE_URL`: نفس رابط الخطوة ٣
   بس اليوزر يبقى `lahza_app.PROJECT_REF` و `lahza_platform.PROJECT_REF` بالباسورد بتاع كل واحد.
8. شغّل الاختبارات:
   `npm test`
   قبلها حط `SESSION_SECRET` في `.env` (الطريقة مكتوبة جوه `.env.example`).
   المفروض تطلع: `# pass 66` و `# fail 0`.
9. (اختياري) مطعمين تجريبيين تجرب عليهم بإيدك:
   `npm run seed`
   بيطبع اللوجن والـ PINs وروابط الترابيزات. وبعدها `npm run dev` وافتح `http://localhost:3000/api/t/<توكن>`.

ابعت ناتج الخطوتين ٤ و ٨ **زي ما طالع في الترمينال بالظبط** (copy-paste أو screenshot). **من غير أي باسورد أو رابط فيه باسورد.**

## قواعد
- أي تغيير في الداتابيز = ملف migration جديد بالرقم اللي بعده. مفيش تعديل لملف اتطبق.
- مفيش تعديل يدوي على الجداول من لوحة Supabase.
- الاختبارات بتعمل مطاعم تجريبية وبتمسحها بعد ما تخلص.

## الصفحات
- منيو العميل: `/t/<توكن الترابيزة>`
- الموظفين (دخول + كاشير + عرض الطلبات للمطبخ): `/s/<slug المطعم>`
  (مع `npm run dev`: `http://localhost:3000/s/<slug>`، واللوجن والـ PINs بيطلعوا من `npm run seed`)
