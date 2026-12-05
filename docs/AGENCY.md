# الإيجنسي الافتراضية — دليل التشغيل (المرحلة 1 و 2)

المشروع ده نسخة من [Pixel Office](https://github.com/basriayaz/pixel-office) (رخصة MIT) متعدلة عشان تبقى أساس إيجنسي Double Business: الموظفين بيشتغلوا على Claude، ولو باقة Claude خلصت المهمة بتكمل على Codex، والمهام المتكررة بتشتغل في مواعيدها، وإنت بتتابع وتوافق من تيليجرام.

## 1. التسطيب

محتاج Node 20 أو أحدث.

```bash
cd ~/Documents/pixel-agency
npm ci
npm test
```

## 2. تسجيل الدخول (باقات بس، من غير API keys)

- **Claude:** سجل دخول بحساب Claude بتاعك: `claude auth login` (لو الأمر مش موجود، افتح المكتب وروح Settings → Models واعمل Sign in من هناك).
- **Codex:** `codex login` بحساب ChatGPT (لو `codex` مش متسطب: من Settings → Models اعمل Install وبعدين Sign in).

المكتب عمره ما بيقرا أو ينسخ بيانات الدخول دي؛ هو بيشغل Claude و Codex زي ما إنت بتشغلهم.

### شروط Codex (خطوة 0.4)

أحمد راجع شروط OpenAI يوم 5 ديسمبر 2026 وأكد إن تشغيل `codex exec` لوحده على باقة ChatGPT مسموح. عشان كده Codex هو البديل الافتراضي لما باقة Claude تخلص. لو الشروط اتغيرت، غيّر `fallbackModel` عند كل موظف لموديل Claude تاني (مثلاً `claude-opus-5`).

## 3. إزاي التحويل بين Claude و Codex بيشتغل

- كل موظف ليه `model` (الأساسي) و `fallbackModel` (البديل) في ملف `agent.md` بتاعه.
- لو مهمة وقفت لأن الباقة خلصت ("hit your limit")، المهمة بتكمل على البديل في جلسة جديدة فيها ملخص اللي اتعمل.
- لو الاتنين خلصوا، المهمة بتقف (blocked) ومعاها ميعاد رجوعها، وبتبدأ تاني لوحدها أول ما الباقة تتجدد. لو ميعاد التجديد مش معروف بتستنى 30 دقيقة.
- أقصى حاجة تحويلين للمهمة الواحدة، وبعدها بتستنى بدل ما تفضل رايحة جاية.
- لما المهمة تخلص، المهمة الجاية بتبدأ على الأساسي تاني.

## 4. الواجهة بالعربي

من قائمة اللغة في المكتب اختار "العربية"، أو:

```bash
curl -X PUT http://127.0.0.1:4747/api/locale -H 'content-type: application/json' -d '{"locale":"ar"}'
```

## 5. بوت تيليجرام

1. افتح [@BotFather](https://t.me/BotFather) في تيليجرام، ابعت `/newbot`، واختار اسم. هيديك **token**.
2. ابعت أي رسالة للبوت الجديد، وبعدين افتح في المتصفح `https://api.telegram.org/bot<TOKEN>/getUpdates` وخد رقم `chat.id` من الرد. ده **TELEGRAM_CHAT_ID**.
3. اعمل الملف `~/.pixel-agency.env` (وخليه ليك بس: `chmod 600 ~/.pixel-agency.env`):

```bash
TELEGRAM_BOT_TOKEN=123456:ABC...
TELEGRAM_CHAT_ID=123456789
REPORT_MORNING=09:00
REPORT_EVENING=21:00
# PO_URL=http://127.0.0.1:4747   (اختياري: لو غيرت البورت)
# PO_OFFICE=                      (اختياري: id المكتب؛ الافتراضي أول مكتب)
```

البوت بيرد على الشات ده بس؛ أي حد تاني بيتجاهله من غير رد.

اللي البوت بيعمله:
- تقرير الصبح (شغل كل موظف واستهلاك الباقات) وتقرير بالليل (اللي خلص، اللي مستني موافقتك، اللي واقف).
- لما مهمة توصل "مستنية موافقتك" بيبعتلك كارت فيه ✅ موافق / ❌ رفض / ✏️ رجعها بتعديل. لو اخترت "رجعها بتعديل" ابعت التعديل في رسالة بعدها.
- لما مهمة تقف بيبلغك.
- `/task <id الموظف> <العنوان>`: مهمة جديدة تبدأ على طول وتستنى موافقتك في الآخر.
- `/status`: تقرير دلوقتي.

## 6. يفضل شغال على الماك

```bash
scripts/install-launchd.sh
launchctl print gui/$(id -u)/com.doublebusiness.agency.office | grep state
```

ده بيشغل المكتب والبوت أول ما تفتح الماك، وبيرجعهم لو وقعوا. السجلات في `~/Library/Logs/pixel-agency/`. للإزالة: `scripts/install-launchd.sh --remove`.

بالليل (من 11 بالليل لـ 11 الصبح) المكتب بيمنع الماك ينام (`caffeinate`) عشان المهام الليلية تشتغل. تقدر تغير الفترة في `~/.pixel-office/config.json`:

```json
"awakeWindow": { "from": "23:00", "to": "11:00" }
```

ملحوظة: الغطا لو اتقفل الماك بينام برضه إلا لو متوصل بشاحن وشاشة.

## 7. المهام المتكررة

المواعيد بتوقيت الماك (القاهرة). الأشكال المسموحة:
- `daily HH:MM` كل يوم
- `weekdays HH:MM` من الأحد للخميس
- `weekly sat HH:MM` يوم معين (sat sun mon tue wed thu fri)

لو الماك كان نايم وقت الميعاد، المهمة بتشتغل مرة واحدة بس أول ما يصحى.

```bash
O=$(curl -s http://127.0.0.1:4747/api/offices | node -pe 'JSON.parse(require("fs").readFileSync(0))[0].id')
curl -X PUT http://127.0.0.1:4747/api/offices/$O/schedules -H 'content-type: application/json' -d '[
  {"id":"daily-summary","owner":"daily-summary","title":"ملخص اليوم","detail":"اكتب ملخص نشاط آخر 24 ساعة","when":"daily 08:30","review":false,"enabled":true}
]'
```

`PUT` بيستبدل القايمة كلها. أي مهمة بتطلع برا المكتب (نشر، رد على عميل، صرف على إعلانات) لازم تبقى `"review": true` عشان تستنى موافقتك.

## 8. الموظف التجريبي: الملخص اليومي

```bash
cp -R templates/agency/daily-summary ~/.pixel-office/employees/daily-summary
```

وبعدين اعمل الـ schedule اللي فوق (`daily 08:30`). الموظف ده بيقرا نشاط المكتب ويكتب ملاحظة بالعربي على اللوحة.

`fallbackModel` في ملفه مكتوب `gpt-5.6`: بعد `codex login` افتح Settings → Models وشوف أسماء موديلات Codex المتاحة في حسابك، ولو الاسم مختلف عدّله في `~/.pixel-office/employees/daily-summary/agent.md`.

## 9. قسم الموارد البشرية (HR)

موظف الـ HR بيتابع أرقام الفريق ويقترح: تعيين موظف جديد، أو تعديل تعليمات موظف، أو إنهاء خدمة موظف. هو بيقترح بس، وإنت اللي بتقرر.

### التسطيب

```bash
cp -R templates/agency/hr ~/.pixel-office/employees/hr
```

وبعدين أعد تشغيل المكتب. المكتب بيقبل موظف HR واحد بس (`hr: true` في ملفه)؛ لو عينت HR تاني من الإعدادات، الأول بيتشال منه الدور. موديله `claude-sonnet-5-5` ومن غير `fallbackModel`: لو باقة Claude خلصت بيكمل على أول موديل Codex متاح لوحده.

كل موظف ليه `department` (القسم). تقرير الصبح على تيليجرام بيقسّم الناس حسب القسم.

### المراجعة الأسبوعية

ضيف المهمة دي للـ schedules (مع اللي عندك، لأن `PUT` بيستبدل القايمة كلها):

```bash
O=$(curl -s http://127.0.0.1:4747/api/offices | python3 -c 'import sys,json; print(json.load(sys.stdin)[0]["id"])')
curl -X PUT http://127.0.0.1:4747/api/offices/$O/schedules -H 'content-type: application/json' -d '[
  {"id":"daily-summary","owner":"daily-summary","title":"ملخص اليوم","detail":"اكتب ملخص نشاط آخر 24 ساعة","when":"daily 08:30","review":false,"enabled":true},
  {"id":"hr-weekly","owner":"hr","title":"مراجعة أداء الفريق الأسبوعية","detail":"راجع team_stats لآخر 7 أيام واقترح اللي محتاج","when":"weekly sun 10:00","review":false,"enabled":true}
]'
```

وتقدر تطلب منه وظيفة في أي وقت من تيليجرام:

```
/task hr نحتاج كاتب محتوى عربي للسوشيال
```

### الاقتراح بيوصلك إزاي

1. الـ HR بيكتب الاقتراح (وظيفة، قسم، تعليمات كاملة، والسبب بالأرقام).
2. البوت بيبعتلك كارت فيه نوع الاقتراح، لمين، السبب، وأول 400 حرف من التعليمات، وزرارين: ✅ موافق و ❌ رفض.
3. **موافق**: المكتب بينفذه بنفسه. التعيين بيعمل موظف جديد بمكتب في الأوضة، بصلاحيات عادية (`default`) ومن غير أي integrations أو Chrome، ومش مدير ولا HR. التعديل بيغير تعليمات الموظف. إنهاء الخدمة بيأرشف ملفاته، ومهامه اللي مخلصتش بتقف بملاحظة إن صاحبها مشي عشان تديها لحد تاني.
4. **رفض**: مفيش حاجة بتتغير، والـ HR بيشوف إنه اترفض في `list_proposals`.
5. لو دوست على نفس الزرار تاني بعد ما اتقرر، مفيش حاجة بتحصل.

تقدر تشوف الاقتراحات من المتصفح كمان: `http://127.0.0.1:4747/api/offices/$O/hr/proposals?status=pending`.

### الحد الأقصى للفريق

الـ HR ميقدرش يقترح تعيين لو عدد الفريق (مع التعيينات اللي مستنية قرارك) وصل للحد، والحد بيتشيك تاني لحظة الموافقة. الافتراضي 12 موظف. تغيره في `~/.pixel-office/config.json`:

```json
{ "maxEmployees": 15 }
```

الحد ده على اقتراحات الـ HR بس؛ إنت تقدر تعين بنفسك من الواجهة في أي وقت.

## 10. النشر على فيسبوك وإنستجرام (تطبيق Meta)

المكتب بينشر البوستات اللي إنت موافق عليها على فيسبوك وإنستجرام بنفسه، عن طريق Meta Graph API. محتاج تعمل الخطوات دي مرة واحدة:

1. ادخل [developers.facebook.com](https://developers.facebook.com/apps) واعمل تطبيق جديد من نوع **Business**، واربطه بالـ Business Manager اللي فيه صفحة Double Business.
2. ضيف للتطبيق المنتجات دي: **Instagram Graph API** و **Facebook Login for Business**.
3. الصلاحيات المطلوبة: `pages_manage_posts`، `pages_read_engagement`، `instagram_basic`، `instagram_content_publish`، `business_management`.
4. من Business Settings → Users → **System Users**: اعمل System User، وإديله صلاحية على الصفحة وعلى حساب إنستجرام، وبعدين **Generate New Token** للتطبيق ده بالصلاحيات اللي فوق، واختار إن التوكن ميخلصش (Never).
5. هات الـ IDs:
   - `pageId`: من صفحة الفيسبوك → About → Page transparency، أو من Graph API Explorer: `GET /me/accounts`.
   - `igUserId`: `GET /<pageId>?fields=instagram_business_account` (حساب إنستجرام لازم يكون Business أو Creator ومربوط بالصفحة).
6. اعمل الملف `~/.pixel-office/meta.json`:

```json
{ "pageId": "123…", "igUserId": "178…", "pageToken": "EAAG…", "graphVersion": "v26.0" }
```

7. اقفل الملف عليك إنت بس:

```bash
chmod 600 ~/.pixel-office/meta.json
```

8. اتأكد إن كله تمام (بيطبع اسم الصفحة واسم حساب إنستجرام، ومبيطبعش التوكن أبدًا):

```bash
npm run build && npm run meta:check
```

التوكن ده بيفضل في الملف ده بس: مفيش موظف بيشوفه، ولا بيظهر في اللوج ولا في تيليجرام ولا على اللوحة. لو Meta رجعت رسالة خطأ فيها التوكن، المكتب بيشيله منها قبل ما يعرضها.
