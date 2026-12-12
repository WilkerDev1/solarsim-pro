import type { Pool } from "pg";
import { sharedResources } from "./004_shared_resources.js";
import { baselineSchema } from "./001_baseline.js";
import { featurePolicyAndTombstones } from "./002_feature_policy_and_tombstones.js";
import { companyManagement } from "./003_company_management.js";
import { clients } from "./005_clients.js";
import { equipmentGroups } from "./006_equipment_groups.js";
import { projectCreatedAtBackfill } from "./007_project_created_at.js";
import { agentAccess } from "./008_agent_access.js";
import { documentAssets } from "./009_document_assets.js";
import { equipmentPriceObservations } from "./010_equipment_price_observations.js";
import { quotations } from "./011_quotations.js";
import { quotationLibrary } from "./012_quotation_library.js";
import { projectAttachmentFiles } from "./013_project_attachment_files.js";
import { organizationAiKeys } from "./014_organization_ai_keys.js";
import { organizationProviderAiKeys } from "./015_organization_ai_keys_provider.js";
import { accountLifecycle } from "./016_account_lifecycle.js";
/** Additive, recorded migrations, guarded by a cross-process transaction lock. */
export async function migrateDatabase(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('solarsim-schema-migrations'))",
    );
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp())",
    );
    const applied = new Set(
      (
        await client.query<{ version: number }>(
          "SELECT version FROM schema_migrations",
        )
      ).rows.map((r) => r.version),
    );
    for (const migration of [
      { version: 1, name: "baseline", run: baselineSchema },
      {
        version: 2,
        name: "feature_policy_and_tombstones",
        run: featurePolicyAndTombstones,
      },
      { version: 3, name: "company_management", run: companyManagement },
      { version: 4, name: "shared_resources", run: sharedResources },
      { version: 5, name: "clients", run: clients },
      { version: 6, name: "equipment_groups", run: equipmentGroups },
      {
        version: 7,
        name: "project_created_at",
        run: projectCreatedAtBackfill,
      },
      { version: 8, name: "agent_access", run: agentAccess },
      { version: 9, name: "document_assets", run: documentAssets },
      {
        version: 10,
        name: "equipment_price_observations",
        run: equipmentPriceObservations,
      },
      { version: 11, name: "quotations", run: quotations },
      { version: 12, name: "quotation_library", run: quotationLibrary },
      {
        version: 13,
        name: "project_attachment_files",
        run: projectAttachmentFiles,
      },
      { version: 14, name: "organization_ai_keys", run: organizationAiKeys },
      {
        version: 15,
        name: "organization_ai_keys_provider",
        run: organizationProviderAiKeys,
      },
      { version: 16, name: "account_lifecycle", run: accountLifecycle },
    ]) {
      if (applied.has(migration.version)) continue;
      await migration.run(client);
      await client.query(
        "INSERT INTO schema_migrations(version,name) VALUES ($1,$2)",
        [migration.version, migration.name],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
