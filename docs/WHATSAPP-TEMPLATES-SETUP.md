# Creating WhatsApp templates from Robokalam OS

You write the template in **WhatsApp Engage → Templates → ＋ New template**. Robokalam OS sends it to Meta through Meta's official WhatsApp Business Management API. Meta reviews it and sends its decision back, and the result appears in the list on its own. You don't need to open Meta's WhatsApp Manager to create templates any more.

## What happens after you press "Submit to Meta"

1. The template goes straight to Meta and shows **Pending**.
   - It also appears in Meta's WhatsApp Manager, because it is the same WhatsApp Business Account.
   - If you also use AiSensy on the same account, it appears there too.
2. **Meta reviews it.** Nobody can approve a template on Meta's behalf. Approval is automatic on Meta's side, usually within minutes and at most 24 hours. Templates that follow Meta's rules are usually approved in minutes.
3. **The decision comes back by itself.**
   - Meta's webhook updates the status at once: Approved, Rejected (with Meta's reason), Paused or Disabled.
   - As a backup, the server re-checks templates still in review about every 10–15 minutes, and checks all templates every 6 hours. This also brings in templates made directly in WhatsApp Manager.
   - The page refreshes itself while something is in review.
   - The person who submitted it, and the Engage managers, get a notification.
4. **An approved template can be used straight away** in campaigns, workflows, bots and the inbox. If Meta later pauses it (low quality) or moves it to another category, that is shown too.

## Ready-made examples

The form has a **Start from an example** list with 19 templates written for a robotics academy and checked against Meta's wording rules. Picking one fills in every field; edit anything, then press **Submit to Meta**.

| Updates and reminders (Utility) | Offers and news (Marketing, needs opt-in) |
|---|---|
| Demo class confirmed (English, Telugu, Hindi)<br>Demo class reminder<br>After the demo class<br>Welcome after enrolment<br>Class time changed<br>Class cancelled<br>Missed a class<br>Progress report ready<br>Certificate ready<br>Parent–trainer meeting<br>Fee due reminder<br>Payment received | Summer camp announcement (with a poster photo)<br>New batch starting<br>Next level / renewal<br>Refer a friend<br>Weekend workshop |

- The `{{1}}`, `{{2}}` values (names, dates, amounts) are filled in from real records when you send. The sample values are only for Meta's review.
- Marketing examples end with "Reply STOP to stop these messages" and a **Stop** button. Robokalam OS records a STOP reply as an opt-out.
- Telugu and Hindi versions share the English template's name. That is how Meta groups translations, and each language is approved on its own.
- Submit the Utility ones first. They are approved fastest and cover the daily messages.

## What the form asks for (Meta's requirements)

| Field | Meta's rule |
|---|---|
| Name | Lowercase letters, digits and `_` only, e.g. `fee_reminder`. It can't be changed later. |
| Category | **Utility**: about something the person already asked for or bought (fees, class changes, demo confirmations).<br>**Marketing**: offers, news, camps. It costs more and needs the person's opt-in. |
| Language | One template per language. Make the Telugu or Hindi version as its own template with the same name. |
| Header (optional) | Text (up to 60 characters), or a photo, video or PDF. For media, upload a **sample** file for Meta's review; you choose the real file when sending. |
| Message | Up to 1,024 characters. Use `{{1}}`, `{{2}}` … for values filled in at sending time. |
| Sample values | One for each `{{n}}`. Meta rejects templates without realistic samples. |
| Footer (optional) | Up to 60 characters. |
| Buttons (optional) | Quick reply, website link or call button. |

**Codes (OTP) templates** use a fixed text set by Meta. Make them in WhatsApp Manager; they appear here after the next sync.

**Tips to get approved quickly:**
- Don't start or end the message with a `{{n}}`.
- Don't put two variables next to each other.
- Use real-looking sample values.
- Don't ask for card numbers or passwords.
- Keep Utility templates free of offers. Meta moves those to Marketing.

## One-time setup in Meta (about 20 minutes)

You need this once per WhatsApp number. It gives Robokalam OS permission to create templates and to receive Meta's decisions.

### 1. Make sure the WhatsApp Business Account is yours
- Open **business.facebook.com → Settings → Accounts → WhatsApp accounts**. Your WhatsApp Business Account should be listed there.
- If your number was set up through **AiSensy**, check with AiSensy that the WhatsApp Business Account is in **your own** business portfolio. If it is only inside AiSensy's portfolio, Meta won't let your own app manage its templates; ask AiSensy to share it with your portfolio.
- Templates created here and in AiSensy are the same templates, because they share one account.

### 2. Create a Meta app (if you don't have one)
1. Go to **developers.facebook.com → My Apps → Create app**.
2. Choose type **Business** and link it to your business portfolio.
3. Add the **WhatsApp** product.
4. Note the **App ID** and the **App secret** (App settings → Basic).
5. Fill in a privacy policy URL and switch the app to **Live**, so Meta sends real webhooks.

### 3. Create a permanent access token (system user)
1. Go to **business.facebook.com → Settings → Users → System users → Add**. Choose role **Admin**.
2. **Assign assets**:
   - your app (full control);
   - your WhatsApp Business Account (full control).
3. **Generate new token**:
   - pick the app;
   - choose expiry **Never**;
   - tick `whatsapp_business_management` (templates) and `whatsapp_business_messaging` (sending).
4. Copy the token. You will paste it into Robokalam OS only, never anywhere else.

### 4. Find the two ids
In the app, open **WhatsApp → API Setup**. You'll find them there, and in WhatsApp Manager:
- **Phone number ID**;
- **WhatsApp Business Account ID**.

### 5. Connect the number in Robokalam OS
1. Open **WhatsApp Engage → Numbers → Connect a number**.
2. Choose provider **Meta**, then enter:
   - a label (e.g. *Admissions*);
   - the WhatsApp Business Account ID;
   - the Phone number ID;
   - the token;
   - the **App secret**, because you use your own app.
3. Press save. Robokalam OS checks the number with Meta and shows its name, quality and limit.

### 6. Turn on Meta's webhook (so decisions arrive instantly)
1. In **WhatsApp Engage → Numbers**, open the number and copy its **webhook URL** and **verify token**.
2. In your Meta app, open **WhatsApp → Configuration → Webhook → Edit** and paste them. Meta checks them straight away.
3. Under **Webhook fields**, subscribe to:
   - `messages`: incoming chats and delivery ticks;
   - `message_template_status_update`: approvals and rejections;
   - `template_category_update`: category changes;
   - `phone_number_quality_update`: your number's limit.

### 7. One server setting, for photo, video and PDF headers
- In Hostinger → your Node app → Environment variables, set `META_APP_ID` to the App ID from step 2, then restart the app.
- Meta takes the sample file through the app, so headers that need a file require this setting. Text-only templates work without it.

## Checking it works
1. Templates → **⟳ Sync from Meta**. Your existing templates appear with their status.
2. **＋ New template**: make a small Utility template and submit it. It shows **Pending**.
3. When Meta approves it, the row turns **Approved** by itself and you get a notification.
4. Press **Send test** to send it to your own phone.

If a template stays *Pending* for more than a day, check the webhook fields in step 6. Either way, the background check updates it within about 15 minutes of Meta's decision.
