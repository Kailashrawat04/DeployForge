CREATE TABLE organizations(id text PRIMARY KEY,name text NOT NULL);
CREATE TABLE members(id text PRIMARY KEY,org text REFERENCES organizations,name text NOT NULL,role text CHECK(role IN ('owner','maintainer','viewer')),enabled boolean DEFAULT true);
CREATE TABLE sessions(hash text PRIMARY KEY,member text REFERENCES members,csrf text,expires timestamptz NOT NULL);
CREATE TABLE projects(id text PRIMARY KEY,org text REFERENCES organizations,repo text UNIQUE NOT NULL,installation int NOT NULL,owner_id text REFERENCES members,framework text NOT NULL);
CREATE TABLE environments(
 id text PRIMARY KEY,project text NOT NULL REFERENCES projects,stage text NOT NULL,host text UNIQUE NOT NULL,
 desired int NOT NULL DEFAULT 0, observed int NOT NULL DEFAULT 0, active uuid,intent uuid,switched_at timestamptz,
 health text NOT NULL DEFAULT 'offline', expires timestamptz,closed boolean DEFAULT false,
 port int DEFAULT 3000,path text DEFAULT '/health',compatible boolean DEFAULT true,
 UNIQUE(project,stage), CHECK(observed<=desired));
CREATE TABLE secrets(env text REFERENCES environments,name text,cipher text NOT NULL,rotated timestamptz DEFAULT now(),PRIMARY KEY(env,name));
CREATE TABLE domains(host text PRIMARY KEY,env text REFERENCES environments,challenge text,verified boolean DEFAULT false,certificate text DEFAULT 'pending');
CREATE TABLE releases(
 id uuid PRIMARY KEY,env text NOT NULL REFERENCES environments,generation int NOT NULL,actor text NOT NULL,
 kind text CHECK(kind IN ('deploy','rollback','retry','push','pr')),parent uuid REFERENCES releases,revision text NOT NULL,sha text NOT NULL,
 status text NOT NULL CHECK(status IN ('queued','building','checking','switching','ready','failed','cancelled','superseded')),
 digest text,attempt int DEFAULT 0,token uuid,lease timestamptz,error text,trace text NOT NULL,
 created timestamptz DEFAULT now(),started timestamptz,finished timestamptz,switched_at timestamptz,
 UNIQUE(env,generation));
CREATE INDEX release_history ON releases(env,created DESC);
CREATE INDEX work ON releases(status,created);
ALTER TABLE environments ADD FOREIGN KEY(active) REFERENCES releases, ADD FOREIGN KEY(intent) REFERENCES releases;
CREATE TABLE images(project text REFERENCES projects,digest text,sha text NOT NULL,proof text NOT NULL,report jsonb NOT NULL,bytes int NOT NULL,created timestamptz DEFAULT now(),PRIMARY KEY(project,digest));
CREATE TABLE outbox(job uuid PRIMARY KEY REFERENCES releases,dispatched timestamptz);
CREATE TABLE retries(scope text,key text,request text NOT NULL,job uuid REFERENCES releases,PRIMARY KEY(scope,key));
CREATE TABLE deliveries(id text PRIMARY KEY,request text NOT NULL,job uuid REFERENCES releases);
CREATE TABLE events(seq bigserial PRIMARY KEY,job uuid REFERENCES releases,at timestamptz DEFAULT clock_timestamp(),line text NOT NULL);
CREATE INDEX event_cursor ON events(job,seq);
CREATE TABLE audit(seq bigserial PRIMARY KEY,org text,actor text,action text,trace text,target text,at timestamptz DEFAULT clock_timestamp());
CREATE TABLE ide_tokens(hash text PRIMARY KEY,member text REFERENCES members,env text REFERENCES environments,expires timestamptz);
CREATE TABLE login_flow(state text PRIMARY KEY,verifier text,expires timestamptz);
CREATE FUNCTION invalidate_sessions() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN DELETE FROM sessions WHERE member=NEW.id; DELETE FROM ide_tokens WHERE member=NEW.id; RETURN NEW; END $$;
CREATE TRIGGER member_changed AFTER UPDATE ON members FOR EACH ROW EXECUTE FUNCTION invalidate_sessions();
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT SELECT ON organizations,members,projects,environments,releases,events,images,audit,outbox TO df_api;
GRANT SELECT,INSERT,UPDATE,DELETE ON sessions,ide_tokens,login_flow,secrets,domains TO df_api;
GRANT SELECT,INSERT ON retries,deliveries TO df_api;
GRANT INSERT ON projects,environments,releases,events,audit,outbox TO df_api;
GRANT UPDATE(desired,closed,expires,path,port,compatible) ON environments TO df_api;
GRANT UPDATE(status,token,lease,finished,error) ON releases TO df_api;
GRANT SELECT ON members,sessions,releases,events,environments,projects TO df_logs;
GRANT SELECT ON releases,outbox,environments TO df_dispatcher;
GRANT UPDATE(dispatched) ON outbox TO df_dispatcher;
GRANT UPDATE(status,token,lease,finished,error) ON releases TO df_dispatcher;
GRANT INSERT,DELETE,SELECT ON events TO df_dispatcher;
GRANT DELETE,SELECT ON audit TO df_dispatcher;
GRANT SELECT ON releases,projects,environments,images TO df_worker;
GRANT UPDATE(status,token,lease,attempt,started,finished,error,digest) ON releases TO df_worker;
GRANT INSERT ON events,images TO df_worker;
GRANT SELECT ON environments,images,releases,projects,domains TO df_controller;
GRANT UPDATE(observed,active,intent,health,switched_at,closed) ON environments TO df_controller;
GRANT UPDATE(status,finished,error,switched_at,token,lease) ON releases TO df_controller;
GRANT INSERT ON audit,events TO df_controller;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO df_worker,df_api,df_controller,df_dispatcher;
