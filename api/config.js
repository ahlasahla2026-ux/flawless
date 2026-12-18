// Vercel serverless function: hands the browser the Supabase project URL and
// public anon key from environment variables, so they never sit in the repo.
// The anon key is designed to be public; access is controlled by Supabase
// Auth and row-level security. Never put the service_role key here.
module.exports = (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(
    JSON.stringify({
      supabaseUrl: process.env.SUPABASE_URL || '',
      supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    })
  );
};
