CREATE TABLE credentials(member text PRIMARY KEY REFERENCES members, password_hash text NOT NULL);
GRANT SELECT ON credentials TO df_api;
CREATE FUNCTION expire_credentials() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN DELETE FROM sessions WHERE member=OLD.member; DELETE FROM ide_tokens WHERE member=OLD.member; RETURN OLD; END $$;
CREATE TRIGGER password_changed AFTER UPDATE OR DELETE ON credentials FOR EACH ROW EXECUTE FUNCTION expire_credentials();
CREATE TABLE avatars(member text PRIMARY KEY REFERENCES members, version uuid NOT NULL, photo bytea NOT NULL CHECK(octet_length(photo)<=65536));
GRANT SELECT,INSERT,UPDATE,DELETE ON avatars TO df_api;
CREATE TABLE request_limits(bucket text PRIMARY KEY, expires timestamptz NOT NULL, hits int NOT NULL);
GRANT INSERT,SELECT,UPDATE ON request_limits TO df_api;
GRANT DELETE,SELECT ON request_limits TO df_dispatcher;
CREATE INDEX limits_expiry ON request_limits(expires);
CREATE INDEX audit_cursor ON audit(org,seq DESC);
CREATE INDEX domains_env ON domains(env);
CREATE INDEX release_retained ON releases(env,generation DESC) WHERE status='ready';
ALTER TABLE environments ADD COLUMN auto_rollback boolean NOT NULL DEFAULT false,
 ADD COLUMN bad_checks int NOT NULL DEFAULT 0, ADD COLUMN last_check timestamptz;
GRANT UPDATE(auto_rollback) ON environments TO df_api;
GRANT UPDATE(bad_checks,last_check,desired) ON environments TO df_controller;
GRANT INSERT ON releases TO df_controller;
CREATE UNIQUE INDEX one_recovery_per_release ON releases(parent) WHERE actor='auto-recovery';
GRANT SELECT(member,version) ON avatars TO df_logs;
ALTER TABLE releases ADD COLUMN parent_span text;
