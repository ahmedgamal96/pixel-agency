# الإيجنسي الافتراضية — دليل التشغيل (المرحلة 1)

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
