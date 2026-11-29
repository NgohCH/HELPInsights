import type { ResearchDesign, ResearchAnalysisConfig } from "./analysis.ts";
export type StoredResearchStudy = ResearchDesign & {
  id: string;
  title: string;
  workspaceId: string;
  waveVersionHashes: Record<string, string>;
};
export function analysisConfig(
  study: StoredResearchStudy,
): ResearchAnalysisConfig {
  const { id, arms, assignmentSeed, waves, items, scales } = study;
  return {
    studyId: id,
    studyVersion: 1,
    instrumentVersion: "1",
    scoringVersion: "1",
    arms,
    assignmentSeed,
    waves,
    items,
    scales,
  };
}
