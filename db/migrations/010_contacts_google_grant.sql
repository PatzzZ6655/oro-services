-- Encrypted Google Contacts refresh token for the staff portal.
-- Additive. The token is ciphertext, not the raw refresh token.

CREATE TABLE IF NOT EXISTS contacts_google_grant (
  id text PRIMARY KEY,
  email text NOT NULL,
  refresh_token text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now()
);
