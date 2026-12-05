import { z } from "zod";
import {
  AgentRoleSchema,
  FieldDiagnosisResultSchema,
  ReviewDecisionStatusSchema,
  RunbookStepSchema,
  TriageResultSchema,
} from "../domain/index.js";

export const RecordedThoughtSchema = z.object({
  agent: AgentRoleSchema,
  message: z.string().min(1),
  delayMs: z.number().min(0).optional(),
});
export type RecordedThought = z.infer<typeof RecordedThoughtSchema>;

export const RecordedRevisionSchema = z.object({
  version: z.number().int().positive(),
  plan: z.object({
    rationale: z.string(),
    steps: z.array(RunbookStepSchema).min(1),
    thoughts: z.array(RecordedThoughtSchema),
  }),
  review: z.object({
    decision: z.object({
      status: ReviewDecisionStatusSchema,
      reviewer_comment: z.string(),
      missing_checks: z.array(z.string()),
    }),
    thoughts: z.array(RecordedThoughtSchema),
  }),
});
export type RecordedRevision = z.infer<typeof RecordedRevisionSchema>;

export const ReplayRecordingSchema = z.object({
  recording_id: z.string().min(1),
  scenario_id: z.string().min(1),
  recorded_at: z.string(),
  source_mode: z.enum(["LIVE", "RULES", "REPLAY"]),
  triage: z.object({
    result: TriageResultSchema,
    thoughts: z.array(RecordedThoughtSchema),
  }),
  diagnosis: z.object({
    result: FieldDiagnosisResultSchema,
    thoughts: z.array(RecordedThoughtSchema),
  }),
  revisions: z.array(RecordedRevisionSchema).min(1),
});
export type ReplayRecording = z.infer<typeof ReplayRecordingSchema>;
