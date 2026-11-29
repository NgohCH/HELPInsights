import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { unzipSync } from "fflate";
import { createResearchExport } from "../packages/research/export.ts";
import {
  config,
  rows,
  largeConfig,
  largeRows,
} from "../tests/unit/research-analysis-fixture.ts";
import { localDockerContext } from "./test-docker.ts";

const image =
  "r-base@sha256:c84d2d97cb9c4d895b219d83a5fd480302a6ad0d2fd449f3cda7978583909a02";
const context = localDockerContext();
const evidence = resolve("runtime-evidence");
mkdirSync(evidence, { recursive: true });
const run = mkdtempSync(join(evidence, "research-readers-"));
for (const [name, design, records] of [
  ["golden", config, rows],
  ["empty", config, []],
  ["extreme", largeConfig, largeRows],
] as const) {
  const dir = join(run, name);
  mkdirSync(dir);
  const archive = createResearchExport(design, [...records]);
  writeFileSync(join(dir, "research.zip"), archive);
  for (const [filename, bytes] of Object.entries(unzipSync(archive))) {
    writeFileSync(join(dir, filename), bytes);
  }
}
copyFileSync(
  "evidence/ENG-RESEARCH-EXPORT/verify-golden.R",
  join(run, "verify-golden.R"),
);
execFileSync(
  "docker",
  [
    "--context",
    context,
    "run",
    "--rm",
    "--network",
    "none",
    "--mount",
    `type=bind,source=${run},target=/fixtures,readonly`,
    "--workdir",
    "/fixtures/golden",
    image,
    "Rscript",
    "/fixtures/verify-golden.R",
  ],
  { stdio: "inherit", timeout: 300000 },
);
console.log("Synthetic research bundles:", run);
