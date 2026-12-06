import { z } from "zod";

export const RuleSchema = z.object({
  file: z.string(),
  line: z.number().int(),
  label: z.string(),
  extensions: z.array(z.string()),
  follows: z.string().nullable(),
  breaks: z.string(),
  breakWords: z.string(),
});

export const RulesSchema = z.object({
  rules: z.array(RuleSchema),
});

export type ExtractedRule = z.infer<typeof RuleSchema>;
