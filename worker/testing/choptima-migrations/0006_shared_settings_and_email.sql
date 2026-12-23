-- What the three Barefoot apps share about an account beside its sign-in: settings that are the same in
-- each app, the email address of each sign-in method, and whether the person wants to be emailed. All of
-- it is deleted with the account. Choptima's Worker reads and writes none of it yet.

-- One row for each account and shared setting. An app sends one only once its person has started
-- syncing there, except which address to use, 'email.provider', which is set in the account itself. The
-- newest change wins, setting by setting.
CREATE TABLE account_settings (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  -- JSON, as the app wrote it. Null once the person has cleared the setting.
  value TEXT,
  -- When the person changed it, never later than the server's time. 0 when the app kept no time: such a
  -- value gives way to any that has one.
  changed_at INTEGER NOT NULL,
  -- The app it was changed in: 'choptima', 'blender', or 'planner', as in sessions.app.
  app TEXT NOT NULL,
  PRIMARY KEY (user_id, name)
);

-- The address each sign-in method gave, or null: the person signed in before it was asked for, or the
-- provider left it out. Never used to find or join accounts, only (provider, subject) is. Unlinking the
-- method deletes the row, and its address with it.
ALTER TABLE identities ADD COLUMN email TEXT;
-- Whether the provider says the address is verified.
ALTER TABLE identities ADD COLUMN email_verified INTEGER CHECK (email_verified IN (0, 1));
-- Whether it is a relay address, as Apple's Hide My Email gives.
ALTER TABLE identities ADD COLUMN email_is_relay INTEGER CHECK (email_is_relay IN (0, 1));

-- Each time the choice about being emailed was set. Rows are only added, and the one with the highest seq
-- counts. An account with no row was never told of the choice, so it is not emailed.
CREATE TABLE email_choices (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  wanted INTEGER NOT NULL CHECK (wanted IN (0, 1)),
  -- 1 when the person set it, 0 when they were shown the default and left it.
  chosen INTEGER NOT NULL CHECK (chosen IN (0, 1)),
  created_at INTEGER NOT NULL,
  app TEXT NOT NULL,
  -- Which version of the words beside the choice was shown.
  wording TEXT NOT NULL
);
CREATE INDEX email_choices_user ON email_choices (user_id, seq);
