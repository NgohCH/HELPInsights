import type {
  ResearchAnalysisConfig,
  ResearchWaveRow,
} from "../../packages/research/analysis.ts";

export const config: ResearchAnalysisConfig = {
  studyId: "248a57b5-047a-4079-9758-20f01a838076",
  studyVersion: 1,
  instrumentVersion: "instrument-v1",
  scoringVersion: "scoring-v1",
  assignmentSeed: "example-seed-for-synthetic-study",
  arms: ["Seminar", "Workshop"],
  waves: [
    {
      wave: 1,
      label: "Baseline",
      surveyVersionId: "2723e467-b8a1-4c17-a329-3d91bce00bfc",
    },
    {
      wave: 2,
      label: "Follow-up",
      surveyVersionId: "f19ba13e-c880-4b53-ba76-42982d53edd9",
    },
  ],
  items: [
    {
      code: "clarity",
      label: "Instructions were clear",
      min: 1,
      max: 5,
      valueLabels: { "1": "Strongly disagree", "5": "Strongly agree" },
    },
    {
      code: "difficulty",
      label: "Instructions were difficult",
      min: 1,
      max: 5,
    },
    { code: "hours", label: "Practice hours", min: 0, max: 100 },
  ],
  scales: [
    {
      code: "clarity_sum",
      label: "Clarity total",
      items: [
        { code: "clarity", reverse: false },
        { code: "difficulty", reverse: true },
      ],
      method: "sum",
      minAnswered: 2,
    },
    {
      code: "clarity_avg",
      label: "Available clarity mean",
      items: [
        { code: "clarity", reverse: false },
        { code: "difficulty", reverse: true },
      ],
      method: "mean",
      minAnswered: 1,
    },
  ],
};
export const a = "92d03b12-c730-4d25-9ec8-5713c1fa8547",
  b = "afbf17a3-e53e-4b74-ade3-52a75caba2b4";
export const rows: ResearchWaveRow[] = [
  {
    participantKey: b,
    wave: 1,
    answers: { clarity: null, difficulty: null, hours: null },
  },
  { participantKey: a, wave: 2, answers: { difficulty: 1, hours: 2.5 } },
  {
    participantKey: a,
    wave: 1,
    answers: { clarity: 4, difficulty: 2, hours: 0 },
  },
];

const largeItems = [
  { code: "a", label: "Positive A", min: 0, max: 1e308 },
  { code: "b", label: "Positive B", min: 0, max: 1e308 },
  { code: "c", label: "Negative C", min: -1.1e308, max: -1e308 },
];
const largeMembers = largeItems.map(({ code }) => ({ code, reverse: false }));
export const largeConfig: ResearchAnalysisConfig = {
  ...config,
  items: largeItems,
  scales: [
    {
      code: "large_mean",
      label: "Available mean",
      method: "mean",
      minAnswered: 1,
      items: largeMembers,
    },
    {
      code: "large_sum",
      label: "Complete sum",
      method: "sum",
      minAnswered: 3,
      items: largeMembers,
    },
  ],
};
export const largeRows: ResearchWaveRow[] = [
  { participantKey: a, wave: 1, answers: { a: 1e308, b: 1e308 } },
  { participantKey: a, wave: 2, answers: { a: 1e308, c: -1e308 } },
  { participantKey: b, wave: 1, answers: { a: 1e308, b: 1e308, c: -1e308 } },
];
