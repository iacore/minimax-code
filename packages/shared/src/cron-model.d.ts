export interface CronModelSelection {
  readonly providerID: string;
  readonly modelID: string;
  readonly variant?: string;
  readonly thinking?: { readonly effort?: string };
  readonly contextLimit?: number;
}
export interface DecodedCronModel {
  readonly modelKey: string;
  readonly selection?: CronModelSelection;
}
export declare function decodeCronModel(value: string): DecodedCronModel;
export declare function encodeCronModel(selection: CronModelSelection): string;
