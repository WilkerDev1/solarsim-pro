import type { Pool, PoolClient } from "pg";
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
import { clientRoleAndLogo } from "./017_client_role_and_logo.js";
import { projectHistory } from "./018_project_history.js";
import { permissionsAndProposalLock } from "./019_permissions_and_proposal_lock.js";
import { electsunOfficialStampSignature } from "./020_electsun_official_stamp_signature.js";
import { advisoryLock, many, transaction } from "../sql.js";

/** In order: the version is the position. The recorded names never change. */
const MIGRATIONS: [name: string, run: (client: PoolClient) => Promise<void>][] = [
  ["baseline", baselineSchema],
  ["feature_policy_and_tombstones", featurePolicyAndTombstones],
  ["company_management", companyManagement],
  ["shared_resources", sharedResources],
  ["clients", clients],
  ["equipment_groups", equipmentGroups],
  ["project_created_at", projectCreatedAtBackfill],
  ["agent_access", agentAccess],
  ["document_assets", documentAssets],
  ["equipment_price_observations", equipmentPriceObservations],
  ["quotations", quotations],
  ["quotation_library", quotationLibrary],
  ["project_attachment_files", projectAttachmentFiles],
  ["organization_ai_keys", organizationAiKeys],
  ["organization_ai_keys_provider", organizationProviderAiKeys],
  ["account_lifecycle", accountLifecycle],
  ["client_role_and_logo", clientRoleAndLogo],
  ["project_history", projectHistory],
  ["permissions_and_proposal_lock", permissionsAndProposalLock],
  ["electsun_official_stamp_signature", electsunOfficialStampSignature],
];

/** Additive, recorded migrations, guarded by a cross-process transaction lock. */
export const migrateDatabase = (pool: Pool): Promise<void> =>
  transaction(pool, async (client) => {
    await advisoryLock(client, "solarsim-schema-migrations");
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp())",
    );
    const applied = new Set((await many(client, "SELECT version FROM schema_migrations")).map((row) => row.version));
    for (const [index, [name, run]] of MIGRATIONS.entries()) {
      if (applied.has(index + 1)) continue;
      await run(client);
      await client.query("INSERT INTO schema_migrations(version,name) VALUES ($1,$2)", [index + 1, name]);
    }
  });
