# لحظة | الرفع على Vercel (حساب staging بس)

> الإنتاج له ريبو وحساب لوحده، وهنرفعه بإيدك إنت بعد ما staging يثبت.

1. ارفع فولدر `lahza` على ريبو GitHub بتاع staging (Private).
2. في Vercel (حساب staging): **Add New → Project** ← اختار الريبو. **Framework Preset: Other**. مفيش Build Command.
3. **Environment Variables** (للـ Production وللـ Preview):
   - `LAHZA_ENV` = `staging`
   - `SESSION_SECRET` = مفتاح ٣٢ بايت جديد (متنسخش اللي على جهازك)
   - `APP_DATABASE_URL` = رابط **Transaction pooler** من Supabase (بورت `6543`، مش `5432`)، واليوزر `lahza_app.PROJECT_REF` وباسورده.
   - **متحطش** `ADMIN_DATABASE_URL` ولا `PLATFORM_DATABASE_URL` على Vercel. دول لجهازك بس.
4. دوس **Deploy**. المنطقة متظبطة على فرانكفورت (`fra1`) في `vercel.json`.
5. جرّب: `https://<مشروعك>.vercel.app/t/<توكن>` و `https://<مشروعك>.vercel.app/s/<slug>`
   (التوكنات واللوجن من `npm run seed` على جهازك).

لو أي صفحة طلعت 404 أو الـ API رجّع خطأ، ابعتلي الخطأ كامل من Vercel → Deployments → Functions logs.
