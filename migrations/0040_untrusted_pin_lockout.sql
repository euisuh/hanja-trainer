-- PIN guessing by callers without a device token is counted and locked apart from the
-- owner's own trusted unlocks: a trusted success must never refill the guess budget,
-- and anonymous failures must never back off the owner's devices. Existing failure
-- counts carry over so a profile already disabled stays disabled.
ALTER TABLE profile ADD COLUMN untrusted_pin_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE profile ADD COLUMN untrusted_locked_until INTEGER;
UPDATE profile SET untrusted_pin_failures = pin_failures, untrusted_locked_until = pin_locked_until WHERE pin_failures > 0;
