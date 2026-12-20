// Explicitly configure a separate staging project first. No production endpoint is embedded.
window.APP_CONFIG = {
  SUPABASE_URL: "",
  SUPABASE_ANON_KEY: "" // Supabase publishable key only; never a secret or service_role key.
};
