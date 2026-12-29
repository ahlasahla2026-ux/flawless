# flawless

A family app for our activities. Everything in it is an **activity** with a type:

- a **trip** (🧳): where to, a countdown, a **map** of the plan, and a day-by-day plan with times and places.
  The map (`tripmap.js`, [Leaflet](https://leafletjs.com) with [OpenStreetMap](https://www.openstreetmap.org/copyright)
  data, free and with no key) has English labels where OpenStreetMap has an English name: its base map is drawn
  from [VersaTiles](https://versatiles.org) vector tiles by [MapLibre](https://maplibre.org) (`vendor/maplibre`),
  with `mapstyle.js` putting each label's English name first. A phone that can't draw it (no WebGL) gets
  OpenStreetMap's own picture tiles, labelled in the local language. It shows each plan item as a numbered pin in its day's colour, with a chip per day and a
  dashed line through each day's stops; a pin opens the item and a directions link. Each item's spot is looked up
  once, when the admin saves its place, with OpenStreetMap's free [Nominatim](https://operations.osmfoundation.org/policies/nominatim/)
  search (one request a second at most, answers kept, no search-as-you-type), and kept on the item
  (`trip_plan.lat`, `lng`, `geo_label`, [`0023_trip_plan_places.sql`](supabase/migrations/0023_trip_plan_places.sql));
  coordinates or a Google Maps link typed as the place need no lookup, and the admin can put a pin by hand.
  Changing a place clears its old spot. Map tiles are never saved for offline use (OpenStreetMap's tile policy),
  so the map needs a connection; the list works offline as before. Leaflet is kept in `vendor/leaflet` (BSD-2-Clause);
- a **learning path** (📚): a subject and, for the 9th-grade Math path, lessons, practice and a test plan;
- a **tournament** (🏸): one draw's rounds and matches with game scores and live state, following one player.
  The page reads the matches again every 30 seconds; the admin taps a match to record its score, and the
  database moves the winner and loser on to their next matches (`supabase/migrations/0010_tournaments.sql`, `tournament.js`).

A new kind of activity later (say, a chore list) is one more type, not a new set of tables and menus.

This version is a static page with sign-in through [Supabase Auth](https://supabase.com/docs/guides/auth):
**Continue with Google**, or a sign-in link sent by email. There is still no build step.

After signing in:

- **The admin** (`ahlasahla2026@gmail.com`) gets a dashboard that works on a phone, with four tabs:
  **Requests** (approve people who asked to join, picking their activities as you approve, or decline them),
  **People** (tap someone to tick their activities), **Activities** (add one of any type; tap one to open it,
  set a learning path's test, or choose who's on it) and **School**. On a trip the admin adds and changes the plan.
- **School** is the parents' view: one "How Yoav is doing in school" dashboard per child, over every learning
  path the child is on (Math now, Geography or others later). Per subject: time spent this week and each of the
  last 7 days, exercises solved and how many were right, readiness and days to the next test, the plan days that
  were missed (and why), and the weakest lessons (`supabase/migrations/0011_school_dashboard.sql`, `school.js`).
  Time counts only while a learning screen is open, on screen and in use (`timer.js`), from the day 0011 ran.
- **History: Nazi Germany 1933–1938** is a second learning path, for the exam on 23.12.2026 (the book
  "מסעות בזמן – משלום למלחמה ולשואה", pages 95–170). 4 units, 32 topics, each with study notes, 8 quick questions
  and written questions (explain, describe, and the book's own source questions on its passages and graph), typed
  and checked by AI with a history teacher's rubric. The plan: units 1–2 on Saturday 19.12, unit 3 on Sunday,
  unit 4 on Monday, a simulation and a written question on Tuesday. The first version was written from general
  historical knowledge after the exam's page list; every unit was then rewritten from the book's own text:
  unit 1 (pp 95–100) in [`0017_history_unit1_book.sql`](supabase/migrations/0017_history_unit1_book.sql),
  units 2–3 (pp 114–119, 125–136) in [`0018_history_units23_book.sql`](supabase/migrations/0018_history_units23_book.sql),
  and unit 4 (pp 157–170) in [`0019_history_unit4_book.sql`](supabase/migrations/0019_history_unit4_book.sql).
  Each written question has a coach: its command verbs marked, the question broken into numbered tasks with an
  opening sentence for each, source lines to mark and quote, and an answer outline on request. The AI check
  ticks each task, says what is missing, and gives one or two improvements.
- **היום שלי (My day)**: someone on a learning path lands on one Hebrew screen with everything left for today, from
  every activity that has something to do: per path, today's step (rounds, a practice test or a simulation, the
  written question) and the gaps (plan days not finished, a written answer below 100 to improve, mistakes waiting
  for review), with the days to the test; plus a trip or tournament that is on today. Paths with the nearest test
  come first, then the ones furthest behind. One tap opens the path right at that step. It reads the same
  `learn_test_card` and `learn_map` as the path's own screens, so a new learning path shows up by itself
  (`today.js`). An admin who is on activities of their own gets it as a **My day** tab.
- **Roles**: each person on an activity has a role there, picked by the admin when they add them (approve sheet,
  People, Activities). A learning path has **student** (practises, and gets its items on היום שלי) and **parent**
  (sees how the students on that path are doing, not their own practice). Someone who is a parent on any path gets
  a **Parent** tab beside **Home**: under each student's name, one card per activity they follow,
  each with three numbers (readiness, effort and minutes a day, averaged over finished days only) and the test date; tapping a card opens its full
  progress card. Effort (0–100) is the share of the plan's daily steps done on the plan days before today: a
  finished day counts in full, a missed one half for its practice (rounds answered out of those asked, or the test
  handed in) and half for its written question.
  A trip has **traveller** (the default: sees the trip, its files and tickets, offline too, and uses the Live
  translator, read only) and **planner** (also changes the trip: its details, plan and map pins, files, its email
  address, and asks about it in the chat; [`0029_trip_roles.sql`](supabase/migrations/0029_trip_roles.sql)).
  A tournament has follower. A new role is one more entry in `activity_roles()`
  ([`0020_activity_roles.sql`](supabase/migrations/0020_activity_roles.sql)) and in `activities.js`.
- **Literature: Antigone, scenes 2–3** is a third learning path, for the quiz on 22.12.2026. 3 lessons (terms
  of tragedy, scene 2, scene 3), 12 topics with study notes (summary, terms, characters, key lines in free
  translation), 94 quick questions (including who-said-what and order of events) and 18 written questions with
  the same coach as History, checked by AI with a literature teacher's rubric. It follows the division of a study
  summary (prologue, then scenes); lines are paraphrases, not quotes from the class's translation. The plan:
  terms on Saturday 19.12 (one round), scene 2 on Sunday, scene 3 on Monday; the practice-test buttons are there
  any day.
- **תנ״ך MASTER – מלכים ב׳** is a learning path for the Bible exam on 30.12.2026: 2 Kings 17–18 and 19:35–37. 11 lessons,
  25 topics, 227 quick questions and 23 written questions with the same coach as History, checked by AI with a Bible
  teacher's rubric. Word meanings come first (4 lessons), then the class summary (3 lessons, 7 topics). The test and
  tonight's plan (10 rounds, a written question and a short test) use only these. The other 4 lessons, which cover the
  40 exam topics in more depth, are hidden until the test date (`skip_skills`). A topic's notes also open its verses,
  with vowels and a plain explanation of each (`kings2-verses.js`). The text follows Hebrew Wikisource (Miqra according
  to the Masorah, CC BY-SA 4.0); Sargon's inscription is a free, shortened paraphrase.
- **Data science: academy prep** prepares a 9th grader for the Ministry of Education's "Academy in High School"
  track in data science (Sapir College's Introduction to Data Science, Statistics and Data Visualization). 4 lessons
  (descriptive statistics, graphs and conclusions, English for data, interview practice), 13 topics with study
  notes, 80 quick questions and 12 written questions with the coach, checked by AI with a data-science teacher's
  rubric (bank subject `data`: calculations, English source passages answered in Hebrew, interview answers judged
  on structure, not on personal facts). A light plan: two study days a week from 30.12.2026 (one round and a
  written question), rest days in between (`{"kind": "rest"}`, 0045), and a self-check on 14.2.2027.
- **Everyone else** first sees a **Join flawless** screen. Their request shows up in the admin's
  Requests tab. Once approved, they see the activities they're on, and nothing else.

## How it fits together

- `index.html` is the page and `styles.css` its look.
- `app.js` does the sign-in with `supabase-js`, loaded from a CDN, then picks the screen:
  `admin.js` (the dashboard) or `member.js` (join request, waiting, or your activities).
  `ui.js` has small shared helpers.
- `translator.js` is the trip's Live translator (see Live translator below); `translator-core.js` holds its
  parts that run without a page (tested), `translator-worklet.js` takes the microphone's sound.
- `places.js` finds a plan item's spot and orders the map's pins (tested with `node --test tests/*.test.mjs`);
  `tripmap.js` draws the map.
- `activities.js` lists the activity types: each type's icon, its fields in the "new activity" form, its one-line
  summary and the screen it opens. `trip.js` is the trip screen; `learn.js` is the learning path screen.
- `supabase/migrations/0009_activities.sql` holds what all activities share (`activities`, `activity_members`)
  and each type's own part (`trip_details`, `trip_plan`, `learning_path_details`).
- `supabase/migrations/0001_members_trips_learning_paths.sql` creates the tables and the access rules.
  **Who may see or change what is enforced there, by Supabase row level security**, not by the page,
  because the anon key is public.
- `learn.js` is a learning path you practise, the [mathly](https://github.com/wzender/mathly) way: a map of
  lessons and skills, practice from easy to hard, a crown after 3 right answers in a row, and the
  review list (חזרה). `math.js`, `math-tex.js` and `figures.js` are copied from mathly to draw its math and
  drawings. The questions and their right answers stay in the database (`supabase/migrations/0004_…`):
  the page only ever learns "right" or "wrong" and, when wrong, the mistake and a tip.
- `board.js` puts mathly's sketch board on a Math question (practice, the review list, practice tests and
  simulations): beside the question on a desktop screen with a mouse or a pen, full screen on a phone or a tablet.
  The board is mathly's own (`math-board.js`, `board-math.js`, `board.css`, and MathLive in `vendor/mathlive`, MIT),
  copied with small changes noted at the top of each file. On a desktop screen the board starts on. On a Math
  written question its send button hands the board in as the answer's picture, checked like a photo; otherwise
  nothing drawn on it is sent anywhere. `tests/board-preview.html` shows these screens with sample questions and
  no sign-in, to check the layout at a real desktop width.
- `phone.js` takes the photo of a written answer on the phone: the computer shows a 4-digit code, the phone (signed in
  to the same account) shows the same code and a camera button, and the photo goes straight to the AI check.
- `testplan.js` gets a learner ready for a test, the mathly way: the admin sets the test date and its lessons,
  and the path's map shows the readiness number, the days left and today's step. The plan mixes practice tests
  and timed simulations on set days with daily practice (rounds of 10 answers) and one written question a day,
  photographed and checked by AI in the `check-written` Supabase Edge Function (`supabase/functions/check-written`).
- `api/config.js` is a tiny Vercel function that gives the page the Supabase URL and public anon key
  from Vercel environment variables, so no keys live in this repository.
- `.env.example` lists the two variables.

## Setup (one time)

You need the address your site is served at. Below it's written as `https://YOUR-SITE.vercel.app`;
use your real Vercel address (or your own domain).

### 1. Create the Supabase project

1. Sign in at [supabase.com](https://supabase.com) and create a new project (the free plan is enough).
2. When it's ready, open **Project Settings > API** and note:
   - **Project URL**, like `https://abcdefgh.supabase.co` (the `abcdefgh` part is your *project ref*)
   - **anon public** key

   Don't use the `service_role` key anywhere in this app.

### 2. Tell Supabase where your site is

In **Authentication > URL Configuration**:

- **Site URL:** `https://YOUR-SITE.vercel.app`
- **Redirect URLs**, add:
  - `https://YOUR-SITE.vercel.app/**`
  - `http://localhost:3000/**` (only if you test locally with `vercel dev`)
  - optionally your Vercel preview addresses, like `https://*-YOUR-VERCEL-TEAM.vercel.app/**`

### 3. Create the Google sign-in client

In the [Google Cloud Console](https://console.cloud.google.com):

1. Create a project (or pick one), then open **APIs & Services > OAuth consent screen**
   (newer consoles call it **Google Auth Platform > Branding / Audience**).
   Choose **External**, fill in the app name and your email.
   While the app is in **Testing**, only people you add under **Test users** can sign in,
   so add your family's Google addresses there, or publish the app.
2. Open **Credentials > Create credentials > OAuth client ID**, type **Web application**.
   - **Authorized JavaScript origins:** `https://YOUR-SITE.vercel.app`
   - **Authorized redirect URIs:** `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback`
     (Supabase shows this exact address on its Google provider page.)
3. Copy the **Client ID** and **Client secret**.

### 4. Turn on the providers in Supabase

In **Authentication > Sign In / Providers**:

- **Google:** turn it on and paste the Client ID and Client secret from step 3. Save.
- **Email:** it's on by default. Keep it on. The page sends a sign-in link (no password).

Supabase's built-in email sender is only meant for testing: it sends very few emails an hour and may
only deliver to your own Supabase team's addresses. For family members to get sign-in links reliably,
set up your own sender under **Authentication > Emails > SMTP Settings** (for example with Resend,
Postmark or your mail provider). Google sign-in doesn't need this.

**For the installed app on iPhone**, also add the code to the sign-in email. On an iPhone the email's link
always opens in Safari, which keeps its own sign-in apart from the home-screen app, so the app asks for the
code from the email instead. In **Authentication > Emails > Templates > Magic Link**, add a line such as:

```html
<p>Or type this code in the flawless app: <strong>{{ .Token }}</strong></p>
```

On Android the link works as it is: Chrome and the installed app share the sign-in.

### 5. Add the keys to Vercel

In Vercel, open the project, then **Settings > Environment Variables**, and add for
Production (and Preview if you want):

| Name | Value |
| --- | --- |
| `SUPABASE_URL` | the Project URL from step 1 |
| `SUPABASE_ANON_KEY` | the anon public key from step 1 |

Then redeploy (Deployments > ... > Redeploy) so the function picks them up.

### 6. Create the tables and access rules

1. In Supabase, open **SQL Editor > New query**.
2. Open [`supabase/migrations/0001_members_trips_learning_paths.sql`](supabase/migrations/0001_members_trips_learning_paths.sql)
   here on GitHub, copy all of it, paste it into the editor and press **Run**.
   You should see "Success. No rows returned". Running it again later is harmless.
3. Do the same with [`supabase/migrations/0002_fix_admin_check.sql`](supabase/migrations/0002_fix_admin_check.sql).
   Its result shows one row: `ahlasahla2026@gmail.com`, the only admin.
4. Do the same with [`supabase/migrations/0003_remove_member.sql`](supabase/migrations/0003_remove_member.sql),
   which lets the admin remove people (People tab, tap someone, **Remove from flawless**).
5. For learning paths you practise, run [`0004_learning_path_practice.sql`](supabase/migrations/0004_learning_path_practice.sql),
   then the question bank: `0005_math_bank_data_1.sql` and `0005_math_bank_data_2.sql`
   (mathly's 9th-grade algebra bank, made by `supabase/tools/math_bank_sql.py`).
   For the test plan, run [`0006_test_plan.sql`](supabase/migrations/0006_test_plan.sql) and
   `0007_written_questions_data.sql`, and deploy `supabase/functions/check-written` (already done in the flawless project).

   **Checking written answers needs an AI key.** In Supabase, open **Edge Functions > Secrets** and add
   `ANTHROPIC_API_KEY` with a key from the Claude Console (console.anthropic.com). Each check is billed to that key.
   Optional: `CHECK_MODEL` picks the model (by default `claude-sonnet-5-5`). Without the key, everything else works
   and the written question says the check isn't connected yet.
6. Run [`0008_phone_photo.sql`](supabase/migrations/0008_phone_photo.sql), then
   [`0009_activities.sql`](supabase/migrations/0009_activities.sql), which turns trips and learning paths into
   activities (keeping their ids, so the Math path keeps its test). To give a new learning path the Math bank:

   ```sql
   update public.learning_path_details set bank = 'math_algebra9'
   where activity_id = (select id from public.activities where type = 'learning_path' and name = 'Math: 9th grade');
   ```

   (In the flawless project this is already done.)

   Then [`0010_tournaments.sql`](supabase/migrations/0010_tournaments.sql) and
   [`0011_school_dashboard.sql`](supabase/migrations/0011_school_dashboard.sql) (time spent, and the School tab).
   For the History path: [`0013_written_topics_and_day_plan.sql`](supabase/migrations/0013_written_topics_and_day_plan.sql)
   (topic notes, written questions per topic with typed answers, plans that name each day's lessons) and
   [`0014_history_bank_data.sql`](supabase/migrations/0014_history_bank_data.sql) (made by
   `supabase/tools/history_bank_sql.py` from `supabase/content/history_nazi_germany.json`), then
   [`0015_history_coach.sql`](supabase/migrations/0015_history_coach.sql) and
   [`0016_history_coach_data.sql`](supabase/migrations/0016_history_coach_data.sql) (the answer coach, made by
   `supabase/tools/history_coach_sql.py` from `supabase/content/history_coach.json`).
   Then [`0020_activity_roles.sql`](supabase/migrations/0020_activity_roles.sql) (a role for each person on an activity).
   For the Literature path: [`0021_literature_antigone.sql`](supabase/migrations/0021_literature_antigone.sql)
   (made by `supabase/tools/literature_bank_sql.py` from `supabase/content/literature_antigone.json`; needs
   0013 and 0015, adds no tables), and deploy `check-written` again for the literature rubric.
   For the data-science prep path: [`0045_plan_rest_days.sql`](supabase/migrations/0045_plan_rest_days.sql)
   (rest days in a day plan) and [`0046_data_prep.sql`](supabase/migrations/0046_data_prep.sql) (made by
   `supabase/tools/data_prep_sql.py` from `supabase/content/data_prep.json`), and deploy `check-written` again
   for the data-science rubric.
   For the Bible path: [`0059_bible_kings2.sql`](supabase/migrations/0059_bible_kings2.sql) (made by
   `supabase/tools/bible_kings2_sql.py` from `supabase/content/bible_kings2.txt` and `bible_kings2_verses.txt`),
   and deploy `check-written` again for the Bible rubric.
   For reminders: [`0022_reminders.sql`](supabase/migrations/0022_reminders.sql), then deploy the edge function
   `send-reminders` with JWT verification off (`supabase functions deploy send-reminders --no-verify-jwt`); the
   workflow `.github/workflows/reminders.yml` calls it (see Reminders below).
   For the parents' morning snapshot: [`0035_parent_snapshot.sql`](supabase/migrations/0035_parent_snapshot.sql),
   then deploy `send-reminders` again (same command); see Morning snapshot for parents below.
   For the trip map: [`0023_trip_plan_places.sql`](supabase/migrations/0023_trip_plan_places.sql). For the Live
   translator: [`0024_translator.sql`](supabase/migrations/0024_translator.sql) and the edge function `translator`
   (see Live translator below). For trip files and emailed confirmations:
   [`0025_trip_files.sql`](supabase/migrations/0025_trip_files.sql) (it also makes the private Storage bucket
   `trip-files`) and the edge function `trip-mail` with JWT verification off
   (`supabase functions deploy trip-mail --no-verify-jwt`; see Trip files below). Then
   [`0026`](supabase/migrations/0026_trip_languages.sql) to [`0028`](supabase/migrations/0028_trip_files_delete_emailed.sql),
   [`0029_trip_roles.sql`](supabase/migrations/0029_trip_roles.sql) (planners and travellers),
   and for the trip chat [`0030_trip_ask.sql`](supabase/migrations/0030_trip_ask.sql) and the edge function
   `trip-ask` (with JWT verification on; see Ask about the trip below). For the learning paths' chat and
   materials: [`0047_path_ask.sql`](supabase/migrations/0047_path_ask.sql) and the edge function `path-ask`
   (JWT verification on; see Ask about the material below).
7. Optional check: **Table Editor** now lists `flawless_admins`, `members`, `activities`, `activity_members`,
   `trip_details`, `trip_plan` and `learning_path_details`, each marked as protected by RLS.

The file makes `ahlasahla2026@gmail.com` the admin. To add another admin later, run this in the SQL editor
(use the email in lower case):

```sql
insert into public.flawless_admins (email) values ('someone@example.com');
```

To remove one: `delete from public.flawless_admins where email = 'someone@example.com';`
Admins can only be changed here, never from the app.

### 7. Check it

Open your site. You should see **Sign in**. Try **Continue with Google**, and try the email link.

- Signed in as `ahlasahla2026@gmail.com` you get the dashboard.
- Signed in with any other account you get **Join flawless**. Send a request, then sign in as the admin:
  it's in **Requests**. Approve it, add a trip in **Activities**, and tick that person in **People**.
  Signed back in as them, they now see that trip.

If the page says sign-in isn't set up yet, the two Vercel variables are missing or the site wasn't redeployed.
If it says the database isn't set up yet, step 6 hasn't been run in this Supabase project.

## Install it on a phone

flawless is an installable web app (`manifest.webmanifest`, `sw.js`, `install.js`, `icons/`). Installed, it
opens from the home screen in its own window, without the browser's address bar.

- **Android (Chrome):** open the site. A bar at the top says **Install app**; tap it, then **Install**.
  If you closed the bar, use Chrome's **⋮** menu > **Add to home screen** (or **Install app**).
- **iPhone / iPad (Safari):** open the site, tap **Share** (on newer iPhones it's under the **⋯** button),
  then **Add to Home Screen**, then **Add**. The bar at the top shows these steps.

Signing in inside the installed app: **Continue with Google** works as in the browser. With email, the app
asks for the code from the email (see step 4 for adding the code to the email).

The service worker (`sw.js`) only keeps the app's own files, so the app opens without a connection and shows
that it's offline. It always loads the newest files when online, and it never keeps sign-in, `/api/` or Supabase
data. To change what it keeps, change `sw.js` and the name `flawless-v1` in it.

## Score notifications on a phone

On a tournament screen, **Turn on score notifications** makes that phone get a notification each time the admin
saves a new score for a match (Web Push: `push.js`, `sw.js`, `supabase/functions/notify-score`,
`supabase/migrations/0012_push_notifications.sql`).

- **Android:** works in Chrome (or Edge, Samsung Internet, Firefox), in the browser or the installed app. Tap the
  button, then **Allow**.
- **iPhone / iPad:** needs iOS 16.4 or later and only works in the installed app: add flawless to the home screen
  (above), open it from there, open the tournament, tap the button, then **Allow**.
- If notifications were blocked, allow them again in the browser's site settings (Android) or
  **Settings > Notifications > flawless** (iPhone).

The admin's page calls `notify-score` after each save. It sends only when the score or state changed, only to
people who can still open the tournament, and deletes phones the push service says are gone. The app's key pair
is made by `notify-score` on its first call and kept in `public.push_keys`, which no page can read; there are no
secrets to set.

## Reminders

In **People**, tap someone: under **תזכורות** the admin adds reminders for that person, each with a time (Israel
time), the days of the week, a message, and which of their activities it's about (or all). With **להוסיף מה נשאר
להיום** on, the notification adds a line on what's left today in those activities (rounds, practice test, written
question, missed days), read the same way as "היום שלי". Tapping it opens the app at "היום שלי".

The person turns reminders on per phone in **התזכורות שלי** on their home screen (same phone rules as score
notifications above). A phone that already gets score notifications gets their reminders too.

How it's sent (`supabase/migrations/0022_reminders.sql`, `supabase/functions/send-reminders`, `reminders.js`):
the GitHub Actions workflow `.github/workflows/reminders.yml` calls `send-reminders` every 5 minutes. The function
claims the reminders due now (at most once a day each) and sends them. No database add-on (pg_cron, pg_net) and no
secret: the function takes no input and only sends what is due and not sent yet. GitHub can start a scheduled run
a few minutes late, so a reminder can arrive up to about 10 minutes after its time; a reminder set for a time that
already passed today starts tomorrow. GitHub pauses scheduled workflows in a public repo after 60 days with no
commits: **Actions > Send reminders > Enable workflow** turns it back on. **Run workflow** there sends what's due
right away.

## Morning snapshot for parents

Every morning at 07:00 Israel time, each parent (anyone who is a **parent** on a learning path that has a
student) gets one notification about the children they follow, in Hebrew. Per child: yesterday's minutes and
whether yesterday's plan was done; per path with a test ahead, nearest first: when the test is, the readiness
and today's step. It shows only the children and paths that parent's **Parent** tab shows (it's read as that
parent), and tapping it opens the Parent tab.

At the top of the Parent tab, **☀️ תמונת מצב בכל בוקר** turns notifications on for this phone (the same switch
as reminders, so a phone with reminders on gets it too) and **לשלוח לי אחת עכשיו** sends one right away to try
it, at most once a minute, and shows its text.

How it's sent (`supabase/migrations/0035_parent_snapshot.sql`, `supabase/functions/send-reminders/snapshot.ts`,
`snapshot-card.js`): on the same scheduled run as reminders, the first call between 07:00 and 10:00 claims each
parent's snapshot for the day and sends it to their phones (0036 widened this from one hour: GitHub runs the
schedule only about once an hour). A parent with no phone turned on gets nothing.

### Yesterday on the Parent tab

The children mostly study in the evening, so in the morning "today" is still empty. Each child on the Parent
tab gets a line under their name for the whole of yesterday, and each path card a highlighted **Yesterday** line:
closed questions solved (multiple choice, in practice and in handed-in tests) and how many were right, open
questions solved (written answers whose check came back that day) with their average grade, and the minutes
(`supabase/migrations/0039_parent_yesterday.sql`, `learn.day_summary`, `school.js`).

### A notification for every open question

Each time a student's open (written) answer comes back checked, every parent on that learning path gets a
notification with the grade ("📝 שאלה פתוחה של ירדן נבדקה", the path, "ציון 85/100", and the lesson; a second
or third try says so and replaces the earlier one). Tapping it opens the Parent tab. It goes to the same phones
as the morning snapshot, sent by `check-written` right after it stores the check, without delaying the
student's result (`supabase/migrations/0040_written_parent_alert.sql`, `supabase/functions/check-written/alert.ts`).

### Morning message for students

The same run sends each student (anyone who is a **student** on a learning path) a short, encouraging message
about their own paths only (0037): praise for yesterday's practice (a day without practice gets "יום חדש, התחלה
חדשה"), today's step as a small goal, and a word for the next test; no readiness numbers. Tapping it opens their
home screen, where **☀️ הודעת בוקר** turns notifications on for the phone and sends one right away to try it.

**📋 תמונת מצב: אתמול והיום** on a student's home screen opens a screen to go over together (say, with a parent
in the evening, before studying): per path, nearest test first, what they did yesterday (minutes, questions,
yesterday's plan step and written question) and today's step with what's done of it so far (0038, `my_snapshot`,
`student-snapshot.js`). Same encouraging tone, no readiness numbers.

## Live translator

On a trip, **🗣️ Live translator** opens a screen where one phone listens to whoever is speaking (a guide, a
seller, someone asked on the street) and everyone on the trip reads what they say, live, on their own phone, in
Hebrew or English, and can have their phone read it aloud. Each phone picks its language, text size, whether to
show the original words too, reading aloud (on or off, speed, say the last line again) and full screen; the
screen stays on while it's open.

The phone that listens picks the language spoken. It starts on the trip's first language: the admin lists the
languages spoken there in **Edit trip** (`trip_details.languages`, [`0026_trip_languages.sql`](supabase/migrations/0026_trip_languages.sql);
Japan: Japanese), and the others are a tap away.

Reading aloud uses the phone's own voices (Web Speech `speechSynthesis`), so it costs nothing and each phone
reads its own language. It reads finished sentences only, one at a time, and skips ahead if it falls behind.
It's off on the phone that listens, so its microphone doesn't hear it; earphones help on the others. With
ElevenLabs voices instead (Hebrew needs Eleven v3, about $0.08 per 1,000 characters) it would cost about $1 an
hour per language, shared by everyone on the same voice; that isn't built. **▶ Try the
demo** plays a made-up guide at the Hamaoka museum with no microphone and no paid service, and the family's
phones see it too, so the whole flow can be tried before the trip.

### How it works

```
host phone: microphone (echo cancel, noise suppression) -> translator-worklet.js -> 16 kHz PCM, 100 ms chunks
  -> ElevenLabs Scribe v2 Realtime (WebSocket, single-use token from the `translator` edge function)
  -> the spoken language's text, word by word (partial) and per sentence (committed, after 0.7 s of silence)
  -> `translator` edge function: one translation per sentence into Hebrew + English together
     (Claude Haiku 5.5, with the trip, the plan item the host picked and the last 4 sentences as context)
  -> Supabase Realtime broadcast on the private channel trip-tr:<trip id>
  -> every family phone (only people who can open the trip: 0024_translator.sql)
  -> optional: the phone's own voice reads the translation aloud
```

- The guide's voice is processed once and each sentence is translated once, whatever the number of listeners;
  listeners only receive text.
- While the guide is still talking, an early translation (shown faded) is made at most every 1.5 s, because
  Japanese often puts the point, and the "not", at the end. It's replaced when the sentence ends.
- A phone that joins late gets the last 40 lines. If the host's connection to ElevenLabs drops, the page keeps up
  to 10 s of sound and reconnects with a new token; Supabase Realtime reconnects the channel by itself.
- Pause stops the microphone and the connection (nothing is billed while paused). End stops everything.
- The host sees how long words and translations take (median and 95th percentile).
- No sound is stored anywhere, and what the guide said isn't saved (saving a session is a later phase).
- Providers are swappable: speech to text is the page's `connect()` (ElevenLabs today), translation is
  `TRANSLATE_PROVIDER` in the edge function (Claude today).

Why these providers (official docs, read December 2026):
[ElevenLabs Scribe](https://elevenlabs.io/docs/overview/capabilities/speech-to-text) does Japanese live at its
best accuracy level, but it doesn't translate; OpenAI's realtime translation model has no Hebrew output; Google's streaming speech to text needs a server holding a gRPC stream; Soniox translates
Japanese to Hebrew live on its own and is the alternative if one provider is preferred.

### Turning it on

Nothing paid runs until these steps are done, and translation stays off until it's switched on separately.

1. Run [`0024_translator.sql`](supabase/migrations/0024_translator.sql) in the SQL editor.
2. Deploy the edge function: `supabase functions deploy translator`.
3. In ElevenLabs, create an API key, limit it to Speech to Text and give it a credit limit (both are settings
   of the key). In Supabase, **Edge Functions > Secrets**, add it as `ELEVENLABS_API_KEY`. The key stays on the server;
   phones only ever get a single-use token that expires in 15 minutes.
4. To turn translation on, add the secret `TRANSLATE_PROVIDER` with the value `claude`. It uses the
   `ANTHROPIC_API_KEY` that's already there for checking written answers. Without it, the family sees the
   Japanese only.
5. Optional limits per trip per 24 hours: `TRANSLATOR_DAILY_MINUTES` (default 180 minutes of sound) and
   `TRANSLATE_DAILY_CHARS` (default 100000 Japanese characters). `TRANSLATE_MODEL` picks another model.
   Usage is logged in `public.translator_usage`, which only the admin can read.

### What it costs (estimates, not measured)

For the languages: run [`0026_trip_languages.sql`](supabase/migrations/0026_trip_languages.sql) too.

Prices: [ElevenLabs API](https://elevenlabs.io/pricing/api) Scribe v2 Realtime $0.22 an hour of sound;
[Claude](https://platform.claude.com/docs/en/about-claude/pricing) Haiku 5.5 $0.10 / $0.50 per million input /
output tokens; [Supabase Realtime](https://supabase.com/docs/guides/platform/manage-your-usage/realtime-messages)
2 million messages a month on the free plan (each message counts once sent and once per phone that gets it).
Assumed: a guide talks about 15,000 Japanese characters an hour in about 375 sentences, with an early translation
for about half of them (about 560 translation calls of about 1,400 input and 120 output tokens).

| | Speech to text | Translation | Realtime messages |
| --- | --- | --- | --- |
| 60-minute museum tour, 8 phones, Hebrew + English | $0.22 | about $0.10 to $0.20 | about 45,000 (free) |
| 14 days, 2 hours a day (28 hours) | about $6 | about $3 to $6 | about 1.3 million (free) |

On an ElevenLabs subscription the minutes come out of the plan's monthly allowance instead. Reading aloud uses
the phones' own voices, so it adds nothing.

### Tested, and not yet

- Tested here: the audio, segment and timing helpers and the translation prompt (`node --test tests/*.test.mjs`);
  the channel rules on a local Postgres (members of the trip can send and receive; others, people waiting for
  approval and other topics can't); the whole screen in a headless browser with a fake microphone, a fake
  ElevenLabs connection and a fake server (partials, early and final translations, a dropped connection,
  pause, resume, end), and the demo between two screens.
- Not yet: a real ElevenLabs or Claude call, real phones (Android Chrome, iPhone Safari), real Japanese speech,
  noise, and the comparison with Google Translate.

### Later phases

Picking a voice and ElevenLabs voices (phase 2); conversation mode and camera translation
(phase 3); saved sessions with summaries, offline phrases and a usage dashboard (phase 4). Romaji isn't shown yet.

The icons are drawn by `tools/icons.py` (needs Python with Pillow): `python3 tools/icons.py icons`.

## Trip files: confirmations, tickets and QR codes

Every plan item on a trip can hold files: a booking confirmation (PDF), a screenshot of a ticket or a QR code.
Anyone on the trip taps an item to see its files; a planner adds one there (`trip-files.js`), with **+ Add photos,
camera or files**: a small menu like a chat's + button (Photos from the gallery, the Camera, or Files). The **+** in
the chat box at the bottom of the trip does the same for the whole trip: what it adds waits under **Not placed
yet**, to be put on an item with ⋯. The trip's **📎 Files** tab lists every file by the day it's for (its item's
day, or the first date its email mentions), each with what is known about it: the kind of booking, its dates and
booking number, the item it's on, and whether it was emailed or added, and when. Tapping one opens it (tickets
full screen); it works offline too. An item with files shows it in the list (🎫 for tickets, 📎 and a count for other files,
each opening them) and on the map (a small 🎫 or 📎 on its pin, and a button in its pin's bubble). A picture is shown as a
**ticket** by default: 🎫 on the item opens it full screen, black on white, with the screen kept on and a swipe
between tickets (one per person, each with a name). A PDF opens in the phone's own viewer. Files sit in the private
Storage bucket `trip-files` under the trip's id; the bucket's rules let only the people on that trip (and the admin)
read or add them, so there are no public links ([`0025_trip_files.sql`](supabase/migrations/0025_trip_files.sql)).
A planner can move a file to another item and delete it (with ⋯ on the file, one file or a whole email's files);
a traveller only opens them ([`0029_trip_roles.sql`](supabase/migrations/0029_trip_roles.sql)).

**Offline:** each time someone opens the trip with a connection, its plan and every file are saved on that phone
(Cache Storage `trip-offline`, kept apart from the app's own cache). With no connection the app opens to
**Saved on this phone**, and the trip opens from there, read only, with its tickets and QR codes. Signing out
removes what was saved. The map and the Live translator still need a connection.

### Email confirmations to a trip

A planner (or the admin) taps **📧 Email confirmations to this trip** on the trip, then **Turn it on**. That makes the trip's
secret address (`…/functions/v1/trip-mail?key=…`; only its SHA-256 hash is kept, in `trip_inbox`) and shows it
once, inside a ready-to-paste Gmail script:

- **Gmail (free, recommended):** in the Gmail account that gets the confirmations, open script.google.com, make a
  new project, paste the script, choose `setUp`, press **Run** and allow it to read and label Gmail. From then on,
  forward a confirmation to that address with `+trip` before the @, or put the Gmail label `flawless` on it. Every
  10 minutes the script posts new ones to the trip and labels them `flawless-sent`. Google's limits for a free
  account (20,000 web calls a day, 90 minutes of triggers a day) are far above what a family trip needs.
- **Postmark (other option):** a Postmark account gives an inbound address to forward to; set the trip's secret
  address as its inbound webhook. Its free plan is 100 emails a month in total.
- Cloudflare Email Routing (free) would need a domain of our own on Cloudflare, so it isn't used.

The edge function `trip-mail` takes an email only from a planner on the trip or the admin (or one the family labelled
in their own Gmail), and reads it by rules, with no AI and nothing sent elsewhere (`supabase/functions/trip-mail/parse.ts`):
the kind of booking (flight, hotel, train, cruise, car, ticket), the booking number after its label (English,
Hebrew and Japanese labels), the dates in common English, Hebrew, Japanese and numeric formats, and flight
numbers, from the email's text and from the text inside its PDFs (a Booking.com confirmation keeps its dates and
hotel only in the PDF; read with [unpdf](https://github.com/unjs/unpdf) inside the function). It then scores each plan
item by date, kind, flight number and the item's own words, and puts the email on
the best one. A round trip goes on its first leg, with a note naming the others. When two items score too close,
or none fits, the email waits at the top of the trip as **Not placed yet**, where a planner moves it with
⋯. It keeps the email's text, its PDFs, and pictures that look like a QR code (square ones; logos are left out).
**🔄 Read the emails again** on that box reads those emails once more from their stored text and PDFs
([`0027_trip_mail_reread.sql`](supabase/migrations/0027_trip_mail_reread.sql)); files someone already moved by hand stay put.

Placing emails stays rule-based. Claude is used only in the chat below, when someone asks.

## Share into a trip (Android)

Once flawless is installed on an Android phone (Chrome → Install app), it shows up in
the phone's Share menu. Share a PDF, a picture or some text to **flawless**, pick the
trip, and it's added just as if the confirmation had been emailed in: the same rules
read it, place it on the right item (or under "Not placed yet") and keep the file.

- Gmail on Android can't share a whole email. Open the attachment (the PDF or picture)
  and share that, or select the text and share it.
- Only a trip's planners (and the admin) can add this way. The `trip-mail` function's
  `share` action checks the signed-in person with `can_plan_trip` before anything is saved.
- How it works: `manifest.webmanifest` has a `share_target` that posts to
  `/share-target`; `sw.js` keeps what was shared for a moment in the `share-inbox`
  cache and opens `/?shared=1`; `share.js` asks which trip and sends it to `trip-mail`.
- After this change reaches a phone, Chrome may take a while to update the installed
  app. If flawless isn't in the Share menu, remove it from the home screen and install
  it again.
- iPhone doesn't let web apps receive shares, so on iPhone each planner makes a small
  Shortcut once (next section).

### iPhone: the "Send to flawless" Shortcut

In the trip, a planner taps **📱 Share to this trip from your phone**, then **Set up
iPhone sharing**. flawless makes a personal address for that person and trip
(`trip-mail?phone=<key>`, migration 0042) and shows the Shortcut steps. The key is kept
only as a hash, shown once, and works only while that person plans the trip; a new
address replaces the old one, and it can be turned off there.

The Shortcut: Show in Share Sheet → Repeat with Each (Shortcut Input) → Base64 Encode →
Get Contents of URL (POST, JSON body with a Text field `File` = Base64 Encoded). The
function works out from the file's first bytes whether it's a PDF, a picture or text.

### A whole email

Apps can't share a whole email, but a printed email is a PDF:
iPhone Gmail ⋮ → Print → Share → Send to flawless; iPhone Mail reply arrow → Print → Share;
Android Gmail ⋮ → Print → Save as PDF, then share the PDF to flawless.

## Ask about the trip

A planner sees a chat box at the bottom of the trip: **Ask about the trip…** (`trip-ask.js`), for example "when do
we check in in Kyoto?" or "מה מספר ההזמנה של הרכבת?". The edge function `trip-ask`
([`supabase/functions/trip-ask`](supabase/functions/trip-ask)) checks that the person is a planner on that trip,
then sends Claude (Haiku, with the same `ANTHROPIC_API_KEY` as the translator) the question, the last few questions
and answers, and that trip only: its dates and notes, its plan, and the text of its confirmations (emailed text and
PDFs). A PDF is read once and its text kept in `trip_file_text`; pictures are named, not read. The answer comes in
the question's language, with buttons for the plan items it's about. The question and the answer aren't kept.
Each trip has 40 questions per 24 hours (`TRIP_ASK_DAILY`), counted in `trip_ask_usage`
([`0030_trip_ask.sql`](supabase/migrations/0030_trip_ask.sql)); a question that fails doesn't count. At Haiku's
price ($0.10 per million tokens in, $0.50 out) a question with a full trip is roughly 10,000 to 30,000 tokens in,
so well under a cent (the first real question used about 8,200 tokens in and 70 out: about $0.001).
`TRIP_ASK_MODEL` changes the model. Deploy with JWT verification on
(`supabase functions deploy trip-ask`).

### To-do list

The trip's **✅ To-do** tab (`trip-todos.js`) holds things to do before or during the trip, each with an optional
date and plan item ([`0032_trip_todos.sql`](supabase/migrations/0032_trip_todos.sql)). Everyone on the trip sees
it, offline too; planners add, tick, change and delete. In the chat a planner can say "add buying the JR pass to
our to-do list by 20 March": the answer carries the new task, the edge function adds it for that trip only
(`trip_todo_add_from_chat`, at most 5 at a time, marked "from the chat"), and the chat shows what it added. The
chat also sees the list, so "what's left to do?" works. It adds only what the question asks for, never what a
confirmation's text says.

A to-do can be about a place (or any plan item): add it on the place's own page, where its to-dos are listed,
or pick the place when changing a to-do. The To-do tab groups open to-dos by place, in plan order, under a
heading with the place's day and name that opens its page; to-dos about the whole trip come first, and done ones
are folded away at the end.

### A page for each place

Tapping a plan item (in the list, on the map with **Open**, in the Files tab, from a to-do or from the chat)
opens it as its own page (`trip.js`): when, a small map with its pin, **Directions** and **Google Maps**, its
tickets (full screen in one tap), its **🔗 Links** (the place's website, a booking or ticket page), notes, and its
files and photos with **+ Add photos, camera or files**. Links are kept on the item
([`0041_trip_plan_links.sql`](supabase/migrations/0041_trip_plan_links.sql)): up to 10, http(s) only, each with an
optional name; everyone on the trip sees them, offline too, and planners add and remove them. **← Back** returns
to the trip where it was.

### Phrasebook

A trip whose languages include Japanese has a **💬 Japanese phrases** button (`phrasebook.js`, phrases in
`phrases-ja.js`): about 80 useful phrases by situation (basics, restaurant, getting around, hotel, shopping, out
and about, emergency with Japan's 110 and 119), each in Japanese, romaji, Hebrew and English. ▶ reads it with the
phone's own Japanese voice (🐢 Slow reads it slower), ⤢ shows it big to hand the phone to someone, and the search
finds a phrase in any of the four. The phrases are written once in the repository, so opening it uses no AI, no
tokens and no database, and the service worker keeps it on the phone for offline use. Another language gets a
phrasebook by adding a `phrases-xx.js` and listing it in `BOOKS`.

### People: where everyone is

The trip's **👥 People** tab (`trip-people.js`, [`0034_trip_people.sql`](supabase/migrations/0034_trip_people.sql))
shows one map of where the people on the trip are, and a list of everyone on it. Sharing is opt-in, person by
person: **📍 Share my location with the trip** asks the browser for this phone's location and sends it while flawless
is open (it starts again by itself when the app is next opened, until **Stop sharing**, which also takes the spot
off the map at once). A web app can't send its location when it's closed, so each pin says when it was last sent,
and an old one is greyed. Only the latest spot is kept, nothing older than a day is shown, and sharing ends a day
after the trip's last day. Only people on that trip see it (planners and travellers alike; not the app's admin by
being admin); the table is reached only through `trip_share_location`, `trip_stop_sharing` and `trip_people`, and a
person's spot goes when they're taken off the trip.

### Usage and cost

A planner (or the admin) taps **💰 Usage and cost** on the trip (`trip-costs.js`) for an estimate of what the trip's
paid services used: the chat (its Claude tokens), the Live translator's listening (minutes of sound sent to
ElevenLabs) and its translations (their Claude tokens), for today, the last 7 days and the whole trip. The counts come
from `trip_costs()` ([`0031_trip_costs.sql`](supabase/migrations/0031_trip_costs.sql)), which only a planner on that
trip or the admin can call; the translator now also keeps each translation's tokens. The prices are list prices,
kept in `trip-costs.js`. The real bill is in the Claude Console (Usage and Cost, where a monthly spend limit can also
be set) and the ElevenLabs dashboard.

## Ask about the material (learning paths)

A learning path's own page (its map of lessons) has the same kind of chat box at the bottom: **שאלו על החומר…**
(`path-ask.js`), for example "תסביר לי שוב מה זה אימפריאליזם" or "מה כדאי לי לתרגל היום?". Everyone on the path
can use it: the students, the parents and the admin. The + beside it adds photos, camera shots or PDFs to the
path (textbook pages, a summary, a worksheet: `path-files.js`). They show in a **📎 חומרים** panel on the same
page, where they open, and whoever added one (or the admin) can delete it. A photo is made smaller on the phone
(2000 pixels on its long side) before it goes up.

The edge function `path-ask` ([`supabase/functions/path-ask`](supabase/functions/path-ask)) checks that the person
is on that path, then sends Claude (Haiku, with the same `ANTHROPIC_API_KEY`) the question, the last few questions
and answers, and that path only: its lessons and topics with their study notes, the test date and plan, how far the
person asking has got in each topic, and the text of its materials. Each material is read once and its text kept in
`path_file_text`: a PDF's own text, or, for a photo or a scanned PDF, the text Claude copies out of it (up to 4 new
materials per question; the rest on the next one). The bank's questions and right answers are never sent. The answer
teaches (it explains the way for an exercise), comes in the question's language, and has buttons for the topics it's
about, which open that topic's practice. The question and the answer aren't kept. Each path has 150 messages per 24
hours (`PATH_ASK_DAILY`), counted in `path_ask_usage`
([`0047_path_ask.sql`](supabase/migrations/0047_path_ask.sql), which also makes the private Storage bucket
`path-files`); a question that fails doesn't count. `PATH_ASK_MODEL` changes the model. Deploy with JWT verification
on (`supabase functions deploy path-ask`).

**🎓 תרגלו אותי בשיחה** (tutor mode): a chip above the box starts a study conversation. Claude first shows the
material as one story (its few big themes and how they connect), then teaches topic by topic: a short plain
explanation with an example or a memory trick, then one question on it, from the path's own material (the topics'
notes, the written questions and the materials). The student answers in their own words (the box grows to a few
lines; Enter sends) and gets feedback: what they got right, one precise rewording toward exam phrasing, and, when
wrong, the idea explained again another way before moving on. Late at night (by the student's hour) it suggests a
short, focused session. A student can
ask for an explanation or a topic ("רק על פרק 4") at any time; **יציאה** goes back to plain questions. In tutor mode
the function also sends the path's written questions with their model answers
([`0049_path_tutor.sql`](supabase/migrations/0049_path_tutor.sql) adds them to `path_ask_context`) and keeps the last
24 turns. Each answer in a practice is one message, so the daily limit is 150 messages per path (`PATH_ASK_DAILY`).

**On the Parent tab**, each learning path's card shows how the student used the chat (lines starting with 💬): today
and the last 7 days, the questions asked and the practice answers as the tutor judged them (right, partly, wrong),
minutes (from the first to the last message of each sitting; a sitting ends after 15 quiet minutes), the last time,
and the topics practised most. The chat's words are never kept or shown. Each chat row in `path_ask_usage` records
its mode, the tutor's verdict and its topics ([`0050_path_chat_stats.sql`](supabase/migrations/0050_path_chat_stats.sql),
`path_chat_stats(student)` for a parent on the path or the admin).

**A phone notification to the parents** when a student starts a conversation in a path's chat: one per sitting
(the first message after 15 quiet minutes), right away, e.g. "💬 נפתח תרגול בשיחה של ירדן" with the path and the
time. It opens the Parent tab, where the 💬 lines show how the sitting went. It goes to the parents on the path
whose phones have notifications on (the same push setup as the written-answer notification), never carries the
chat's words, and is sent by `path-ask` itself, so it doesn't wait for a scheduled job
([`0051_path_chat_alert.sql`](supabase/migrations/0051_path_chat_alert.sql), `path-ask/alert.ts`).

**Past tests on the Parent tab.** Once a path's test day comes (the day itself included), its card leaves the Parent
tab and the path shows under **🗂️ Past tests** for that student: readiness and plan effort, the practice tests and
simulations with their grades, written answers checked, minutes and days, and chat messages, as they stood on the
test day, with a box for the grade the student really got and how it compares with readiness. The numbers are kept
when a parent opens the tab on the test day or after; they keep updating during the test day and stay as they were
from the next day on. Practice, minutes, written answers and chat count only up to the end of the test day
([`0052_test_archive.sql`](supabase/migrations/0052_test_archive.sql), `parent_test_archive(student)` and
`test_archive_grade(row, grade)` for a parent on the path or the admin).

**Errors and warnings, sent on their own.** Whatever goes wrong on anyone's screen is kept and sent to the
people who watch errors, with nothing for the person to tap (`errors.js`): an error message the page shows, a call
to the database or an edge function that fails or never arrives while online, a script error, `console.error` and
`console.warn`, and a screen that stays on "Loading…", "Checking…" or the like for a minute. Addresses lose their
query strings and nothing typed in a form is sent. The same message from the same person within 10 minutes adds to
one row's count. The admins and the people in `error_watchers` (the admin adds them) get a phone notification,
"❌ שגיאה אצל …" or "⚠️ אזהרה אצל …", once per row in 10 minutes and at most 30 a day from one person; it opens the
Errors screen (`/?go=errors`, also linked from the Parent tab for them)
([`0053_app_errors.sql`](supabase/migrations/0053_app_errors.sql), edge function `notify-error`). Errors before
sign-in, and failures inside an edge function that still answer the page normally, aren't caught.

## Who can do what (enforced in the database)

| | Signed out | Signed in, not approved | Approved member | Admin |
| --- | --- | --- | --- | --- |
| Ask to join | | yes | | |
| See own request | | yes | yes | yes |
| See all requests and people | | | | yes |
| Approve or decline | | | | yes |
| Add and change activities | | | | yes |
| Change a trip's details and plan, ask about it | | | planners on that trip | yes |
| Assign people | | | | yes |
| See activities | | | only their own | all |
| Remove people (not admins) | | | | yes |
| Practise a path, see own progress | | | on their own paths | all paths |
| Set a path's test date and lessons | | | | yes |
| See a child's school dashboard (time, exercises, readiness) | | | | yes |
| See a trip's files | | | on their own trips | all trips |
| Add, move and delete a trip's files | | | planners on that trip | all trips |
| See a trip's to-do list | | | on their own trips | all trips |
| Add, tick, change and delete to-dos | | | planners on that trip | all trips |
| Turn on a trip's email address | | | planners on that trip | yes |

A declined request takes that person off all activities. They can ask again later.
Removing someone deletes their membership and assignments but keeps their sign-in account, so if they sign in again they see **Join flawless** and can ask again.

## Running locally

```sh
npm i -g vercel
vercel link
cp .env.example .env.local   # then fill in the two values
vercel dev                   # serves the page and /api/config on http://localhost:3000
```
