// Public values only: the anon key is meant to be shipped to browsers (RLS allows read-only).
module.exports = (req, res) =>
  res.json({ url: process.env.SUPABASE_URL || '', anon: process.env.SUPABASE_ANON_KEY || '' });
