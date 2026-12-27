export const COMPOSER_COPY = {
  placeholder: 'Ask Mcode to do anything',
  continuePlaceholder: 'Send now to continue',
  draftSaveFailed: "Couldn't save draft recovery.",
  draftCleanupFailed: "Couldn't clean up draft recovery.",
  draftMigrationFailed: "Couldn't move draft recovery to this session.",
  draftRestoreFailed: "Couldn't read draft recovery.",
  draftRecoveryUnavailable:
    'You can continue using MCode. Unsent input may not be recoverable after restarting.',
  draftCleanupNextStep: 'An older draft or attachment backup may remain on disk.',
} as const;

export type ComposerCopyKey = keyof typeof COMPOSER_COPY;
