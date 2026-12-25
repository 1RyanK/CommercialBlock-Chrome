// Chrome port, 2026-12-24. Upstream public client configuration, used only with explicit opt-in.
// CommercialBlock server settings.
// The "publishable" key is designed to be public, so it is safe to ship inside
// the extension and to publish on GitHub. The database only allows the three
// functions in upstream supabase/setup.sql. Never include a secret or service-role key.
var CB_CONFIG = {
  SUPABASE_URL: "https://sljobjxlflqlqjvuwrua.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_TavIS8kmEcCpqC3TP7e2gA_-uBb85DI"
};
