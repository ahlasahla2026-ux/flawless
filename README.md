# flawless

A family app for planning family trips and keeping a learning path for each child.

This version is a static page with sign-in through [Supabase Auth](https://supabase.com/docs/guides/auth):
**Continue with Google**, or a sign-in link sent by email. There is still no build step.

After signing in:

- **The admin** (`ahlasahla2026@gmail.com`) gets a dashboard that works on a phone, with four tabs:
  **Requests** (approve people who asked to join, picking their trips and learning paths as you approve, or decline them), **People** (tap someone to tick their
  trips and learning paths), **Trips** and **Learning paths** (add new ones, tap one to choose who's on it).
- **Everyone else** first sees a **Join flawless** screen. Their request shows up in the admin's
  Requests tab. Once approved, they see the trips and learning paths they're assigned to, and nothing else.

## How it fits together

- `index.html` is the page and `styles.css` its look.
- `app.js` does the sign-in with `supabase-js`, loaded from a CDN, then picks the screen:
  `admin.js` (the dashboard) or `member.js` (join request, waiting, or your trips and paths).
  `ui.js` has small shared helpers.
- `supabase/migrations/0001_members_trips_learning_paths.sql` creates the tables and the access rules.
  **Who may see or change what is enforced there, by Supabase row level security**, not by the page,
  because the anon key is public.
- `learn.js` is a learning path you practise, the [mathly](https://github.com/wzender/mathly) way: a map of
  lessons and skills, practice from easy to hard, a crown after 3 right answers in a row, and the
  review list (חזרה). `math.js`, `math-tex.js` and `figures.js` are copied from mathly to draw its math and
  drawings. The questions and their right answers stay in the database (`supabase/migrations/0004_…`):
  the page only ever learns "right" or "wrong" and, when wrong, the mistake and a tip.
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
   (mathly's 9th-grade algebra bank, made by `supabase/tools/math_bank_sql.py`). Then add the path:

   ```sql
   insert into public.learning_paths (subject, title, bank) values ('Math', '9th grade', 'math_algebra9');
   ```

   (In the flawless project this is already done.)
   For the test plan, run [`0006_test_plan.sql`](supabase/migrations/0006_test_plan.sql) and
   `0007_written_questions_data.sql`, and deploy `supabase/functions/check-written` (already done in the flawless project).

   **Checking written answers needs an AI key.** In Supabase, open **Edge Functions > Secrets** and add
   `ANTHROPIC_API_KEY` with a key from the Claude Console (console.anthropic.com). Each check is billed to that key.
   Optional: `CHECK_MODEL` picks the model (by default `claude-sonnet-5-5`). Without the key, everything else works
   and the written question says the check isn't connected yet.
6. Optional check: **Table Editor** now lists `flawless_admins`, `members`, `trips`, `trip_members`,
   `learning_paths` and `learning_path_members`, each marked as protected by RLS.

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
  it's in **Requests**. Approve it, add a trip in **Trips**, and tick that person in **People**.
  Signed back in as them, they now see that trip.

If the page says sign-in isn't set up yet, the two Vercel variables are missing or the site wasn't redeployed.
If it says the database isn't set up yet, step 6 hasn't been run in this Supabase project.

## Who can do what (enforced in the database)

| | Signed out | Signed in, not approved | Approved member | Admin |
| --- | --- | --- | --- | --- |
| Ask to join | | yes | | |
| See own request | | yes | yes | yes |
| See all requests and people | | | | yes |
| Approve or decline | | | | yes |
| Add trips and learning paths | | | | yes |
| Assign people | | | | yes |
| See trips and paths | | | only their own | all |
| Remove people (not admins) | | | | yes |
| Practise a path, see own progress | | | on their own paths | all paths |
| Set a path's test date and lessons | | | | yes |

A declined request removes that person's assignments. They can ask again later.
Removing someone deletes their membership and assignments but keeps their sign-in account, so if they sign in again they see **Join flawless** and can ask again.

## Running locally

```sh
npm i -g vercel
vercel link
cp .env.example .env.local   # then fill in the two values
vercel dev                   # serves the page and /api/config on http://localhost:3000
```
