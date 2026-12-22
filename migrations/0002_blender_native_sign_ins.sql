-- Sign-ins started from Blender's iOS and Android apps, which finish outside the app, in a browser.
-- The browser hands the app a single-use code, and only the app that started the sign-in can redeem it:
-- it holds the secret whose SHA-256 hash is `challenge`. A code works for 15 minutes from the start of its sign-in.
CREATE TABLE blender_native_sign_ins (
  -- The same hash as the sign-in's row in oauth_transactions, which is gone by the time the code exists.
  transaction_hash TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  -- Set once the provider has answered: the code's SHA-256 hash and the verified identity.
  code_hash TEXT UNIQUE,
  provider TEXT CHECK (provider IN ('google', 'apple')),
  subject TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX blender_native_sign_ins_created ON blender_native_sign_ins (created_at);
