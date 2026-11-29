import type { Pool } from "pg";
import { withTransaction } from "../../packages/database/transaction.ts";
import {
  analysisConfig,
  type StoredResearchStudy,
} from "../../packages/research/export-study.ts";
import type { ResearchJobCrypto } from "../../packages/research/export-job-crypto.ts";
import type { ResearchWaveRow } from "../../packages/research/analysis.ts";

export async function processResearchExport(
  pool: Pool,
  crypto: ResearchJobCrypto,
) {
  await pool.query("SELECT public.study_export_job_cleanup()");
  await withTransaction(pool, async (client) => {
    const {
      rows: [{ job }],
    } = await client.query<{
      job: {
        jobId: string;
        study: StoredResearchStudy;
        records: ResearchWaveRow[];
      } | null;
    }>("SELECT public.study_export_job_claim() AS job");
    if (!job) return;
    let archive: Buffer | null = null;
    try {
      const { createResearchExport } =
        await import("../../packages/research/export.ts");
      archive = crypto.seal(
        job.jobId,
        createResearchExport(
          analysisConfig(job.study),
          job.records,
          job.study.waveVersionHashes,
        ),
      );
    } catch {
      console.error("Research export archive could not be generated");
    }
    await client.query("SELECT public.study_export_job_finish($1,$2)", [
      job.jobId,
      archive,
    ]);
  });
}
