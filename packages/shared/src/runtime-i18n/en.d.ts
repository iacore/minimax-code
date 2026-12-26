export declare const EN_RUNTIME_TRANSLATIONS: {
  readonly 'plan.entry.title': 'Enter Plan Mode';
  readonly 'plan.entry.question': 'Enter Plan Mode for this task?';
  readonly 'plan.entry.confirm.label': 'Confirm';
  readonly 'plan.entry.confirm.description': 'Investigate and prepare a plan before implementation.';
  readonly 'plan.entry.decline.label': 'Decline';
  readonly 'plan.entry.decline.description': 'Continue without entering Plan Mode.';
  readonly 'plan.implementation.display': 'Implement this plan';
  readonly 'questionnaire.noAnswer': 'No answer';
  readonly 'questionnaire.others': 'Others';
  readonly 'nestedRuntime.deleteGuard': string;
  readonly 'update.versionedInstalled': string;
};
export type RuntimeTranslationKey = keyof typeof EN_RUNTIME_TRANSLATIONS;
export type RuntimeTranslations = Readonly<Record<RuntimeTranslationKey, string>>;
