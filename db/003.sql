ALTER TABLE environments ADD COLUMN runtime jsonb;
ALTER TABLE releases ADD COLUMN built_at timestamptz;
GRANT UPDATE(runtime) ON environments TO df_controller;
GRANT UPDATE(built_at) ON releases TO df_worker;
