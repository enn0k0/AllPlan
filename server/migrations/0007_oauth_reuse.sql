-- OAuth-Härtung (Sicherheitsprüfung):
--  * api_tokens.prev_refresh_hash: das zuletzt rotierte (verbrauchte) Refresh-Token. Taucht es erneut auf, wurde es
--    vermutlich gestohlen → die ganze Verbindung wird widerrufen (Refresh-Token-Reuse-Detection, OAuth 2.1).
--  * oauth_codes.used_at / token_id: eingelöste Codes bleiben bis zum Aufräumen als „benutzt“ stehen; ein zweites
--    Einlösen widerruft die damit ausgestellten Tokens (RFC 6749 §4.1.2).
ALTER TABLE api_tokens ADD COLUMN prev_refresh_hash TEXT;
CREATE INDEX IF NOT EXISTS api_tokens_prev_refresh ON api_tokens (prev_refresh_hash);
ALTER TABLE oauth_codes ADD COLUMN used_at INTEGER;
ALTER TABLE oauth_codes ADD COLUMN token_id TEXT;
