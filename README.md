# flawless

A family app for planning family trips and keeping a learning path for each child.

This version is a static page with sign-in through [Supabase Auth](https://supabase.com/docs/guides/auth):
**Continue with Google**, or a sign-in link sent by email. There is still no build step.

## How it fits together

- `index.html` is the page. It shows the sign-in box when signed out, and the app when signed in.
- `app.js` does the sign-in with `supabase-js`, loaded from a CDN.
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

### 6. Check it

Open your site. You should see **Sign in**. Try **Continue with Google**, and try the email link.
After signing in you see your name and the family cards; **Sign out** brings the sign-in box back.
If the page says sign-in isn't set up yet, the two Vercel variables are missing or the site wasn't redeployed.

## Running locally

```sh
npm i -g vercel
vercel link
cp .env.example .env.local   # then fill in the two values
vercel dev                   # serves the page and /api/config on http://localhost:3000
```
