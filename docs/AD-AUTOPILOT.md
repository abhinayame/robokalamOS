# Ad Autopilot: Meta ads for weekend batches (Hanamkonda–Warangal)

**Where:** CRM → **Ad Autopilot** (`/ad-autopilot`).
**Who can do what:**
- Anyone with `crm:read` can view.
- `crm:manage` can write ads, approve them, pause campaigns and ask the AI agent.
- `org:manage` is needed for anything that spends money or changes Meta: setup, instant forms, creating ads in Meta, starting ads, and applying suggestions.

## What it does

1. **Audiences.** Three starter audiences of **parents** around Hanamkonda (5 km), Warangal (5 km) and Kazipet (3 km):
   - grades 3–5, parents aged 27–45;
   - grades 6–8, parents aged 30–50;
   - grades 9–12, parents aged 33–55.

   Meta does not allow targeting children, so the OS refuses any age under 21. The child's grade is asked on the instant form instead.

   Meta's Advantage+ audience is switched off so Meta keeps to these areas and ages. You can edit the pins, the radius, the ages and the optional interests (searched from Meta). **Check reach** shows Meta's own estimate.
2. **Weekend batches.** Only open batches that meet solely on Saturday and/or Sunday can be promoted. The OS reads their real details: course, grades, days, times, branch, fee plan and seats left.
3. **AI ads.** The AI writes English and Telugu variants using only those facts. Every ad, whether written by the AI or by the team, goes through a fact check:
   - every number must come from the facts;
   - any ₹ amount must be a real fee;
   - "free" is allowed only when a free demo class is open;
   - no guarantees, "best/No.1", invented discounts or urgency;
   - no lines about the reader's child, which Meta's personal-attributes policy forbids.

   Ads that fail are dropped, and the reason is shown.
4. **Approval, then Meta.**
   - A person approves each ad.
   - **Create instant form** makes a Meta form with name, phone, child's name, child's grade (limited to the audience's grades) and preferred centre. The existing Lead Ads connection then brings these leads into the CRM, with no duplicates.
   - **Create in Meta** makes the campaign, ad set and ads, all **PAUSED**.
   - **Start ads** spends money. It needs the daily budget typed back, and enough room left under the monthly cap.
5. **Autopilot (every 3 hours).** It syncs Meta's results per ad: spend, impressions, clicks and leads as Meta reports them. It also counts the OS's own leads, demos booked and enrolments for each ad. Both sets of numbers are shown, labelled separately. Then:
   - When the **monthly cap** is reached, every campaign is paused. This always happens.
   - When **every batch is full**, the campaign is paused.
   - An ad that has spent the "judge after" amount with **no leads**, or whose **cost per lead is above the cap**, is paused. The last running ad is never paused automatically; you get a suggestion to write new ads instead.
   - **Raising a budget:** if there were at least 5 leads in 3 days at no more than 60% of the cost-per-lead cap, it raises the budget by 20%. It never goes above the highest daily budget, or above a budget that would break the monthly cap. This is only a suggestion unless auto-scale is on.
6. **AI agent.** **Review my ads now** sends the real numbers to the AI and gets a short summary with up to 5 suggestions:
   - pause an ad;
   - change a budget (clipped to the limit);
   - write new ads;
   - keep as is.

   Made-up ids are dropped. An admin applies or dismisses each one.

## Setting it up

1. In Meta Business Settings, create a **system user** with access to the ad account and the Facebook Page. Generate a token with these permissions: `ads_management`, `ads_read`, `pages_manage_ads`, `pages_read_engagement`, `leads_retrieval`.
2. In Ad Autopilot → Setup, enter:
   - the ad account id, Page id and token (the token is stored encrypted and never shown again);
   - optionally, the Instagram account id;
   - the WhatsApp number, needed for chat ads;
   - your privacy policy address, needed for instant forms;
   - the money limits.
3. Make sure Lead Ads is on in Calls & Lead Ads → Meta Lead Ads, so form leads reach the CRM.
4. On the course, set the grades and a fee plan. On the batch, set the Sat/Sun days, times and capacity.

## Limits, stated honestly

- Built against Meta Marketing API v21 and tested against a local stand-in for Meta only. Create one small campaign and check it in Ads Manager before relying on it.
- Meta may reject an ad in its own review, or ask for business verification. Its errors are shown on the campaign as Meta sends them.
- The map pins are approximate centres. Check them on the map link before the first campaign.
- Meta reports spend with a delay of a few hours, so the monthly cap can be passed by up to one sync's worth of spend.
