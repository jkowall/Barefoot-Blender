-- A sign-in from the iOS or Android app is held between the provider's answer and the app redeeming its
-- code. The email address the provider gave waits here too, and goes with the row, at the latest about
-- half an hour after the start.
ALTER TABLE blender_native_sign_ins ADD COLUMN email TEXT;
ALTER TABLE blender_native_sign_ins ADD COLUMN email_verified INTEGER CHECK (email_verified IN (0, 1));
ALTER TABLE blender_native_sign_ins ADD COLUMN email_is_relay INTEGER CHECK (email_is_relay IN (0, 1));
