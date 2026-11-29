import assert from "node:assert/strict";
import test from "node:test";
import { unzipSync, strFromU8 } from "fflate";
import { readSav, ReadStatMeasure } from "@irbisadm/statfmt";
import { config } from "./research-analysis-fixture.ts";
import { createResearchExport } from "../../packages/research/export.ts";

test("declared measurement levels survive in the SAV and codebook independently of endpoint labels", () => {
  const items = [
    {
      code: "distance",
      label: "Distance",
      min: 0,
      max: 100,
      valueLabels: { "0": "Start", "100": "End" },
      measure: "scale" as const,
    },
    {
      code: "rating",
      label: "Rating",
      min: 1,
      max: 5,
      measure: "ordinal" as const,
    },
    {
      code: "group_code",
      label: "Group",
      min: 1,
      max: 3,
      measure: "nominal" as const,
    },
  ];
  const files = unzipSync(
    createResearchExport({ ...config, items, scales: [] }, []),
  );
  const variables = readSav(files["research.sav"]).variables.slice(4);
  assert.deepEqual(
    variables.map((v) => v.measure),
    [ReadStatMeasure.SCALE, ReadStatMeasure.ORDINAL, ReadStatMeasure.NOMINAL],
  );
  const columns = JSON.parse(strFromU8(files["codebook.json"])).columns.slice(
    4,
  );
  assert.deepEqual(
    columns.map((v: { measure: string }) => v.measure),
    ["scale", "ordinal", "nominal"],
  );
  const old = items.map(({ measure, ...rest }) => rest);
  const legacy = unzipSync(
    createResearchExport({ ...config, items: old, scales: [] }, []),
  );
  assert.deepEqual(
    readSav(legacy["research.sav"])
      .variables.slice(4)
      .map((v) => v.measure),
    [ReadStatMeasure.ORDINAL, ReadStatMeasure.SCALE, ReadStatMeasure.SCALE],
  );
});
