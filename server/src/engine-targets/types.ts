import type { z } from "zod";
import type { EngineTarget as PublicEngineTarget } from "../../../src/lib/api/types";
import type {
  engineTargetHealthSchema,
  engineTargetHealthStatusSchema,
  engineTargetKindSchema,
  engineTargetProfileInputSchema,
  engineTargetProfileSchema,
  engineTargetSourceSchema,
  engineTargetStoreStateSchema,
} from "./schemas";

export type EngineTargetKind = z.infer<typeof engineTargetKindSchema>;
export type EngineTargetHealthStatus = z.infer<typeof engineTargetHealthStatusSchema>;
export type EngineTargetSource = z.infer<typeof engineTargetSourceSchema>;
export type EngineTargetHealth = z.infer<typeof engineTargetHealthSchema>;
export type EngineTargetProfile = z.infer<typeof engineTargetProfileSchema>;
export type EngineTargetProfileInput = z.infer<typeof engineTargetProfileInputSchema>;
export type EngineTargetStoreState = z.infer<typeof engineTargetStoreStateSchema>;
export type EngineTarget = PublicEngineTarget;
