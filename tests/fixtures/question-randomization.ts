import { definition } from "./survey.ts";

const controller = definition.pages[0].questions[0];

export const randomizationDraft = {
  schemaVersion: "1",
  title: "Synthetic randomization feedback",
  pages: [
    {
      id: "first",
      title: "Workshop feedback page",
      questions: [
        {
          id: "sentence",
          code: "first_sentence",
          title: "A short introduction",
          type: "short_text",
          required: true,
        },
        controller,
        {
          id: "details",
          code: "workshop_detail",
          title: "What helped you?",
          type: "short_text",
          required: true,
          visibleWhen: { questionId: "rating", optionCode: "useful" },
          titleAnswerSourceId: "rating",
        },
        {
          id: "suggestion",
          code: "suggestion",
          title: "A closing suggestion",
          type: "short_text",
          required: true,
        },
      ],
    },
    {
      id: "second",
      title: "About the workshop",
      questions: [],
    },
  ],
};
