-- Staging SINTÉTICO: la organización B como una de las organizaciones retiradas de producción (Solo Electsun).
-- Queda en la base con su ADMIN y una propuesta, pero no es la principal: no inicia sesión (403
-- organization_retired) y la principal no ve sus datos. Idempotente.
--
-- Uso (psql en el contenedor de la base; la contraseña nunca va aquí, solo su hash bcrypt):
--   psql -v ON_ERROR_STOP=1 -v password_hash=<hash bcrypt> -U <usuario> -d <base> -f - < retiredOrganization.sql
INSERT INTO organizations (id, name, plan)
VALUES ('org-staging-b', 'Organización Sintética B (retirada)', 'enterprise')
ON CONFLICT (id) DO NOTHING;

INSERT INTO users (id, organization_id, name, email, password_hash, role, is_active)
VALUES ('usr-staging-b-admin', 'org-staging-b', 'Otra Admin Sintética B', 'otra-admin@org-b.staging.invalid',
        :'password_hash', 'ADMIN', TRUE)
ON CONFLICT (email) DO NOTHING;

INSERT INTO projects (id, organization_id, created_by_id, created_by_name, last_modified_by_name, client_name,
                      project_code, data_json)
VALUES ('stg-b-prop-retirada', 'org-staging-b', 'usr-staging-b-admin', 'Otra Admin Sintética B',
        'Otra Admin Sintética B', 'Cliente sintético B', 'STG-B-001',
        '{"id":"stg-b-prop-retirada","client":{"name":"Cliente sintético B","projectId":"STG-B-001"},"specs":{}}'::jsonb)
ON CONFLICT (id) DO NOTHING;
