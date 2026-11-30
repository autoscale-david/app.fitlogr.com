import { requireOptionalNativeModule } from "expo";

export interface LockScreenActivityPayload {
  dateISO: string;
  caloriesRemaining: number;
  percentUsed: number;
  status: string;
  eatenKcal: number;
  burnedKcal: number;
  proteinG: number;
  proteinGoalG: number;
  carbsG: number;
  carbsGoalG: number;
  fatG: number;
  fatGoalG: number;
}

export interface LockScreenSummaryNative {
  isSupported(): boolean;
  areActivitiesEnabled(): Promise<boolean>;
  startOrUpdate(state: LockScreenActivityPayload): Promise<string>;
  endAll(): Promise<void>;
}

export default requireOptionalNativeModule<LockScreenSummaryNative>("LockScreenSummary");
