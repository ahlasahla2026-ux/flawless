// Vercel serverless function: hands the browser the Supabase project URL and
// public anon key from environment variables, so they never sit in the repo.
// The anon key is designed to be public; access is controlled by Supabase
// Auth and row-level security. Never put the service_role key here.
//
// It also says which version of the app this deploy is, so the app can show it:
// the pull request number of the commit Vercel deployed (its message ends in "(#60)",
// or reads "Merge pull request #60 ..."), or the commit's first 7 characters when the
// message has no number. Vercel sets these for every deploy, so the number can't drift.

function versionOf(env) {
  const pr = /#(\d+)/.exec(env.VERCEL_GIT_COMMIT_MESSAGE || '');
  const sha = (env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7);
  return { version: pr ? pr[1] : sha, commit: sha };
}

module.exports = (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(
    JSON.stringify({
      supabaseUrl: process.env.SUPABASE_URL || '',
      supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
      ...versionOf(process.env),
    })
  );
};
module.exports.versionOf = versionOf;
